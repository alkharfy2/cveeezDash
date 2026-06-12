// Messenger AI suggestion (Co-Pilot, suggestion-only). Mirrors the WhatsApp AI
// suggestion pipeline (src/lib/whatsapp/starred-replies.ts) but on the
// `messenger_ai_suggestions` collection. The AI drafts a reply; a human
// moderator reviews + sends it from the dashboard. Never auto-sends.

import { getDb, Timestamp } from '../whatsapp/db';

const SUGGESTIONS_COLLECTION = 'messenger_ai_suggestions';
const CONV_COLLECTION = 'messenger_conversations';
const MSG_COLLECTION = 'messenger_messages';

export async function saveMessengerAiSuggestion(
  conversationId: string,
  messageId: string,
  suggestion: {
    suggestedReply: string;
    intent: string;
    confidence: number;
    suggestedAction: string;
    aiProvider?: string;
  }
): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();
  // Suggestion-only: status is always 'pending' (a human always reviews).
  await db.collection(SUGGESTIONS_COLLECTION).doc(messageId).set({
    conversationId,
    messageId,
    ...suggestion,
    shouldAutoSend: false,
    status: 'pending',
    createdAt: now,
  });

  await db.collection(CONV_COLLECTION).doc(conversationId).set(
    {
      latestAiSuggestion: suggestion.suggestedReply,
      latestAiIntent: suggestion.intent,
      latestAiConfidence: suggestion.confidence,
      latestAiAction: suggestion.suggestedAction,
      aiSuggestionAt: now,
    },
    { merge: true }
  );
}

export async function getMessengerAiSuggestion(
  conversationId: string
): Promise<Record<string, unknown> | null> {
  const db = getDb();
  const snap = await db
    .collection(SUGGESTIONS_COLLECTION)
    .where('conversationId', '==', conversationId)
    .where('status', '==', 'pending')
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();

  if (snap.empty) return null;
  const suggestion = snap.docs[0].data();

  // Drop stale suggestions once the client has sent a newer message.
  try {
    const conv = await db.collection(CONV_COLLECTION).doc(conversationId).get();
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
    /* returning the suggestion is safer than breaking the UI */
  }

  return { id: snap.docs[0].id, ...suggestion };
}

// Read the last `limit` messages (chronological) + the latest inbound text.
export async function buildMessengerHistory(
  conversationId: string,
  limit = 20
): Promise<{ history: string; lastInboundText: string | null }> {
  const db = getDb();
  const snap = await db
    .collection(MSG_COLLECTION)
    .where('conversationId', '==', conversationId)
    .orderBy('timestamp', 'desc')
    .limit(limit)
    .get();

  const docs = snap.docs.map((d) => d.data()).reverse(); // chronological
  const fmt = (m: Record<string, unknown>) => {
    const content = (m.content || {}) as { text?: string; caption?: string };
    return content.text || content.caption || '[مرفق]';
  };
  const history = docs
    .map((m) => `${m.direction === 'inbound' ? 'العميل' : 'CVeeez'}: ${fmt(m)}`)
    .join('\n');

  const lastInbound = [...docs].reverse().find((m) => m.direction === 'inbound');
  const lastInboundText = lastInbound ? fmt(lastInbound) : null;
  return { history, lastInboundText: lastInboundText === '[مرفق]' ? null : lastInboundText };
}

// Generate a suggested reply for a conversation and return it (no persistence).
// Shared by the on-demand route and the auto-on-inbound path.
export async function generateMessengerSuggestion(
  conversationId: string,
  clientName?: string
): Promise<{ reply: string; intent: string; confidence: number; suggestedAction: string; aiProvider?: string } | null> {
  if (process.env.MESSENGER_AI_SUGGESTIONS_DISABLED === 'true') return null;

  const { history, lastInboundText } = await buildMessengerHistory(conversationId, 20);
  if (!lastInboundText) return null;

  let customInstructions: string | undefined;
  try {
    const { getWhatsAppSettings } = await import('@/lib/whatsapp-firestore');
    customInstructions = (await getWhatsAppSettings()).customInstructions || undefined;
  } catch {
    /* non-fatal — shared brand voice is best-effort */
  }

  const { generateAutoReply } = await import('@/ai/flows/whatsapp-ai');
  const result = await generateAutoReply({
    clientMessage: lastInboundText,
    conversationHistory: history,
    clientName: clientName || undefined,
    customInstructions,
  });

  return {
    reply: result.reply,
    intent: result.intent,
    confidence: result.confidence,
    suggestedAction: result.suggestedAction || 'none',
    aiProvider: result.aiProvider,
  };
}

// Auto path: generate on inbound + persist as a pending suggestion. Called from
// the webhook via after() so it never blocks the 200 response.
export async function generateAndSaveMessengerSuggestion(
  conversationId: string,
  messageId: string,
  clientName?: string
): Promise<void> {
  try {
    const result = await generateMessengerSuggestion(conversationId, clientName);
    if (!result) return;
    await saveMessengerAiSuggestion(conversationId, messageId, {
      suggestedReply: result.reply,
      intent: result.intent,
      confidence: result.confidence,
      suggestedAction: result.suggestedAction,
      aiProvider: result.aiProvider,
    });
  } catch (err) {
    console.error('Messenger AI suggestion generation failed (non-fatal):', err);
  }
}
