import { getFirestore, Timestamp } from 'firebase-admin/firestore';

/**
 * Debounce + burst detection for AI replies.
 *
 * Pattern:
 * 1. When a new inbound message comes, mark conversation with a unique stamp + waitUntil time
 * 2. The webhook schedules a delayed reply via after()
 * 3. After waiting, the worker checks if the stamp still matches → if not, another message took over, abort
 * 4. If stamp matches → reply now (with full latest context)
 *
 * This makes AI feel less robotic (waits for user to finish typing) and reduces token waste.
 */

export const DEBOUNCE_WAIT_MS = 18 * 1000; // 18 seconds — feels natural without being too slow

export async function markPendingReply(conversationId: string): Promise<string> {
  const db = getFirestore();
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    pendingAiReplyStamp: stamp,
    pendingAiReplyAt: Timestamp.now(),
  });
  return stamp;
}

export async function isStillLatestPending(conversationId: string, stamp: string): Promise<boolean> {
  const db = getFirestore();
  const snap = await db.collection('whatsapp_conversations').doc(conversationId).get();
  return snap.data()?.pendingAiReplyStamp === stamp;
}

export async function clearPendingReply(conversationId: string): Promise<void> {
  const db = getFirestore();
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    pendingAiReplyStamp: null,
    pendingAiReplyAt: null,
  });
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
