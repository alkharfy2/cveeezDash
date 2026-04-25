import { NextRequest, NextResponse, after } from 'next/server';
import crypto from 'crypto';
import { saveInboundMessage, updateMessageStatus, getWhatsAppSettings, saveAiSuggestion, isConversationAiPaused, autoAssignConversation, createClientFromWhatsApp, createLeadFromWhatsApp, uploadInboundMedia, saveFeedbackRating, isAiAllowedBySchedule } from '@/lib/whatsapp-firestore';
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
        let assignedToAi = false;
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
                  console.log(`Auto-assigned conversation ${conversationId} to ${assigned.name}${assigned.isAi ? ' (AI)' : ''}`);
                  assignedToAi = !!assigned.isAi;

                  // In-app + FCM push notification for moderator assignment
                  if (!assigned.isAi && assigned.id) {
                    try {
                      const { Timestamp: Ts } = await import('firebase-admin/firestore');
                      await db.collection('notifications').add({
                        userId: assigned.id,
                        title: '💬 محادثة جديدة',
                        message: `تم تعيينك على محادثة ${profileName || waId}`,
                        type: 'whatsapp_assignment',
                        link: `/dashboard/whatsapp?conversation=${conversationId}`,
                        read: false,
                        createdAt: Ts.now(),
                      });
                      const { sendPushToUsers } = await import('@/lib/push-fcm');
                      await sendPushToUsers({
                        userIds: [assigned.id],
                        title: '💬 محادثة جديدة',
                        body: `${profileName || waId}: ${messageText.slice(0, 80) || 'رسالة جديدة'}`,
                        conversationId,
                      });
                    } catch (notifErr) {
                      console.error('FCM notification error (non-fatal):', notifErr);
                    }
                  }
                }
              } else if (convData?.assignedToAi) {
                assignedToAi = true;
              }
            }
          } catch (distError) {
            console.error('Distribution error (non-fatal):', distError);
          }
        }

        // Escalation keyword detection — auto-transfer from AI to moderator
        if (messageText && conversationId && assignedToAi) {
          try {
            const { ESCALATION_KEYWORDS } = await import('@/lib/policy-templates');
            const normalizedMsg = messageText.trim().toLowerCase();
            const isEscalation = ESCALATION_KEYWORDS.some(kw =>
              normalizedMsg.includes(kw.toLowerCase())
            );
            if (isEscalation) {
              console.log(`Escalation keyword detected in conversation ${conversationId}, transferring to moderator`);
              const { getFirestore: getFs } = await import('firebase-admin/firestore');
              const { Timestamp: Ts } = await import('firebase-admin/firestore');
              const dbEsc = getFs();
              // Clear AI assignment so findBestModerator picks a human
              await dbEsc.collection('whatsapp_conversations').doc(conversationId).update({
                assignedToAi: false,
                assignedModerator: null,
                assignedModeratorName: null,
              });
              // Re-assign to a real moderator
              const { findBestModerator: findMod } = await import('@/lib/whatsapp-firestore');
              // Temporarily force non-hybrid to get a human
              const humanMod = await (async () => {
                const { getDistributionSettings } = await import('@/lib/whatsapp-firestore');
                const settings = await getDistributionSettings();
                // If hybrid, we need to find a moderator directly
                if (settings.distributionMode === 'hybrid') {
                  const usersSnap = await dbEsc.collection('users')
                    .where('isActive', '==', true)
                    .where('role', '==', 'moderator')
                    .get();
                  const tenMinAgo = Ts.fromMillis(Date.now() - 10 * 60 * 1000);
                  const online = usersSnap.docs
                    .filter(d => !d.data().isTrainee)
                    .filter(d => {
                      const ls = d.data().lastSeenAt;
                      return ls && ls.toMillis() > tenMinAgo.toMillis();
                    });
                  if (online.length > 0) {
                    const pick = online[0];
                    return { id: pick.data().uid as string, name: pick.data().name as string };
                  }
                  return null;
                }
                return findMod();
              })();
              if (humanMod && !humanMod.isAi) {
                const { assignModerator: assignMod } = await import('@/lib/whatsapp-firestore');
                await assignMod(conversationId, humanMod.id, humanMod.name);
                assignedToAi = false;

                // Send transfer message to client
                const { sendTextMessage: sendEscMsg } = await import('@/lib/whatsapp-api');
                const { saveOutboundMessage: saveEscMsg } = await import('@/lib/whatsapp-firestore');
                const escText = 'تم تحويلك لأحد أعضاء فريقنا 🙌 هيرد عليك في أقرب وقت!';
                const escId = await sendEscMsg(waId, escText);
                await saveEscMsg({
                  to: waId,
                  type: 'text',
                  content: { text: escText },
                  waMessageId: escId,
                  sentBy: 'escalation-system',
                });

                // In-app + FCM push for the human moderator
                try {
                  await dbEsc.collection('notifications').add({
                    userId: humanMod.id,
                    title: '🙋 طلب تحويل من AI',
                    message: `عميل ${profileName || waId} طلب التحدث مع إنسان`,
                    type: 'whatsapp_escalation',
                    link: `/dashboard/whatsapp?conversation=${conversationId}`,
                    read: false,
                    createdAt: Ts.now(),
                  });
                  const { sendPushToUsers } = await import('@/lib/push-fcm');
                  await sendPushToUsers({
                    userIds: [humanMod.id],
                    title: '🙋 طلب تحويل من AI',
                    body: `${profileName || waId}: محتاج إنسان`,
                    conversationId,
                  });
                } catch { /* non-fatal */ }

                console.log(`Escalation: transferred ${conversationId} from AI to ${humanMod.name}`);
              }
            }
          } catch (escKeyErr) {
            console.error('Escalation keyword error (non-fatal):', escKeyErr);
          }
        }

        // AI processing — with double-reply guard
        if (messageText && conversationId && !handledOptOut) {
          try {
            const settings = await getWhatsAppSettings();
            const aiPausedForConv = await isConversationAiPaused(conversationId);

            // Re-read conversation to get latest assignment after possible changes above
            let convIsAiAssigned = assignedToAi;
            if (!assignedToAi) {
              try {
                const { getFirestore: getFsCheck } = await import('firebase-admin/firestore');
                const dbCheck = getFsCheck();
                const freshConv = await dbCheck.collection('whatsapp_conversations').doc(conversationId).get();
                convIsAiAssigned = freshConv.data()?.assignedToAi === true;
              } catch { /* use previous value */ }
            }

            // Double-reply guard: In hybrid mode, only AI processes if assigned to AI
            const { getDistributionSettings: getDistSettings } = await import('@/lib/whatsapp-firestore');
            const distSettings = await getDistSettings();
            const isHybridMode = distSettings.distributionMode === 'hybrid' && distSettings.distributionEnabled;
            const scheduleAllowsAi = isAiAllowedBySchedule(distSettings);

            // Should AI process this message?
            const shouldAiProcess = isHybridMode
              ? (settings.aiEnabled && convIsAiAssigned && !aiPausedForConv && scheduleAllowsAi)  // Hybrid: must be AI-enabled + assigned to AI + not paused + in schedule
              : (settings.aiEnabled && !aiPausedForConv && scheduleAllowsAi);  // Normal: follow global setting + schedule

            if (shouldAiProcess) {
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

              // In hybrid mode: AI always auto-sends when assigned (uses hybrid threshold)
              // In normal mode: follows autoSendEnabled setting
              const confidenceThreshold = isHybridMode
                ? (distSettings.hybridAiConfidenceThreshold || 0.5)
                : 0.5;
              const willAutoSend = isHybridMode
                ? (convIsAiAssigned && replyResult.confidence >= confidenceThreshold)
                : (settings.autoSendEnabled && replyResult.confidence >= confidenceThreshold);
              const aiSentBy = isHybridMode ? 'ai-hybrid-reply' : 'ai-auto-reply';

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
                  sentBy: aiSentBy,
                });
              } else if (isHybridMode && convIsAiAssigned && replyResult.confidence < confidenceThreshold) {
                // Low confidence in hybrid mode — notify nearest moderator
                try {
                  const { getFirestore: getFsNotif } = await import('firebase-admin/firestore');
                  const { Timestamp: TsNotif } = await import('firebase-admin/firestore');
                  const dbNotif = getFsNotif();
                  // Find any online moderator to notify
                  const usersNotif = await dbNotif.collection('users')
                    .where('isActive', '==', true)
                    .where('role', '==', 'moderator')
                    .get();
                  const tenMinAgoN = TsNotif.fromMillis(Date.now() - 10 * 60 * 1000);
                  const onlineNotif = usersNotif.docs.filter(d => {
                    const ls = d.data().lastSeenAt;
                    return ls && ls.toMillis() > tenMinAgoN.toMillis() && !d.data().isTrainee;
                  });
                  if (onlineNotif.length > 0) {
                    const targetUid = onlineNotif[0].data().uid;
                    await dbNotif.collection('notifications').add({
                      userId: targetUid,
                      title: '⚠️ AI بثقة منخفضة',
                      message: `AI رد على ${profileName || waId} بثقة ${Math.round(replyResult.confidence * 100)}% — يرجى المراجعة`,
                      type: 'ai_low_confidence',
                      link: `/dashboard/whatsapp?conversation=${conversationId}`,
                      read: false,
                      createdAt: TsNotif.now(),
                    });
                    const { sendPushToUsers } = await import('@/lib/push-fcm');
                    await sendPushToUsers({
                      userIds: [targetUid],
                      title: '⚠️ AI بثقة منخفضة',
                      body: `راجع رد AI على ${profileName || waId}`,
                      conversationId,
                    });
                  }
                } catch { /* non-fatal */ }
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

        // AI Client Classification (runs after at least 3 messages)
        if (messageText && conversationId) {
          try {
            const { getFirestore: getFsCls } = await import('firebase-admin/firestore');
            const { Timestamp: TsCls } = await import('firebase-admin/firestore');
            const dbCls = getFsCls();
            const convCls = await dbCls.collection('whatsapp_conversations').doc(conversationId).get();
            const convClsData = convCls.data();
            const msgCount = convClsData?.messageCount || 0;
            const existingClassification = convClsData?.clientClassification;
            const classifiedAt = convClsData?.classifiedAt?.toMillis?.() || 0;
            const lastMsgAt = convClsData?.lastMessageAt?.toMillis?.() || Date.now();
            // Classify if: 3+ messages AND (never classified OR 5+ new messages since last classification)
            const messagesChangedSince = classifiedAt ? (lastMsgAt - classifiedAt > 0) : true;
            const shouldClassify = msgCount >= 3 && (!existingClassification || (msgCount % 5 === 0 && messagesChangedSince));
            if (shouldClassify) {
              // Fetch recent messages for context
              let classifyHistory = '';
              try {
                const clsMsgs = await dbCls.collection('whatsapp_messages')
                  .where('conversationId', '==', conversationId)
                  .orderBy('timestamp', 'desc')
                  .limit(10)
                  .get();
                classifyHistory = clsMsgs.docs.reverse().map(m => {
                  const d = m.data();
                  const dir = d.direction === 'inbound' ? 'العميل' : 'CVeeez';
                  const text = d.content?.text || '[ملف/صورة]';
                  return `${dir}: ${text}`;
                }).join('\n');
              } catch { /* ignore */ }

              if (classifyHistory) {
                const { classifyClient } = await import('@/ai/flows/classify-client');
                const clsResult = await classifyClient({
                  conversationHistory: classifyHistory,
                  clientName: convClsData?.clientName || profileName || undefined,
                  messageCount: msgCount,
                });

                await dbCls.collection('whatsapp_conversations').doc(conversationId).update({
                  clientClassification: clsResult.classification,
                  classificationConfidence: clsResult.confidence,
                  classificationReason: clsResult.reason,
                  classifiedAt: TsCls.now(),
                });

                // Notify moderator if hot or urgent
                if (clsResult.classification === 'hot' || clsResult.classification === 'urgent') {
                  const modId = convClsData?.assignedModerator;
                  if (modId) {
                    try {
                      const clsTitle = clsResult.classification === 'hot' ? '🔥 عميل ساخن!' : '⚡ عميل عاجل!';
                      await dbCls.collection('notifications').add({
                        userId: modId,
                        title: clsTitle,
                        message: `${convClsData?.clientName || waId} — ${clsResult.reason}`,
                        type: 'client_classification',
                        link: `/dashboard/whatsapp?conversation=${conversationId}`,
                        read: false,
                        createdAt: TsCls.now(),
                      });
                      const { sendPushToUsers } = await import('@/lib/push-fcm');
                      await sendPushToUsers({
                        userIds: [modId],
                        title: clsTitle,
                        body: `${convClsData?.clientName || waId}`,
                        conversationId,
                      });
                    } catch { /* non-fatal */ }
                  }
                }
                console.log(`Classified ${conversationId} as ${clsResult.classification} (${Math.round(clsResult.confidence * 100)}%)`);
              }
            }
          } catch (clsError) {
            console.error('Client classification error (non-fatal):', clsError);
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
