import { saveInboundMessage, saveFeedbackRating } from '@/lib/whatsapp-firestore';
import type { InboundSaveResult } from '@/lib/whatsapp/messages';

/**
 * `thread` is where the save put the message and how to answer it (phone digits
 * or a BSUID for a username-only customer). The slow path MUST use it instead
 * of re-deriving `wa_id || from` — for a phone-less sender that is undefined,
 * and for a known customer who just adopted a username it is a different id
 * than the thread that holds their history.
 */
export type FastPathResult = { skipAi?: boolean; thread?: InboundSaveResult };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleInboundFastPath(body: any, value: any): Promise<FastPathResult> {
  if (!value.messages?.length) return {};

  // A customer who changes their phone gets a NEW business-scoped user ID; Meta
  // announces it with a system message (docs: business-scoped-user-ids). Re-key
  // every thread that carried the old id so the next inbound (which arrives with
  // the new id only) still lands on their history. Not a customer message: no
  // save, no AI.
  const sysMsg = value.messages[0];
  if (sysMsg?.type === 'system' && sysMsg.system?.type === 'user_changed_user_id') {
    const newId = String(sysMsg.system.user_id || '');
    const oldId = String(sysMsg.from_user_id || value.contacts?.[0]?.user_id || '');
    if (newId && oldId && newId !== oldId) {
      try {
        const { getDb, FieldValue } = await import('@/lib/whatsapp/db');
        const db = getDb();
        const hits = await db.collection('whatsapp_conversations').where('clientUserId', '==', oldId).limit(5).get();
        for (const d of hits.docs) {
          await d.ref.update({ clientUserId: newId, previousUserIds: FieldValue.arrayUnion(oldId) });
        }
        console.log(`[fast-path] user_changed_user_id: ${hits.size} thread(s) re-keyed ${oldId} → ${newId}`);
      } catch (e) {
        console.error('[fast-path] user_changed_user_id re-key failed:', e);
      }
    }
    return { skipAi: true };
  }

  const saved = await saveInboundMessage(body);
  if (!saved) {
    // Duplicate webhook redelivery (Meta resends the SAME wamid until it receives our 200). The
    // inbound was already stored + already processed on the first delivery, and the AI send path is
    // NOT idempotent — re-running it would double-send a reply. Skip AI AND all side effects
    // (broadcast counting, button handlers) so a redelivery is a true no-op.
    console.log('[fast-path] duplicate inbound webhook (same wamid) — skipping AI + side effects');
    return { skipAi: true };
  }

  // Track broadcast replies — increment 'replied' stat (broadcasts go to phones only)
  const inWaId = saved.phone;
  if (inWaId) {
    try {
      const { findRecentBroadcastByPhone, incrementBroadcastStat: incReplied } = await import('@/lib/broadcast-service');
      const bc = await findRecentBroadcastByPhone(inWaId);
      if (bc) {
        await incReplied(bc.broadcastId, 'replied');
      }
    } catch { /* non-fatal */ }
  }

  const msg = value.messages[0];

  // Designer task buttons (تم الاستلام / رفض المهمة) — handles BOTH a free-form
  // interactive button_reply id and a template quick-reply payload. A recognized
  // tap is dispatched to the task handler and the client AI pipeline is skipped.
  const taskBtn =
    (msg.type === 'interactive' && msg.interactive?.button_reply?.id) ||
    (msg.type === 'button' && msg.button?.payload) ||
    '';
  if (typeof taskBtn === 'string' && (taskBtn.startsWith('task_ack_') || taskBtn.startsWith('task_reject_'))) {
    const senderWaId = value.contacts?.[0]?.wa_id || msg.from;
    try {
      const { handleDesignerTaskButton } = await import('@/lib/whatsapp/team-alerts');
      const handled = await handleDesignerTaskButton(taskBtn, senderWaId);
      if (handled) return { skipAi: true, thread: saved };
    } catch (e) {
      console.error('[fast-path] designer task button failed:', e);
    }
  }

  // Shift check-in buttons (هدخل دلوقتي / إجازة النهاردة) — same dual shape.
  if (typeof taskBtn === 'string' && (taskBtn.startsWith('shift_ready_') || taskBtn.startsWith('shift_off_'))) {
    const senderWaId = value.contacts?.[0]?.wa_id || msg.from;
    try {
      const { handleShiftCheckinButton } = await import('@/lib/whatsapp/shift-checkin');
      const handled = await handleShiftCheckinButton(taskBtn, senderWaId);
      if (handled) return { skipAi: true, thread: saved };
    } catch (e) {
      console.error('[fast-path] shift checkin button failed:', e);
    }
  }

  // Feedback button replies
  if (msg.type === 'interactive') {
    const buttonId = msg.interactive?.button_reply?.id || '';
    if (buttonId.startsWith('feedback_')) {
      const waId = saved.address;
      const feedbackConvId = saved.conversationId;
      const feedbackMap: Record<string, { rating: number; label: string }> = {
        'feedback_excellent': { rating: 5, label: 'ممتاز' },
        'feedback_good': { rating: 3, label: 'جيد' },
        'feedback_poor': { rating: 1, label: 'ضعيف' },
      };
      const fb = feedbackMap[buttonId];
      if (fb && feedbackConvId) {
        try {
          await saveFeedbackRating(feedbackConvId, fb.rating, fb.label);
          const { sendTextMessage: sendThank } = await import('@/lib/whatsapp-api');
          const { saveOutboundMessage: saveThank } = await import('@/lib/whatsapp-firestore');
          const thankMsg = fb.rating >= 3
            ? 'شكراً لتقييمك! 🌟 سعداء بأن الخدمة نالت رضاك. نتطلع لخدمتك مجدداً!'
            : 'شكراً لتقييمك. نعتذر عن أي تقصير وسنعمل على تحسين خدماتنا. 🙏';
          const thankId = await sendThank(waId, thankMsg);
          await saveThank({ to: waId, type: 'text', content: { text: thankMsg }, waMessageId: thankId, sentBy: 'feedback-system' });
        } catch (fbError) {
          console.error('Error saving feedback rating:', fbError);
        }
      }
    }
  }

  // Opt-out can arrive typed OR as a tapped interactive button/list ("إلغاء الاشتراك" quick reply),
  // so resolve the candidate from EITHER shape and record it regardless of message type. (It used to
  // be gated on msg.type==='text', so a customer who TAPPED unsubscribe was never actually
  // unsubscribed and got no confirmation.)
  {
    const optOutCandidate = (msg.type === 'text'
      ? (msg.text?.body || '')
      : (msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || '')).trim();
    // Opt-out lives on the conversation doc, so the thread id (not the raw phone)
    const waId = saved.conversationId;
    // Strict detector shared with the webhook route — only an unambiguous opt-out (bare keyword as
    // the whole message, or an explicit phrase) fires, so "إلغاء"/"وقف" inside a sentence is safe.
    const { isOptOutMessage } = await import('@/lib/whatsapp/opt-out');
    if (optOutCandidate && isOptOutMessage(optOutCandidate) && waId) {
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

        // Also suppress SMART FOLLOW-UPS for this lead — addOptout only covers broadcasts. The
        // opt-out itself is an inbound message that reopens the 24h window, so without this flag
        // the follow-up engine would nudge someone who literally just said "stop". The engine
        // skips conv.optedOut === true.
        try {
          const { getFirestore: getFsOO, Timestamp: TsOO } = await import('firebase-admin/firestore');
          const { getApps: getAppsOO } = await import('firebase-admin/app');
          if (getAppsOO().length > 0) {
            await getFsOO().collection('whatsapp_conversations').doc(waId.replace('+', '')).set(
              { optedOut: true, optedOutAt: TsOO.now(), followUpAwaitingReply: false },
              { merge: true },
            );
          }
        } catch { /* non-fatal */ }

        try {
          const { findRecentBroadcastByPhone, incrementBroadcastStat: incStat } = await import('@/lib/broadcast-service');
          const broadcast = await findRecentBroadcastByPhone(waId);
          if (broadcast) await incStat(broadcast.broadcastId, 'optedOut');
        } catch { /* non-fatal */ }

        const { sendTextMessage: sendOptOut } = await import('@/lib/whatsapp-api');
        const { saveOutboundMessage: saveOptOut } = await import('@/lib/whatsapp-firestore');
        const optOutMsg = 'تم إلغاء اشتراكك بنجاح ✅\nلن تصلك رسائل ترويجية بعد الآن.\nلو حبيت ترجع — بعتلنا رسالة في أي وقت.';
        const optOutId = await sendOptOut(waId, optOutMsg);
        await saveOptOut({ to: waId, type: 'text', content: { text: optOutMsg }, waMessageId: optOutId, sentBy: 'optout-system' });
      } catch (optOutError) {
        console.error('Error processing opt-out:', optOutError);
      }
    }
  }

  // Text-based feedback replies (Plan B fallback) — typed replies only
  if (msg.type === 'text') {
    const textBody = (msg.text?.body || '').trim();
    const waId = saved.address;
    const feedbackConvId = saved.conversationId;
    const textFeedbackMap: Record<string, { rating: number; label: string }> = {
      'ممتاز': { rating: 5, label: 'ممتاز' },
      'جيد': { rating: 3, label: 'جيد' },
      'ضعيف': { rating: 1, label: 'ضعيف' },
    };
    const textFb = textFeedbackMap[textBody];
    if (textFb && feedbackConvId) {
      try {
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
          await saveThank({ to: waId, type: 'text', content: { text: thankMsg }, waMessageId: thankId, sentBy: 'feedback-system' });
        }
      } catch (textFbError) {
        console.error('Error saving text feedback:', textFbError);
      }
    }
  }

  return { thread: saved };
}
