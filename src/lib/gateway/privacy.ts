import type { Firestore } from 'firebase-admin/firestore';
export const SANAD_PRIVATE_PREVIEW = '[محتوى سند خاص]';
export function protectedConversation(data: { sanad?: unknown } | null | undefined): boolean {
  const s = data?.sanad as { protected?: boolean; owner?: string } | undefined;
  return s?.protected === true || s?.owner === 'sanad';
}
/** Fail closed at every public upload/transcription boundary, including untagged legacy rows. */
export async function gatewayMessageIsPrivate(db: Firestore, message: Record<string, unknown> | undefined): Promise<boolean> {
  if (!message || message.privacy === 'sanad') return true;
  const id = message.conversationId;
  if (typeof id !== 'string' || !id || id.includes('/')) return true;
  const parent = await db.collection('gateway_conversations').doc(id).get();
  return !parent.exists || protectedConversation(parent.data());
}
