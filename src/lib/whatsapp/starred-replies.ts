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
  const docRef = await db.collection('ai_starred_replies').add({
    ...data,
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

  await db.collection('whatsapp_conversations').doc(conversationId).update({
    latestAiSuggestion: suggestion.suggestedReply,
    latestAiIntent: suggestion.intent,
    latestAiConfidence: suggestion.confidence,
    latestAiAction: suggestion.suggestedAction,
    aiSuggestionAt: now,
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

export async function getQuickReplies() {
  const db = getDb();
  const doc = await db.doc('whatsapp_settings/quick_replies').get();
  const data = doc.data();
  return data?.replies || [];
}

export async function saveQuickReplies(
  replies: Array<{ id: string; title: string; text: string; category: string; shortcut: string }>
) {
  const db = getDb();
  await db.doc('whatsapp_settings/quick_replies').set({ replies }, { merge: true });
}
