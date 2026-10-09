import { shadowReceipt } from '@/lib/money/server/receipt';
import Groq from 'groq-sdk';
import { FALLBACK_GEMINI_MODEL } from '@/ai/genkit';

/**
 * Vision model for reading a payment receipt.
 *
 * Read from the shared ladder, never pinned. Google already 404s the whole 2.5
 * line for recently-created keys and retires it for everyone on 2026-10-16, and
 * a dead model HERE does not degrade quietly — it stops payments being
 * verified, which stops orders.
 */
const GEMINI_VISION_MODEL = FALLBACK_GEMINI_MODEL.replace(/^googleai\//, '');

export interface PaymentData {
  amount: number | null;
  currency: string;
  confidence: 'high' | 'medium' | 'low';
  paymentMethod?: string;
  transactionId?: string;
  senderName?: string;
  receiverName?: string;
  date?: string;
  rawText?: string;
}

interface MatchedTask {
  taskId: string;
  taskDisplayId: string;
  clientName: string;
  financialRemaining: number;
  financialTotal: number;
  amountMatch: boolean;
  difference: number;
  differencePercentage: number;
}

export interface PaymentAnalysisResult {
  success: boolean;
  paymentData: PaymentData | null;
  matchedTask: MatchedTask | null;
  error?: string;
}

// Same prompt used in verify-payment — no new AI flow
const PAYMENT_PROMPT = `أنت خبير في تحليل إيصالات الدفع وسكرين شوت التحويلات البنكية والمحافظ الإلكترونية.

قم بتحليل هذه الصورة واستخرج المعلومات التالية:

1. **المبلغ المالي**: استخرج المبلغ الرئيسي للتحويل/الدفع (الأرقام فقط بدون العملة)
2. **العملة**: (EGP, USD, SAR, إلخ) - إذا لم تظهر، افترض EGP
3. **طريقة الدفع**: (InstaPay, Vodafone Cash, تحويل بنكي, فوري، إلخ)
4. **رقم العملية/المرجع**: إن وجد
5. **اسم المرسل**: إن وجد
6. **اسم المستلم**: إن وجد
7. **التاريخ**: إن وجد

أجب بصيغة JSON فقط (بدون markdown code blocks):
{
  "amount": رقم المبلغ (number فقط، مثال: 500),
  "currency": "EGP",
  "paymentMethod": "اسم طريقة الدفع",
  "transactionId": "رقم العملية أو null",
  "senderName": "اسم المرسل أو null",
  "receiverName": "اسم المستلم أو null",
  "date": "التاريخ أو null",
  "confidence": "high" أو "medium" أو "low",
  "rawText": "النص الكامل المستخرج من الصورة"
}

ملاحظات مهمة:
- إذا ظهر أكثر من مبلغ، اختر المبلغ الرئيسي للتحويل (عادة الأكبر أو المميز)
- تجاهل الرسوم والعمولات، ركز على مبلغ التحويل
- إذا لم تستطع تحديد المبلغ بثقة، اضبط confidence على "low"
- أرجع amount بقيمة null إذا لم تجد أي مبلغ`;

async function analyzeWithGroq(dataUrl: string): Promise<string> {
  const groq = new Groq({ apiKey: (process.env.GROQ_API_KEY || '').trim() });
  const completion = await groq.chat.completions.create({
    model: 'meta-llama/llama-4-scout-17b-16e-instruct',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: PAYMENT_PROMPT },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
    temperature: 0.1,
    max_completion_tokens: 1024,
  });
  return completion.choices[0]?.message?.content || '';
}

async function analyzeWithGemini(dataUrl: string): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY not configured');

  const base64Match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!base64Match) throw new Error('Invalid image format for Gemini');

  const response = await fetch(
    // gemini-2.0-flash has a free-tier limit of 0 (always 429); 2.5-flash-lite works on free tier.
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_VISION_MODEL}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: PAYMENT_PROMPT },
              { inline_data: { mime_type: base64Match[1], data: base64Match[2] } },
            ],
          },
        ],
        generationConfig: { temperature: 0.1 },
      }),
    }
  );

  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(`Gemini API error: ${JSON.stringify(errorData)}`);
  }

  const data = await response.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

/**
 * OCR ONLY — download the receipt image, extract the payment fields, parse.
 * NO Firestore side effects, no task matching, no messaging: this is the piece
 * the funnel's auto-unlock (unlock-core.ts) needs on its own, extracted so both
 * paths read receipts with EXACTLY the same models and parsing quirks.
 *
 * Returns null when no amount could be found at all; throws when both AI
 * providers are down (callers decide whether that is fatal or "go to a human").
 */
export async function extractReceiptData(imageUrl: string): Promise<PaymentData | null> {
  // 1. Download image and convert to base64 data URL (same approach as verify-payment)
  let mediaUrl = imageUrl;
  if (!imageUrl.startsWith('data:')) {
    const imgResponse = await fetch(imageUrl);
    const arrayBuffer = await imgResponse.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString('base64');
    const contentType = imgResponse.headers.get('content-type') || 'image/jpeg';
    mediaUrl = `data:${contentType};base64,${base64}`;
  }

  // 2. Analyze with Groq (primary) + Gemini (fallback)
  let responseText = '';
  try {
    responseText = await analyzeWithGroq(mediaUrl);
  } catch (groqErr: unknown) {
    const groqMsg = groqErr instanceof Error ? groqErr.message : String(groqErr);
    try {
      responseText = await analyzeWithGemini(mediaUrl);
    } catch (geminiErr: unknown) {
      const geminiMsg = geminiErr instanceof Error ? geminiErr.message : String(geminiErr);
      throw new Error(`Both AI providers failed. Groq: ${groqMsg}, Gemini: ${geminiMsg}`);
    }
  }

  // 3. Parse AI response
  let parsedResult;
  try {
    const jsonMatch = responseText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      parsedResult = JSON.parse(jsonMatch[0]);
    } else {
      throw new Error('No JSON found');
    }
  } catch {
    const amountMatch = responseText.match(/(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)/);
    if (amountMatch) {
      parsedResult = {
        amount: parseFloat(amountMatch[1].replace(/,/g, '')),
        currency: 'EGP',
        confidence: 'low',
        rawText: responseText,
      };
    } else {
      return null;
    }
  }

  return {
    amount: parsedResult.amount != null ? parseFloat(parsedResult.amount) : null,
    currency: parsedResult.currency || 'EGP',
    confidence: parsedResult.confidence || 'medium',
    paymentMethod: parsedResult.paymentMethod || undefined,
    transactionId: parsedResult.transactionId || undefined,
    senderName: parsedResult.senderName || undefined,
    receiverName: parsedResult.receiverName || undefined,
    date: parsedResult.date || undefined,
    rawText: parsedResult.rawText || undefined,
  };
}

/**
 * Analyze a payment screenshot and match with tasks.
 * Uses Groq (primary) + Gemini (fallback) — same AI logic as verify-payment.
 */
export async function analyzeAndProcessPayment(params: {
  imageUrl: string;
  conversationId: string;
  messageId: string;
}): Promise<PaymentAnalysisResult> {
  const { imageUrl, conversationId, messageId } = params;

  const paymentData = await extractReceiptData(imageUrl);
  if (!paymentData) {
    return { success: false, paymentData: null, matchedTask: null, error: 'لم يتم العثور على مبلغ في الصورة' };
  }

  // 4. Store result in message metadata
  const { getFirestore, Timestamp, FieldValue } = await import('firebase-admin/firestore');
  const { getApps, initializeApp, cert } = await import('firebase-admin/app');

  if (getApps().length === 0) {
    const svcJson = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (svcJson) {
      initializeApp({ credential: cert(JSON.parse(svcJson)) });
    } else {
      const projectId = process.env.FIREBASE_PROJECT_ID;
      const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
      let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
      if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
      privateKey = privateKey.replace(/^["']|["']$/g, '');
      initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
    }
  }

  const db = getFirestore();
  const now = Timestamp.now();

  try {
    await db.collection('whatsapp_messages').doc(messageId).update({
      updatedAt: FieldValue.serverTimestamp(),
      'metadata.paymentAnalysis': {
        amount: paymentData.amount,
        currency: paymentData.currency,
        confidence: paymentData.confidence,
        paymentMethod: paymentData.paymentMethod || null,
        transactionId: paymentData.transactionId || null,
        senderName: paymentData.senderName || null,
        receiverName: paymentData.receiverName || null,
        date: paymentData.date || null,
        analyzedAt: now,
      },
    });
  } catch (err) {
    console.error('Failed to update message metadata:', err);
  }

  // 5. Search for matching task
  let matchedTask: MatchedTask | null = null;
  try {
    const convDoc = await db.collection('whatsapp_conversations').doc(conversationId).get();
    const convData = convDoc.data();

    if (convData && paymentData.amount) {
      const clientPhone = (convData.clientPhone as string) || '';
      const clientName = (convData.clientName as string) || (convData.profileName as string) || '';
      const assignedModerator = (convData.assignedModerator as string) || '';

      if (clientPhone) {
        const normalizedPhone = clientPhone.startsWith('+') ? clientPhone : `+${clientPhone}`;
        const strippedPhone = clientPhone.replace('+', '');

        // Query tasks with outstanding payment by phone (try both formats)
        const q1 = await db
          .collection('tasks')
          .where('clientPhone', '==', normalizedPhone)
          .where('paymentStatus', 'in', ['unpaid', 'partial'])
          .limit(5)
          .get();

        let q2: FirebaseFirestore.QuerySnapshot = { docs: [], empty: true, size: 0 } as unknown as FirebaseFirestore.QuerySnapshot;
        if (q1.empty) {
          q2 = await db
            .collection('tasks')
            .where('clientPhone', '==', strippedPhone)
            .where('paymentStatus', 'in', ['unpaid', 'partial'])
            .limit(5)
            .get();
        }

        const taskDocs = [...q1.docs, ...q2.docs];

        for (const taskDoc of taskDocs) {
          const task = taskDoc.data();
          const remaining = task.financialRemaining || 0;
          const total = task.financialTotal || 0;

          if (remaining > 0) {
            const diff = paymentData.amount! - remaining;
            const diffPercentage = remaining > 0 ? (Math.abs(diff) / remaining) * 100 : 100;
            const isMatch = diffPercentage <= 5; // ±5% tolerance

            matchedTask = {
              taskId: taskDoc.id,
              taskDisplayId: task.taskId || taskDoc.id,
              clientName: task.clientName || clientName,
              financialRemaining: remaining,
              financialTotal: total,
              amountMatch: isMatch,
              difference: Math.round(diff * 100) / 100,
              differencePercentage: Math.round(diffPercentage * 10) / 10,
            };

            if (isMatch) break; // Exact match found
          }
        }

        // NIGHT-SALE LAST MILE: no existing task matched this payer. Before this, a brand-new
        // customer's receipt dead-ended in "جاري مراجعة الدفعة" until morning — the AI sold and
        // collected, then dropped the order. If the receipt is high-confidence AND the amount
        // matches what this conversation was actually quoted (or an official catalog price),
        // open the task + sale automatically. The module messages the client itself; the
        // step-9 reply below stays silent for this case via its duplicate-replay guard
        // (amountMatch=true + appliedNow=false), so the client gets exactly one confirmation.
        if (!matchedTask && paymentData.amount && paymentData.confidence === 'high') {
          try {
            const { autoCreateTaskFromReceipt } = await import('./night-sale');
            const night = await autoCreateTaskFromReceipt({
              conversationId,
              messageId,
              clientName,
              clientPhone,
              amount: paymentData.amount,
              currency: paymentData.currency,
              confidence: paymentData.confidence,
              paymentMethod: paymentData.paymentMethod || null,
              transactionId: paymentData.transactionId || null,
              receiptDate: paymentData.date || null,
              receiverName: paymentData.receiverName || null,
            });
            if (night) {
              await shadowReceipt(db, { source: 'ocr', sourceId: messageId, amount: paymentData.amount, allocatedAmount: paymentData.amount, currency: paymentData.currency, reference: paymentData.transactionId || null, method: paymentData.paymentMethod, target: { type: 'task', id: night.taskId }, actor: 'system:ocr', at: now.toDate(), payload: paymentData });
              matchedTask = {
                taskId: night.taskId,
                taskDisplayId: night.taskDisplayId,
                clientName: clientName || '',
                financialRemaining: night.remaining,
                financialTotal: night.total,
                amountMatch: true,
                difference: 0,
                differencePercentage: 0,
              };
            }
          } catch (nightErr) {
            console.error('[night-sale] auto-create attempt failed (falling back to review):', nightErr);
          }
        }

        // 6. Create notification for assigned moderator
        if (assignedModerator && paymentData.amount) {
          const isLow = paymentData.confidence === 'low';
          const notifTitle = isLow
            ? '📷 صورة مستلمة — مراجعة يدوية مطلوبة'
            : '💰 إيصال دفع مستلم';

          let notifMessage = '';
          if (!isLow) {
            notifMessage = `تم استلام إيصال دفع من ${clientName || clientPhone}:\nالمبلغ: ${paymentData.amount} ${paymentData.currency}`;
            if (paymentData.paymentMethod) notifMessage += ` | ${paymentData.paymentMethod}`;
            if (matchedTask) {
              if (matchedTask.amountMatch) {
                notifMessage += `\n✅ متطابق مع التاسك ${matchedTask.taskDisplayId} (المتبقي: ${matchedTask.financialRemaining})`;
              } else {
                notifMessage += `\n⚠️ المبلغ في الإيصال ${paymentData.amount} بينما المتبقي ${matchedTask.financialRemaining} في التاسك ${matchedTask.taskDisplayId}`;
              }
            }
          } else {
            notifMessage = `تم استلام صورة من ${clientName || clientPhone} — يرجى مراجعتها يدوياً`;
          }

          await db.collection('notifications').add({
            userId: assignedModerator,
            title: notifTitle,
            message: notifMessage,
            type: 'payment',
            link: `/dashboard/whatsapp?conversation=${conversationId}`,
            isRead: false,
            createdAt: now,
          });
        }

        // 7. Auto-update task financialPaid when amount matches — idempotent + atomic
        //    نمنع تطبيق نفس رسالة الدفع مرتين (إعادة إرسال webhook أو قراءة يدوية مكررة لنفس الصورة)
        let appliedNow = false; // اتطبّقت الدفعة فعلاً في هذه المرة؟ (للتسجيل الدقيق في step 8)
        if (matchedTask?.amountMatch && paymentData.amount && paymentData.confidence !== 'low') {
          try {
            const amount = paymentData.amount;
            const taskRef = db.collection('tasks').doc(matchedTask.taskId);

            const applyResult = await db.runTransaction(async (tx) => {
              const snap = await tx.get(taskRef);
              const data = snap.data();
              if (!data) return { status: 'no-task' as const };

              const appliedIds: string[] = Array.isArray(data.appliedPaymentMessageIds) ? data.appliedPaymentMessageIds : [];
              if (messageId && appliedIds.includes(messageId)) {
                return { status: 'duplicate' as const };
              }

              const currentPaid = (data.financialPaid as number) || 0;
              const total = (data.financialTotal as number) || 0;
              const newPaid = currentPaid + amount;
              const newRemaining = Math.max(0, total - newPaid);
              const newPaymentStatus = newRemaining <= 0 ? 'paid' : 'partial';

              tx.update(taskRef, {
                financialPaid: newPaid,
                financialRemaining: newRemaining,
                paymentStatus: newPaymentStatus,
                lastPaymentAt: now,
                lastPaymentAmount: amount,
                lastPaymentMethod: paymentData.paymentMethod || null,
                lastPaymentSource: 'whatsapp-auto',
                appliedPaymentMessageIds: messageId ? [...appliedIds, messageId] : appliedIds,
                updatedAt: now,
              });
              return { status: 'applied' as const, newPaymentStatus };
            });

            if (applyResult.status === 'duplicate') {
              console.log(`Payment message ${messageId} already applied to task ${matchedTask.taskDisplayId} — skipped (idempotent)`);
            } else if (applyResult.status === 'applied') {
              appliedNow = true;
              await shadowReceipt(db, { source: 'ocr', sourceId: messageId, amount, currency: paymentData.currency, reference: paymentData.transactionId || null, method: paymentData.paymentMethod, target: { type: 'task', id: matchedTask.taskId }, actor: 'system:ocr', at: now.toDate(), payload: paymentData });
              // Notify admin about auto-applied payment
              const adminUsers = await db.collection('users')
                .where('role', '==', 'admin')
                .limit(3)
                .get();

              for (const adminDoc of adminUsers.docs) {
                await db.collection('notifications').add({
                  userId: adminDoc.id,
                  title: '💰 تم تطبيق دفعة تلقائياً',
                  message: `تم تحديث التاسك ${matchedTask.taskDisplayId} — المبلغ: ${amount} ${paymentData.currency} | الحالة: ${applyResult.newPaymentStatus === 'paid' ? 'مدفوع بالكامل' : 'مدفوع جزئياً'} | العميل: ${matchedTask.clientName}`,
                  type: 'payment',
                  link: `/dashboard/tasks?taskId=${matchedTask.taskId}`,
                  isRead: false,
                  createdAt: now,
                });
              }

              console.log(`Auto-applied payment ${amount} to task ${matchedTask.taskDisplayId} — new status: ${applyResult.newPaymentStatus}`);
            }
          } catch (taskUpdateErr) {
            console.error('Failed to auto-update task payment:', taskUpdateErr);
          }
        }

        // 8. Save to payment_verifications collection
        if (paymentData.amount && paymentData.confidence !== 'low') {
          await db.collection('payment_verifications').add({
            conversationId,
            messageId,
            imageUrl,
            clientPhone: clientPhone || '',
            clientName: clientName || '',
            extractedAmount: paymentData.amount,
            currency: paymentData.currency,
            confidence: paymentData.confidence,
            paymentMethod: paymentData.paymentMethod || null,
            transactionId: paymentData.transactionId || null,
            senderName: paymentData.senderName || null,
            receiverName: paymentData.receiverName || null,
            matchedTaskId: matchedTask?.taskId || null,
            matchedTaskDisplayId: matchedTask?.taskDisplayId || null,
            amountMatch: matchedTask?.amountMatch || false,
            autoApplied: appliedNow,
            status: matchedTask?.amountMatch ? 'matched' : 'pending',
            createdAt: now,
            updatedAt: now,
          });
        }

        // 8. Update conversation with payment detection flag
        try {
          const convUpdateData: Record<string, unknown> = {
            hasPaymentScreenshot: true,
            lastPaymentAmount: paymentData.amount,
            lastPaymentCurrency: paymentData.currency,
            lastPaymentConfidence: paymentData.confidence,
            lastPaymentAt: now,
            updatedAt: now,
          };
          if (matchedTask) {
            convUpdateData.lastPaymentMatchedTaskId = matchedTask.taskId;
            convUpdateData.lastPaymentAmountMatch = matchedTask.amountMatch;
          }
          await db.collection('whatsapp_conversations').doc(conversationId).update(convUpdateData);
        } catch (convErr) {
          console.error('Failed to update conversation payment flag:', convErr);
        }

        // Auto-tag «اشترى/purchased» ONLY on a CONFIRMED sale — a payment matched to a
        // task whose amount matches. The `purchased` tag is consumed downstream as a
        // confirmed-buyer proxy (sales-stats, follow-up routing, broadcast exclusion,
        // FB audiences), so a merely-readable/unmatched receipt must NOT set it — it
        // keeps only its banknote badge (hasPaymentScreenshot). No CAPI fires here.
        if (matchedTask?.amountMatch) {
          try {
            const { addConversationTags } = await import('@/lib/whatsapp/conversations');
            await addConversationTags(conversationId, ['purchased']);
          } catch (tagErr) {
            console.error('Failed to auto-tag purchased:', tagErr);
          }
        }

        // 9. Auto-reply to client confirming payment receipt
        //
        // The DUPLICATE case must stay silent. The task update above is idempotent via
        // appliedPaymentMessageIds, so a retry (webhook redelivery, manual re-analysis of the
        // same image) sets appliedNow=false — which used to fall through to the "جاري مراجعة
        // الدفعة" wording and told a customer their payment was still under review AFTER they had
        // already been sent a confirmation. Two contradictory messages about their money.
        // NOT gated on confidence: step 7 applies medium-confidence matches too, so a medium
        // replay also arrives here with appliedNow=false — the old `=== 'high'` condition let it
        // send a second "جاري مراجعة الدفعة" on every webhook redelivery.
        const isDuplicateReplay = !appliedNow && matchedTask?.amountMatch === true;
        if (isDuplicateReplay) {
          console.log(`[payment] duplicate receipt replay for ${conversationId} — no second reply`);
        }
        if (paymentData.amount && paymentData.confidence !== 'low' && !isDuplicateReplay) {
          try {
            const { sendTextMessage } = await import('@/lib/whatsapp-api');
            const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');

            // STRONG MATCH → confirm outright (owner decision 2026-08-04). The payment was already
            // applied to the task above in an idempotent transaction, so telling the client it is
            // still "under review" was both untrue and a dead end at 3am with no human to review it.
            //
            // The bar is deliberately narrow: the OCR must be high-confidence AND the amount must
            // match an outstanding task within ±5%. Anything weaker keeps the old wording and waits
            // for a human — we would rather make a paying customer wait than confirm a bad receipt.
            const strongMatch =
              paymentData.confidence === 'high' && matchedTask?.amountMatch === true && appliedNow;

            const replyMsg = strongMatch
              ? `✅ تم تأكيد الدفع، وصلنا ${paymentData.amount} ${paymentData.currency} 🙏\n\n`
                + `بدأنا شغل حضرتك من دلوقتي، والتسليم خلال 24 ساعة.\n`
                + `لو محتاج تضيف أي تفاصيل على الـ CV ابعتها هنا في أي وقت.`
              : `✅ تم استلام إيصال الدفع بنجاح!\n\n💰 المبلغ: ${paymentData.amount} ${paymentData.currency}${paymentData.paymentMethod ? `\n💳 الطريقة: ${paymentData.paymentMethod}` : ''}\n\nجاري مراجعة الدفعة وسيتم تأكيدها قريباً. شكراً لك! 🙏`;

            const waMessageId = await sendTextMessage(clientPhone, replyMsg);
            await saveOutboundMessage({
              to: clientPhone,
              type: 'text',
              content: { text: replyMsg },
              waMessageId,
              sentBy: 'payment-system',
            });
            // Ownership stamp: the AI reply pipeline runs in PARALLEL off the same webhook and
            // re-reads the conversation right before sending — this tells it a payment reply
            // already went out, so it stays silent instead of adding a second voice.
            try {
              await db.collection('whatsapp_conversations').doc(conversationId).set(
                { paymentHandledAt: Timestamp.now() }, { merge: true },
              );
            } catch { /* non-fatal */ }
            if (strongMatch) {
              console.log(`[payment] auto-CONFIRMED ${paymentData.amount} for task ${matchedTask?.taskDisplayId}`);
            }
          } catch (replyErr) {
            console.error('Payment auto-reply error (non-fatal):', replyErr);
          }
        }
      }
    }
  } catch (err) {
    console.error('Task matching/notification error:', err);
  }

  return {
    success: paymentData.amount !== null,
    paymentData,
    matchedTask,
  };
}
