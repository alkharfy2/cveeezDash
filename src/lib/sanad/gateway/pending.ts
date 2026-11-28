import { FieldPath, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

/** Bounded pages let ineligible sessions on the first page yield to older eligible work. */
export async function pendingGatewayConversations(db: Firestore, sessions: Set<string>, nowMs: number) {
  const candidates = new Map<string, { held: boolean; createdAtMs: number; id: string }>();
  let pending = 0, recent = 0;
  const allowed = [...sessions];
  for (let offset = 0; offset < allowed.length; offset += 30) {
    let cursor: QueryDocumentSnapshot | undefined;
    const query = db.collection('sanad_gateway_work').where('status', '==', 'pending')
      .where('session', 'in', allowed.slice(offset, offset + 30))
      .orderBy('createdAtMs').orderBy(FieldPath.documentId());
    for (let page = 0; page < 10; page++) {
      const rows = await (cursor ? query.startAfter(cursor) : query).limit(100).get();
      pending += rows.size;
      for (const doc of rows.docs) {
        const item = doc.data();
        const isRecent = nowMs - item.createdAtMs < 30_000;
        if (isRecent) recent++;
        const held = isRecent || (item.nextAttemptAt ?? 0) > nowMs;
        const previous = candidates.get(item.gatewayConversationId);
        candidates.set(item.gatewayConversationId, { held: (previous?.held ?? false) || held,
          createdAtMs: previous?.createdAtMs ?? item.createdAtMs, id: previous?.id ?? doc.id });
      }
      if (rows.size < 100) break;
      cursor = rows.docs.at(-1);
    }
  }
  // Merge the allowlist chunks by age too, so a later chunk cannot starve behind a busy number.
  const groups = new Map<string, boolean>([...candidates].sort(([, a], [, b]) => a.createdAtMs - b.createdAtMs
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(([id, item]) => [id, item.held]));
  return { groups, pending, recent };
}
