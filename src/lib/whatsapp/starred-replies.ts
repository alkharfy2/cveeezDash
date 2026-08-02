import { getDb, Timestamp } from './db';

// ====== Starred Replies (Few-Shot Learning) ======

export interface StarredReply {
  id: string;
  conversationId: string;
  messageId: string;
  clientMessage: string;
  moderatorReply: string;
  intent?: string;
  starredAt: { seconds: number };
}

export async function starReply(data: {
  conversationId: string;
  messageId: string;
  clientMessage: string;
  moderatorReply: string;
  channel?: string;
}): Promise<string> {
  const db = getDb();
  const now = Timestamp.now();
  // `channel` is destructured straight out of the POST body (starred-replies/route.ts:39) and
  // forwarded unconditionally, so a request that omits it would spread `channel: undefined` into
  // the document — which Firestore rejects outright, failing the whole star with an opaque 500.
  const { channel, ...rest } = data;
  const docRef = await db.collection('ai_starred_replies').add({
    ...rest,
    ...(channel ? { channel } : {}),
    starredAt: now,
  });
  return docRef.id;
}

export async function unstarReply(id: string): Promise<void> {
  const db = getDb();
  await db.collection('ai_starred_replies').doc(id).delete();
}

export async function unstarReplyByMessageId(messageId: string, channel?: string): Promise<void> {
  const db = getDb();
  let q = db.collection('ai_starred_replies').where('messageId', '==', messageId);
  if (channel) {
    q = q.where('channel', '==', channel);
  }
  const snap = await q.limit(1).get();
  if (!snap.empty) {
    await snap.docs[0].ref.delete();
  }
}

export async function getStarredReplies(channel?: string): Promise<StarredReply[]> {
  const db = getDb();
  let q = db.collection('ai_starred_replies').orderBy('starredAt', 'desc').limit(20);
  if (channel) {
    q = db.collection('ai_starred_replies').where('channel', '==', channel).orderBy('starredAt', 'desc').limit(20);
  }
  const snap = await q.get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() })) as StarredReply[];
}

export async function isMessageStarred(messageId: string): Promise<boolean> {
  const db = getDb();
  const snap = await db.collection('ai_starred_replies')
    .where('messageId', '==', messageId)
    .limit(1)
    .get();
  return !snap.empty;
}

// ====== AI Suggestions ======

export async function saveAiSuggestion(
  conversationId: string,
  messageId: string,
  suggestion: {
    suggestedReply: string;
    intent: string;
    confidence: number;
    shouldAutoSend: boolean;
    suggestedAction: string;
    aiProvider?: string;
  }
): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();
  await db.collection('whatsapp_ai_suggestions').doc(messageId).set({
    conversationId,
    messageId,
    ...suggestion,
    status: suggestion.shouldAutoSend ? 'auto_sent' : 'pending',
    createdAt: now,
  });

  // Only `latestAiIntent` is mirrored onto the conversation. `latestAiSuggestion`,
  // `latestAiConfidence`, `latestAiAction` and `aiSuggestionAt` were written here (and
  // in the gateway and messenger equivalents) and read NOWHERE in the codebase — the
  // chat panel fetches the live suggestion from `whatsapp_ai_suggestions` through an
  // API. They were pure weight on the hottest document in the system: the full
  // suggested reply text, rewritten on every inbound message, on a document that sits
  // at the top of every open dashboard's listener window.
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    latestAiIntent: suggestion.intent,
  });
}

export async function getAiSuggestion(conversationId: string): Promise<Record<string, unknown> | null> {
  const db = getDb();
  const snap = await db.collection('whatsapp_ai_suggestions')
    .where('conversationId', '==', conversationId)
    .where('status', '==', 'pending')
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();

  if (snap.empty) return null;
  const suggestion = snap.docs[0].data();

  // Don't show stale pending suggestions after the client has already sent a newer message.
  // This was causing the UI to keep displaying the same old AI reply.
  try {
    const conv = await db.collection('whatsapp_conversations').doc(conversationId).get();
    const convData = conv.data();
    const lastMessageAt = convData?.lastMessageAt as { toMillis?: () => number } | undefined;
    const suggestionAt = suggestion.createdAt as { toMillis?: () => number } | undefined;
    if (
      convData?.lastMessageDirection === 'inbound' &&
      lastMessageAt?.toMillis &&
      suggestionAt?.toMillis &&
      suggestionAt.toMillis() < lastMessageAt.toMillis()
    ) {
      return null;
    }
  } catch {
    // If freshness check fails, returning the suggestion is safer than breaking the UI.
  }

  return { id: snap.docs[0].id, ...suggestion };
}

// ====== Quick Replies ======

// 'global' (official channels, the original shared doc) or a gateway brand id → that brand's own doc.
// A missing/'global' scope keeps the legacy path, so official replies are untouched.
function quickRepliesDocPath(scope?: string): string {
  const s = (scope || 'global').replace(/[^a-z0-9-]/gi, '').slice(0, 40);
  return s && s !== 'global' ? `whatsapp_settings/quick_replies__${s}` : 'whatsapp_settings/quick_replies';
}

export async function getQuickReplies(scope?: string) {
  const db = getDb();
  const doc = await db.doc(quickRepliesDocPath(scope)).get();
  const data = doc.data();
  return data?.replies || [];
}

export async function saveQuickReplies(
  replies: Array<{ id: string; title: string; text: string; category: string; shortcut: string }>,
  scope?: string,
) {
  const db = getDb();
  await db.doc(quickRepliesDocPath(scope)).set({ replies }, { merge: true });
}
