import { NextRequest, NextResponse, after } from 'next/server';
import crypto from 'crypto';
import { saveInboundMessage, updateMessageStatus, getWhatsAppSettings, saveAiSuggestion, isConversationAiPaused, autoAssignConversation, createClientFromWhatsApp, createLeadFromWhatsApp, uploadInboundMedia, saveFeedbackRating } from '@/lib/whatsapp-firestore';
import { generateAutoReply, extractClientInfo, summarizeConversation } from '@/ai/flows/whatsapp-ai';

// GET /api/whatsapp/webhook — Webhook Verification (Meta sends this once)
export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  if (mode === 'subscribe' && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    console.log('WhatsApp Webhook verified successfully');
    return new NextResponse(challenge, { status: 200 });
  }

  console.warn('WhatsApp Webhook verification failed — invalid token');
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

// POST /api/whatsapp/webhook — Receive messages & status updates
export async function POST(request: NextRequest) {
  const META_APP_SECRET = process.env.META_APP_SECRET;
  if (!META_APP_SECRET) {
    console.error('META_APP_SECRET not configured');
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }

  // 1. Read raw body for HMAC validation
  const rawBody = await request.text();

  // 2. HMAC signature validation
  const signature = request.headers.get('x-hub-signature-256');
  if (!signature) {
    console.warn('WhatsApp Webhook: Missing X-Hub-Signature-256 header');
    return NextResponse.json({ error: 'Missing signature' }, { status: 401 });
  }

  const expectedSignature =
    'sha256=' +
    crypto.createHmac('sha256', META_APP_SECRET).update(rawBody).digest('hex');

  const sigBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
    console.warn('WhatsApp Webhook: Invalid HMAC signature');
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  // 3. Parse JSON after signature verification
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  // DEBUG: Log every webhook to R2 (bypasses Firestore quota)
  try {
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    const { r2Client, R2_BUCKET } = await import('@/lib/r2');
    const debugEntry = body.entry?.[0];
    const debugValue = debugEntry?.changes?.[0]?.value;
    const debugMsg = debugValue?.messages?.[0];
    const logData = {
      timestamp: new Date().toISOString(),
      hasMessages: !!debugValue?.messages?.length,
      hasStatuses: !!debugValue?.statuses?.length,
      messageType: debugMsg?.type || null,
      messageId: debugMsg?.id || null,
      from: debugMsg?.from || null,
      hasImageId: !!debugMsg?.image?.id,
      hasVideoId: !!debugMsg?.video?.id,
      hasStickerId: !!debugMsg?.sticker?.id,
      rawMessageKeys: debugMsg ? Object.keys(debugMsg) : [],
      rawBody: rawBody.substring(0, 3000),
    };
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: `webhook-logs/${Date.now()}-${debugMsg?.type || 'status'}.json`,
        Body: JSON.stringify(logData, null, 2),
        ContentType: 'application/json',
      })
    );
  } catch (debugErr) {
    console.error('R2 debug log error (non-fatal):', debugErr);
  }

  // 4. Return 200 immediately — process in background
  //    (Vercel keeps the function alive after response)
  const entry = body.entry?.[0];
  const changes = entry?.changes?.[0];
  const value = changes?.value;

  if (!value) {
    return NextResponse.json({ status: 'ok' });
  }

  // Process webhook data:
  // 1) FAST PATH: Save message + update conversation (before response)
  // 2) SLOW PATH: Media upload to R2 + AI processing (after response via after())
  try {
    // Handle incoming messages — save to Firestore immediately
    if (value.messages?.length) {
      await saveInboundMessage(body);

      // Track broadcast replies — increment 'replied' stat
      const inMsg = value.messages[0];
      const inWaId = value.contacts?.[0]?.wa_id || inMsg.from;
      if (inWaId) {
        try {
          const { findRecentBroadcastByPhone, incrementBroadcastStat: incReplied } = await import('@/lib/broadcast-service');
          const bc = await findRecentBroadcastByPhone(inWaId);
          if (bc) {
            await incReplied(bc.broadcastId, 'replied');
          }
        } catch { /* non-fatal */ }
      }

      // Check if this is a feedback button reply
      const msg = value.messages[0];
      if (msg.type === 'interactive') {
        const buttonId = msg.interactive?.button_reply?.id || '';
        if (buttonId.startsWith('feedback_')) {
          const contact = value.contacts?.[0];
          const waId = contact?.wa_id || msg.from;
          const feedbackConvId = waId?.replace('+', '');
          const feedbackMap: Record<string, { rating: number; label: string }> = {
            'feedback_excellent': { rating: 5, label: 'ممتاز' },
            'feedback_good': { rating: 3, label: 'جيد' },
            'feedback_poor': { rating: 1, label: 'ضعيف' },
          };
          const fb = feedbackMap[buttonId];
          if (fb && feedbackConvId) {
            try {
              await saveFeedbackRating(feedbackConvId, fb.rating, fb.label);
              // Send thank-you message
              const { sendTextMessage: sendThank } = await import('@/lib/whatsapp-api');
              const { saveOutboundMessage: saveThank } = await import('@/lib/whatsapp-firestore');
              const thankMsg = fb.rating >= 3
                ? 'شكراً لتقييمك! 🌟 سعداء بأن الخدمة نالت رضاك. نتطلع لخدمتك مجدداً!'
                : 'شكراً لتقييمك. نعتذر عن أي تقصير وسنعمل على تحسين خدماتنا. 🙏';
              const thankId = await sendThank(waId, thankMsg);
              await saveThank({
                to: waId,
                type: 'text',
                content: { text: thankMsg },
                waMessageId: thankId,
                sentBy: 'feedback-system',
              });
            } catch (fbError) {
              console.error('Error saving feedback rating:', fbError);
            }
          }
        }
      }

      // Also detect text-based feedback replies (Plan B fallback)
      if (msg.type === 'text') {
        const textBody = (msg.text?.body || '').trim();
        const contact = value.contacts?.[0];
        const waId = contact?.wa_id || msg.from;
        const feedbackConvId = waId?.replace('+', '');

        // Broadcast opt-out detection
        const OPT_OUT_KEYWORDS = ['إلغاء', 'الغاء', 'ألغاء', 'وقف', 'أوقف', 'stop', 'unsubscribe', 'مش عايز', 'الغي', 'ألغي', 'إلغي'];
        const normalizedText = textBody.trim().toLowerCase();
        const isOptOut = OPT_OUT_KEYWORDS.some(kw => {
          const kwLower = kw.toLowerCase();
          // Exact match or the keyword appears as a standalone word
          return normalizedText === kwLower || normalizedText.split(/\s+/).includes(kwLower);
        });
        if (isOptOut && waId) {
          try {
            const { addOptout } = await import('@/lib/broadcast-service');
            const { findClientByPhone } = await import('@/lib/whatsapp-firestore');
            const clientId = await findClientByPhone(waId);
            let clientName: string | undefined;
            if (clientId) {
              const { getFirestore: getFs2 } = await import('firebase-admin/firestore');
              const { getApps: getApps2 } = await import('firebase-admin/app');
              if (getApps2().length > 0) {
                const db3 = getFs2();
                const clientDoc = await db3.collection('clients').doc(clientId).get();
                clientName = clientDoc.data()?.name;
              }
            }
            await addOptout(waId, clientName, 'reply');

            // Increment optedOut stat on the most recent broadcast for this phone
            try {
              const { findRecentBroadcastByPhone, incrementBroadcastStat: incStat } = await import('@/lib/broadcast-service');
              const broadcast = await findRecentBroadcastByPhone(waId);
              if (broadcast) {
                await incStat(broadcast.broadcastId, 'optedOut');
              }
            } catch { /* non-fatal */ }

            // Send opt-out confirmation
            const { sendTextMessage: sendOptOut } = await import('@/lib/whatsapp-api');
            const { saveOutboundMessage: saveOptOut } = await import('@/lib/whatsapp-firestore');
            const optOutMsg = 'تم إلغاء اشتراكك بنجاح ✅\nلن تصلك رسائل ترويجية بعد الآن.\nلو حبيت ترجع — بعتلنا رسالة في أي وقت.';
            const optOutId = await sendOptOut(waId, optOutMsg);
            await saveOptOut({
              to: waId,
              type: 'text',
              content: { text: optOutMsg },
              waMessageId: optOutId,
              sentBy: 'optout-system',
            });
          } catch (optOutError) {
            console.error('Error processing opt-out:', optOutError);
          }
        }

        const textFeedbackMap: Record<string, { rating: number; label: string }> = {
          'ممتاز': { rating: 5, label: 'ممتاز' },
          'جيد': { rating: 3, label: 'جيد' },
          'ضعيف': { rating: 1, label: 'ضعيف' },
        };
        const textFb = textFeedbackMap[textBody];
        if (textFb && feedbackConvId) {
          try {
            // Only save if feedback was requested but not yet rated
            const { getConversation: getConvCheck } = await import('@/lib/whatsapp-firestore');
            const convCheck = await getConvCheck(feedbackConvId);
            if (convCheck?.feedbackSent && !convCheck?.feedbackRating) {
              await saveFeedbackRating(feedbackConvId, textFb.rating, textFb.label);
              const { sendTextMessage: sendThank } = await import('@/lib/whatsapp-api');
              const { saveOutboundMessage: saveThank } = await import('@/lib/whatsapp-firestore');
              const thankMsg = textFb.rating >= 3
                ? 'شكراً لتقييمك! 🌟 سعداء بأن الخدمة نالت رضاك. نتطلع لخدمتك مجدداً!'
                : 'شكراً لتقييمك. نعتذر عن أي تقصير وسنعمل على تحسين خدماتنا. 🙏';
              const thankId = await sendThank(waId, thankMsg);
              await saveThank({
                to: waId,
                type: 'text',
                content: { text: thankMsg },
                waMessageId: thankId,
                sentBy: 'feedback-system',
              });
            }
          } catch (textFbError) {
            console.error('Error saving text feedback:', textFbError);
          }
        }
      }
    }
  } catch (saveError) {
    // Log failed saves to R2 so we don't lose messages
    console.error('Error saving inbound message:', saveError);
    try {
      const { PutObjectCommand: PutCmd } = await import('@aws-sdk/client-s3');
      const { r2Client: r2, R2_BUCKET: bucket } = await import('@/lib/r2');
      await r2.send(new PutCmd({
        Bucket: bucket,
        Key: `webhook-errors/${Date.now()}-save-error.json`,
        Body: JSON.stringify({
          timestamp: new Date().toISOString(),
          error: saveError instanceof Error ? saveError.message : String(saveError),
          stack: saveError instanceof Error ? saveError.stack : undefined,
          messageType: value.messages?.[0]?.type,
          from: value.messages?.[0]?.from,
        }, null, 2),
        ContentType: 'application/json',
      }));
    } catch { /* ignore R2 logging errors */ }
  }

  try {
    if (value.statuses?.length) {
      for (const status of value.statuses) {
        const messageId = status.id;
        const statusValue = status.status;
        const errorCode = status.errors?.[0]?.code;
        const errorMessage = status.errors?.[0]?.title;

        if (messageId && statusValue) {
          // Log failed statuses with full error details
          if (statusValue === 'failed') {
            console.error(`[WEBHOOK FAILED] msgId=${messageId} errorCode=${errorCode} errorMsg=${errorMessage} fullErrors=${JSON.stringify(status.errors)}`);
          }
          await updateMessageStatus(messageId, statusValue, errorCode, errorMessage);

          // Update broadcast recipient status if this message belongs to a broadcast
          try {
            const { findRecipientByMessageId, updateRecipientStatus, incrementBroadcastStat } = await import('@/lib/broadcast-service');
            const recipient = await findRecipientByMessageId(messageId);
            if (recipient) {
              const statusMap: Record<string, string> = {
                sent: 'sent',
                delivered: 'delivered',
                read: 'read',
                failed: 'failed',
              };
              const newStatus = statusMap[statusValue];
              if (newStatus) {
                const extra: Record<string, unknown> = {};
                if (statusValue === 'delivered') extra.deliveredAt = new Date();
                if (statusValue === 'read') extra.readAt = new Date();
                if (statusValue === 'failed') {
                  extra.errorCode = errorCode;
                  extra.errorMessage = errorMessage;
                }
                // Track pricing info from webhook
                if (status.pricing) {
                  extra.pricing = {
                    billable: status.pricing.billable ?? false,
                    category: status.pricing.category || 'marketing',
                    model: status.pricing.pricing_model || 'PMP',
                  };
                }
                await updateRecipientStatus(recipient.broadcastId, recipient.recipientId, newStatus as 'sent' | 'delivered' | 'read' | 'failed', extra);
                await incrementBroadcastStat(recipient.broadcastId, statusValue);
              }
            }
          } catch (broadcastErr) {
            // Non-fatal — don't break normal status processing
            console.error('Broadcast status update error (non-fatal):', broadcastErr);
          }
        }

        if (statusValue === 'failed') {
          console.error(
            `WhatsApp message failed: ${messageId} — error ${errorCode}: ${errorMessage}`
          );
        }
      }
    }
  } catch (error) {
    console.error('Error processing WhatsApp webhook (fast path):', error);
  }

  // Check if opt-out was triggered in the fast path
  let handledOptOut = false;
  if (value.messages?.length) {
    const fastMsg = value.messages[0];
    if (fastMsg.type === 'text') {
      const fastText = (fastMsg.text?.body || '').trim().toLowerCase();
      const OPT_OUT_KW = ['إلغاء', 'الغاء', 'ألغاء', 'وقف', 'أوقف', 'stop', 'unsubscribe', 'مش عايز', 'الغي', 'ألغي', 'إلغي'];
      handledOptOut = OPT_OUT_KW.some(kw => fastText === kw.toLowerCase() || fastText.split(/\s+/).includes(kw.toLowerCase()));
    }
  }

  // Schedule SLOW work to run AFTER the 200 response is sent
  if (value.messages?.length) {
    const msg = value.messages[0];
    const contact = value.contacts?.[0];
    const waId = contact?.wa_id || msg.from;
    const conversationId = waId?.replace('+', '');
    const messageText = msg.text?.body || msg.caption || '';
    const profileName = contact?.profile?.name || '';
    const messageWamid = msg.id;

    // Media upload to R2 (runs after response)
    const mediaId = msg.image?.id || msg.video?.id || msg.audio?.id || msg.document?.id || msg.sticker?.id;
    const mimeType = msg.image?.mime_type || msg.video?.mime_type || msg.audio?.mime_type || msg.document?.mime_type || msg.sticker?.mime_type;
    if (mediaId && messageWamid) {
      after(async () => {
        try {
          const uploadedUrl = await uploadInboundMedia(messageWamid, mediaId, mimeType);

          // Auto-analyze payment screenshots for image messages
          if (msg.image?.id && uploadedUrl && conversationId) {
            try {
              const { analyzeAndProcessPayment } = await import('@/lib/payment-analyzer');
              await analyzeAndProcessPayment({
                imageUrl: uploadedUrl,
                conversationId,
                messageId: messageWamid,
              });
            } catch (paymentErr) {
              console.error('Payment analysis error (non-fatal):', paymentErr);
            }
          }
        } catch (err) {
          console.error('after() media upload error:', err);
        }
      });
    }

    // AI processing + auto-assign (runs after response)
    after(async () => {
      try {
        // Smart Distribution — auto-assign new conversations
        if (conversationId) {
          try {
            const { getFirestore } = await import('firebase-admin/firestore');
            const { getApps } = await import('firebase-admin/app');
            if (getApps().length > 0) {
              const db = getFirestore();
              const convSnap = await db.collection('whatsapp_conversations').doc(conversationId).get();
              const convData = convSnap.data();
              if (convData && !convData.assignedModerator && (convData.messageCount || 0) <= 1) {
                const assigned = await autoAssignConversation(conversationId);
                if (assigned) {
                  console.log(`Auto-assigned conversation ${conversationId} to ${assigned.name}`);
                }
              }
            }
          } catch (distError) {
            console.error('Distribution error (non-fatal):', distError);
          }
        }

        // AI processing — skip if opt-out was already handled
        if (messageText && conversationId && !handledOptOut) {
          try {
            const settings = await getWhatsAppSettings();
            const aiPausedForConv = await isConversationAiPaused(conversationId);

            if (settings.aiEnabled && !aiPausedForConv) {
              // Get conversation history for context
              let conversationHistory = '';
              try {
                const { getConversationMessages } = await import('@/lib/whatsapp-firestore');
                const msgs = await getConversationMessages(conversationId, 20);
                conversationHistory = msgs.map((m: Record<string, unknown>) => {
                  const dir = m.direction === 'inbound' ? 'العميل' : 'CVeeez';
                  const content = m.content as { text?: string } | undefined;
                  return `${dir}: ${content?.text || '[ملف/صورة]'}`;
                }).join('\n');
              } catch { /* ignore */ }

              // Get starred replies for few-shot examples
              let starredExamples = '';
              try {
                const { getStarredReplies } = await import('@/lib/whatsapp-firestore');
                const starred = await getStarredReplies();
                if (starred.length > 0) {
                  starredExamples = starred.slice(0, 10).map((s, i) =>
                    `مثال ${i + 1}:\nالعميل: ${s.clientMessage}\nالرد الناجح: ${s.moderatorReply}`
                  ).join('\n\n');
                }
              } catch { /* ignore */ }

              const replyResult = await generateAutoReply({
                clientMessage: messageText,
                clientName: contact?.profile?.name || undefined,
                conversationHistory: conversationHistory || undefined,
                customInstructions: settings.customInstructions || undefined,
                starredExamples: starredExamples || undefined,
              });

              const willAutoSend = settings.autoSendEnabled && replyResult.confidence >= 0.5;

              await saveAiSuggestion(conversationId, msg.id, {
                suggestedReply: replyResult.reply,
                intent: replyResult.intent,
                confidence: replyResult.confidence,
                shouldAutoSend: willAutoSend,
                suggestedAction: replyResult.suggestedAction || 'none',
              });

              if (willAutoSend) {
                const { sendTextMessage } = await import('@/lib/whatsapp-api');
                const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');
                const waMessageId = await sendTextMessage(waId, replyResult.reply);
                await saveOutboundMessage({
                  to: waId,
                  type: 'text',
                  content: { text: replyResult.reply },
                  waMessageId,
                  sentBy: 'ai-auto-reply',
                });
              }

              try {
                const suggestedAction = replyResult.suggestedAction || 'none';
                if (suggestedAction === 'create_lead' || suggestedAction === 'create_task') {
                  const extractResult = await extractClientInfo({ messages: messageText });
                  const clientPhone = waId || '';
                  const clientName = extractResult.name || profileName || '';
                  if (clientName && clientPhone) {
                    await createClientFromWhatsApp({
                      name: clientName,
                      phone: clientPhone,
                      email: extractResult.email || undefined,
                      country: extractResult.country || undefined,
                    });
                  }

                  const { getFirestore: getFs } = await import('firebase-admin/firestore');
                  const db2 = getFs();
                  const convDoc = await db2.collection('whatsapp_conversations').doc(conversationId).get();
                  const convInfo = convDoc.data();
                  const moderatorId = convInfo?.assignedModerator || '';
                  const moderatorName = convInfo?.assignedModeratorName || '';

                  await createLeadFromWhatsApp({
                    clientName,
                    clientPhone,
                    clientEmail: extractResult.email || undefined,
                    assignedModerator: moderatorId,
                    assignedModeratorName: moderatorName,
                    conversationId,
                    notes: `تم الإنشاء تلقائياً - النية: ${replyResult.intent}`,
                  });

                  console.log(`Auto-created lead for conversation ${conversationId}`);
                }

                // Handle escalation — AI suggested or rule-based detection
                if (suggestedAction === 'escalate' || suggestedAction === 'assign_moderator') {
                  try {
                    const { createEscalation, sendEscalationReplyToClient } = await import('@/lib/escalation-service');

                    let aiSummary = '';
                    try {
                      const summaryResult = await summarizeConversation(conversationHistory || messageText);
                      aiSummary = summaryResult.summary || '';
                    } catch { aiSummary = `آخر رسالة: ${messageText.substring(0, 200)}`; }

                    await createEscalation({
                      conversationId,
                      reason: suggestedAction === 'escalate' ? 'complex_question' : 'explicit_request',
                      reasonDetails: `الذكاء الاصطناعي اقترح التصعيد — النية: ${replyResult.intent}`,
                      aiSummary,
                      clientPhone: waId || '',
                      clientName: profileName || undefined,
                    });

                    await sendEscalationReplyToClient(waId || '');
                    console.log(`Escalated conversation ${conversationId} — AI suggestedAction: ${suggestedAction}`);
                  } catch (escError) {
                    console.error('Escalation error (non-fatal):', escError);
                  }
                }
              } catch (followUpError) {
                console.error('Auto follow-up error (non-fatal):', followUpError);
              }
            }
          } catch (aiError) {
            console.error('AI processing error (non-fatal):', aiError);
          }
        }

        // Rule-based escalation detection (runs even if AI is disabled)
        if (messageText && conversationId) {
          try {
            const { detectEscalation, createEscalation, sendEscalationReplyToClient } = await import('@/lib/escalation-service');

            // Count AI messages in conversation to detect long conversations
            let aiMessageCount = 0;
            try {
              const { getFirestore: getFs3 } = await import('firebase-admin/firestore');
              const db3 = getFs3();
              const aiMsgSnap = await db3.collection('whatsapp_messages')
                .where('conversationId', '==', conversationId)
                .where('sentBy', '==', 'ai-auto-reply')
                .get();
              aiMessageCount = aiMsgSnap.size;
            } catch { /* non-fatal */ }

            // Check if conversation is already escalated
            const { getFirestore: getFs4 } = await import('firebase-admin/firestore');
            const db4 = getFs4();
            const convCheck = await db4.collection('whatsapp_conversations').doc(conversationId).get();
            const convCheckData = convCheck.data();

            if (!convCheckData?.escalated) {
              const escalationResult = await detectEscalation({
                conversationId,
                messageText,
                clientPhone: waId || '',
                aiMessageCount,
              });

              if (escalationResult) {
                await createEscalation({
                  conversationId,
                  reason: escalationResult.reason,
                  reasonDetails: escalationResult.details,
                  aiSummary: `آخر رسالة: ${messageText.substring(0, 200)}`,
                  clientPhone: waId || '',
                  clientName: profileName || undefined,
                });

                await sendEscalationReplyToClient(waId || '');
                console.log(`Rule-based escalation for ${conversationId}: ${escalationResult.reason}`);
              }
            }
          } catch (ruleEscError) {
            console.error('Rule-based escalation error (non-fatal):', ruleEscError);
          }
        }
      } catch (err) {
        console.error('after() AI/distribution error:', err);
      }
    });
  }

  return NextResponse.json({ status: 'ok' });
}
