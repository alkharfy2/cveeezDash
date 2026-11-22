import { getDb, Timestamp } from './db';
import { filterGatewayHistoryMessages, isSanadAiBlocked } from '../sanad/gateway/privacy';

/**
 * Shared client heat-classification (hot / warm / cold / urgent) so the inbox heat
 * filter works on channels BEYOND the official cveeez webhook (which was the only
 * place classifyClient ran). Collection-aware — pass the channel's conversation +
 * message collections.
 *
 * Cost-guarded to match the official pipeline: classifies once at 3+ messages, then
 * re-runs only every 10th new message, and never again once the client is 'urgent'.
 * Non-fatal (a failure never breaks the webhook). Kill-switch:
 * CROSS_CHANNEL_CLASSIFY_DISABLED=true.
 *
 * Reuses the same `where(conversationId ==) + orderBy(timestamp)` query the channel's
 * AI-suggestion / history builders already run, so no new Firestore index is needed.
 */
export async function classifyConversationIfDue(
  conversationId: string,
  convCollection: string,
  msgCollection: string,
  clientNameHint?: string,
): Promise<void> {
  if (process.env.CROSS_CHANNEL_CLASSIFY_DISABLED === 'true') return;
  try {
    const db = getDb();
    const convRef = db.collection(convCollection).doc(conversationId);
    const snap = await convRef.get();
    const conv = snap.data();
    if (!conv || isSanadAiBlocked(conv)) return;

    const msgCount = (conv.messageCount as number) || 0;
    const existing = conv.clientClassification as string | undefined;
    const classifiedAt = (conv.classifiedAt as { toMillis?: () => number } | undefined)?.toMillis?.() || 0;
    const lastMsgAt = (conv.lastMessageAt as { toMillis?: () => number } | undefined)?.toMillis?.() || Date.now();
    const changedSince = classifiedAt ? lastMsgAt - classifiedAt > 0 : true;
    const alreadyUrgent = existing === 'urgent';
    // Once at 3+ messages, then only every 10th new message, and never once 'urgent'.
    const due = msgCount >= 3 && !alreadyUrgent && (!existing || (msgCount % 10 === 0 && changedSince));
    if (!due) return;

    const msgsSnap = await db
      .collection(msgCollection)
      .where('conversationId', '==', conversationId)
      .orderBy('timestamp', 'desc')
      .limit(10)
      .get();
    const history = filterGatewayHistoryMessages(msgsSnap.docs.map(m => m.data()))
      .reverse()
      .map((m) => {
        const d = m as { direction?: string; content?: { text?: string; caption?: string } };
        const dir = d.direction === 'inbound' ? 'العميل' : 'الشركة';
        const text = d.content?.text || d.content?.caption || '[مرفق]';
        return `${dir}: ${text}`;
      })
      .join('\n');
    if (!history.trim()) return;

    const { classifyClient } = await import('@/ai/flows/classify-client');
    const result = await classifyClient({
      conversationHistory: history,
      clientName: clientNameHint || (conv.clientName as string | undefined) || undefined,
      messageCount: msgCount,
    });

    await convRef.set(
      {
        clientClassification: result.classification,
        classificationConfidence: result.confidence,
        classificationReason: result.reason,
        classifiedAt: Timestamp.now(),
      },
      { merge: true },
    );

    // Mirror the top 'urgent' heat into the «عاجل» category tag (red row + tag filter),
    // matching the official webhook. Additive + collection-aware.
    if (result.classification === 'urgent') {
      const { addConversationTags } = await import('./conversations');
      await addConversationTags(conversationId, ['urgent'], convCollection);
    }
  } catch (e) {
    console.error('[classify-conversation] non-fatal', e);
  }
}
