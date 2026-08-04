/**
 * HOLDING REPLY + MORNING QUEUE — what the AI says when it gets stuck at 3am.
 *
 * The safety guards (hallucination, repeat-loop, low confidence) all do the right thing by
 * REFUSING to send a bad reply — but their fallback is "save a suggestion and ping an admin",
 * which assumes somebody is awake to read it. With the AI running 16:00→08:00 alone, that
 * assumption is gone: the customer just gets silence, which is how the worst cases in the
 * transcripts looked (34.5h with no answer; six conversations ending on an unanswered customer
 * message, one of them literally "خلاص").
 *
 * Owner decision (2026-08-04): say something honest, flag the conversation, and put it at the
 * FRONT of the morning queue.
 *
 * This never sends the AI's blocked draft — that content is exactly what was judged unsafe.
 * It sends a short fixed line that promises nothing except a human follow-up.
 */

import { getDb, Timestamp } from './whatsapp/db';

/** Why the AI stood down. Stored for the morning triage view. */
export type AiStuckReason =
  | 'hallucination_guard'
  | 'repeat_loop'
  | 'low_confidence'
  | 'no_human_available';

const HOLDING_TEXT =
  'خليني أراجع النقطة دي كويس عشان أديك معلومة مظبوطة — هرجعلك حالاً 🙏';

/**
 * One holding message per conversation per this window. Without it, a customer who keeps typing
 * into a stuck conversation would receive the same apology on every message — which is precisely
 * the repeat-spam problem the guards exist to prevent.
 */
const HOLDING_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export interface HoldingReplyResult {
  sent: boolean;
  reason: string;
}

/**
 * Send the holding line (if not recently sent), mark the conversation for human pickup, and
 * queue it for the morning. Entirely best-effort: this runs on a path that has ALREADY decided
 * not to reply, so any failure here must leave that decision untouched rather than throw.
 */
export async function sendHoldingReplyAndQueue(params: {
  conversationId: string;
  waId: string;
  reason: AiStuckReason;
}): Promise<HoldingReplyResult> {
  const { conversationId, waId, reason } = params;
  try {
    const db = getDb();
    const convRef = db.collection('whatsapp_conversations').doc(conversationId);
    const snap = await convRef.get();
    const data = snap.data() || {};

    // Never talk over a live human.
    if (data.escalated === true && data.assignedModerator && data.assignedModerator !== 'AI') {
      return { sent: false, reason: 'human_already_assigned' };
    }
    if (data.optedOut === true) return { sent: false, reason: 'opted_out' };

    // CLAIM the cooldown slot atomically BEFORE sending. Read-then-send-then-write let two
    // concurrent runs (webhook retry, or two guards tripping on the same turn) both observe an
    // empty cooldown and both apologise to the customer.
    const claimed = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(convRef);
      const lastHoldingMs =
        (fresh.data()?.aiHoldingReplyAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
      if (lastHoldingMs && Date.now() - lastHoldingMs < HOLDING_COOLDOWN_MS) return false;
      tx.set(convRef, { aiHoldingReplyAt: Timestamp.now() }, { merge: true });
      return true;
    });

    if (claimed) {
      const { sendTextMessage } = await import('./whatsapp-api');
      const { saveOutboundMessage } = await import('./whatsapp-firestore');
      const waMessageId = await sendTextMessage(waId, HOLDING_TEXT);
      await saveOutboundMessage({
        to: waId,
        type: 'text',
        content: { text: HOLDING_TEXT },
        waMessageId,
        sentBy: 'ai-holding',
      });
    }

    // Flag for pickup either way — the cooldown only suppresses the MESSAGE, never the queueing.
    await convRef.set({
      needsCoverage: true,
      coverageSince: data.coverageSince ?? Timestamp.now(),
      needsMorningReview: true,
      aiStuckReason: reason,
      aiStuckAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    }, { merge: true });

    // Night-shift observability: one counter doc the dashboard can read to answer
    // "what did the AI do while I was asleep?" without scanning conversations.
    try {
      const { FieldValue } = await import('firebase-admin/firestore');
      const day = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date());
      await db.collection('ai_night_activity').doc(day).set({
        [`stuck.${reason}`]: FieldValue.increment(1),
        stuckTotal: FieldValue.increment(1),
        updatedAt: Timestamp.now(),
      }, { merge: true });
    } catch { /* non-fatal */ }

    console.log(
      `[ai-holding] ${conversationId} held (${reason})` +
      (claimed ? ' — holding reply sent' : ' — message suppressed by cooldown, still queued'),
    );
    return { sent: claimed, reason: claimed ? 'sent' : 'cooldown_queued_only' };
  } catch (err) {
    console.error('[ai-holding] failed (non-fatal):', err);
    return { sent: false, reason: 'error' };
  }
}
