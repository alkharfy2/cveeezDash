import { FieldPath, FieldValue, type Firestore } from 'firebase-admin/firestore';
import { suppressionMillis } from './suppression-policy';
import { SANAD_PRIVATE_PREVIEW } from './privacy';

/** #67: never guess an owner-transition clock for legacy human handoffs. */
export function protectionStart(gateway: Record<string, unknown>, funnel?: Record<string, unknown>, firstTaggedAtMs?: number): number | null {
  const s = gateway.sanad as { protectionStartedAtMs?: number; sinceMs?: number; seq?: number; owner?: string } | undefined;
  if (typeof s?.protectionStartedAtMs === 'number' && Number.isFinite(s.protectionStartedAtMs)) return s.protectionStartedAtMs;
  const state = funnel?.state as { startedAtMs?: number } | undefined;
  const candidates = [state?.startedAtMs, funnel?.createdAtMs, firstTaggedAtMs,
    s?.seq === 1 && s.owner === 'sanad' ? s.sinceMs : undefined]
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  return candidates.length ? Math.min(...candidates) : null;
}
export function privacyBackfillPatch(message: Record<string, unknown>, startMs: number | null): Record<string, unknown> | null {
  const at = suppressionMillis(message.timestamp);
  if (startMs === null || at === null || at < startMs) return null;
  const patch: Record<string, unknown> = {};
  if (message.privacy !== 'sanad') patch.privacy = 'sanad';
  if (message.mediaPending !== undefined) patch.mediaPending = FieldValue.delete();
  return Object.keys(patch).length ? patch : null;
}
/** Dry-run by default, <=400 writes per batch, bounded pages, no message/identity output. */
export async function backfillSanadPrivacy(db: Firestore, apply = false) {
  const counts = { conversations: 0, messages: 0, tags: 0, pendingRemoved: 0, unknownStart: 0, beforeProtection: 0, writes: 0 };
  let cursor: string | undefined;
  for (;;) {
    let q = db.collection('gateway_conversations').where('sanad.protected', '==', true).orderBy(FieldPath.documentId()).limit(100);
    if (cursor) q = q.startAfter(cursor);
    const page = await q.get();
    if (page.empty) break;
    for (const conversation of page.docs) {
      counts.conversations++;
      const gateway = conversation.data();
      const funnels = await db.collection('sanad_conversations').where('gateway.conversationId', '==', conversation.id).limit(1).get();
      // Legacy starts can precede the first funnel commit. Inspect tagged evidence in bounded pages too.
      let firstTagged: number | undefined;
      if (gateway.sanad?.protectionStartedAtMs === undefined) {
        let taggedCursor: string | undefined;
        for (;;) {
          let taggedQuery = db.collection('gateway_messages').where('conversationId', '==', conversation.id)
            .where('privacy', '==', 'sanad').orderBy(FieldPath.documentId()).limit(400);
          if (taggedCursor) taggedQuery = taggedQuery.startAfter(taggedCursor);
          const tagged = await taggedQuery.get();
          if (tagged.empty) break;
          for (const row of tagged.docs) {
            const at = suppressionMillis(row.data().timestamp);
            if (at !== null) firstTagged = Math.min(firstTagged ?? at, at);
          }
          taggedCursor = tagged.docs.at(-1)!.id;
        }
      }
      const start = protectionStart(gateway, funnels.docs[0]?.data(), firstTagged);
      if (start === null) {
        counts.unknownStart++;
        if (apply && gateway.lastMessage !== SANAD_PRIVATE_PREVIEW) {
          await conversation.ref.update({ lastMessage: SANAD_PRIVATE_PREVIEW }); counts.writes++;
        }
        continue;
      }
      let messageCursor: string | undefined;
      for (;;) {
        let messages = db.collection('gateway_messages').where('conversationId', '==', conversation.id).orderBy(FieldPath.documentId()).limit(400);
        if (messageCursor) messages = messages.startAfter(messageCursor);
        const rows = await messages.get();
        if (rows.empty) break;
        const batch = db.batch(); let writes = 0;
        for (const row of rows.docs) {
          counts.messages++;
          const data = row.data(), patch = privacyBackfillPatch(data, start);
          if (!patch) { if ((suppressionMillis(data.timestamp) ?? Infinity) < start) counts.beforeProtection++; continue; }
          if (patch.privacy) counts.tags++;
          if (patch.mediaPending) counts.pendingRemoved++;
          if (apply) { batch.update(row.ref, patch); writes++; }
        }
        if (writes) { await batch.commit(); counts.writes += writes; }
        messageCursor = rows.docs.at(-1)!.id;
      }
      if (apply && gateway.lastMessage !== SANAD_PRIVATE_PREVIEW) {
        await conversation.ref.update({ lastMessage: SANAD_PRIVATE_PREVIEW }); counts.writes++;
      }
    }
    cursor = page.docs.at(-1)!.id;
  }
  return counts;
}
