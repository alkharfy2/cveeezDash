import { Timestamp, type CollectionReference } from 'firebase-admin/firestore';
import {
  encodeMessageCursor, mergeScopedMessages, needsMessageReset, SCOPED_MESSAGE_LIMIT,
  type MessageCursor, type ScopedMessage,
} from '../scoped-conversation-sync';

export interface ScopedMessageBatch { messages: ScopedMessage[]; cursor: string; reset: boolean }

// Same-process simultaneous panels share the query, but authorization and task binding
// are always checked separately by the route before consulting this cache.
export function createMessageQueryCache(ttlMs = 3_000, maxEntries = 200) {
  const entries = new Map<string, { expires: number; value: Promise<ScopedMessageBatch> }>();
  return async (key: string, load: () => Promise<ScopedMessageBatch>, force = false): Promise<ScopedMessageBatch> => {
    const hit = entries.get(key);
    if (!force && hit && hit.expires > Date.now()) return hit.value;
    const entry = { expires: Date.now() + ttlMs, value: Promise.resolve(null as unknown as ScopedMessageBatch) };
    entry.value = load().catch((error) => {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    });
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
    return entry.value;
  };
}

export async function readScopedMessageBatch(
  collection: CollectionReference,
  conversationId: string,
  cursor: MessageCursor | null,
  now = Date.now(),
): Promise<ScopedMessageBatch> {
  const base = collection.where('conversationId', '==', conversationId);
  let reset = needsMessageReset(cursor, now);
  const initial = () => base.orderBy('timestamp', 'desc').limit(SCOPED_MESSAGE_LIMIT).get();
  let snapshot;
  if (reset) {
    snapshot = await initial();
  } else {
    try {
      // Use commit-time updatedAt, not the original message's timestamp. Delivery
      // receipts and a late media upload must update a bubble already on screen.
      // Inclusive + one-second overlap also covers exact timestamp ties safely.
      snapshot = await base
        .where('updatedAt', '>=', new Timestamp(Math.max(0, cursor!.seconds - 1), cursor!.nanoseconds))
        .orderBy('updatedAt', 'desc')
        .limit(SCOPED_MESSAGE_LIMIT + 1)
        .get();
      if (snapshot.size > SCOPED_MESSAGE_LIMIT) {
        // A busy thread or a long absence: fetch the exact newest window instead
        // of dropping some of a capped change set or paging unbounded history.
        reset = true;
        snapshot = await initial();
      }
    } catch (error) {
      // Preserve the conversation while the new index is being deployed.
      const code = (error as { code?: string | number }).code;
      if (code !== 9 && code !== 'failed-precondition') throw error;
      reset = true;
      snapshot = await initial();
    }
  }

  const messages = snapshot.docs.map((doc) => {
    const m = doc.data();
    const timestamp = m.timestamp as Timestamp | undefined;
    return {
      id: doc.id,
      direction: m.direction || 'inbound',
      type: m.type || 'text',
      text: m.content?.text || m.content?.caption || m.content?.transcription || '',
      mediaUrl: m.content?.storedMediaUrl || m.content?.mediaUrl || '',
      timestamp: timestamp?.toMillis?.() ?? 0,
      timestampSeconds: timestamp?.seconds ?? 0,
      timestampNanoseconds: timestamp?.nanoseconds ?? 0,
      status: m.status || '',
      sentByName: m.sentByName || '',
    } as ScopedMessage;
  });
  // readTime is Firestore's clock and includes a no-results snapshot. Advancing
  // to the server read boundary avoids repeatedly querying a stale last-message
  // timestamp, without losing commits racing this request.
  return {
    messages: mergeScopedMessages([], messages, true),
    reset,
    cursor: encodeMessageCursor({
      seconds: snapshot.readTime.seconds,
      nanoseconds: snapshot.readTime.nanoseconds,
      resetAt: reset ? now : cursor!.resetAt,
    }),
  };
}
