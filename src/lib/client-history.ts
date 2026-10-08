import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';

interface ClientHistorySummary {
  conversationsCount: number;
  lastInteractionDaysAgo: number | null;
  hasPurchasedBefore: boolean;
  servicesBought: string[];
  lastConversationSummary: string | null;
  isReturningClient: boolean;
}

/**
 * Returns a brief summary of the client's past conversations across all time.
 * Used to make AI recognize and engage returning clients personally.
 *
 * Limited to last 5 conversations, summarized for prompt injection.
 */
export async function getClientHistory(
  clientPhone: string,
  currentConversationId: string
): Promise<ClientHistorySummary | null> {
  if (!clientPhone || getApps().length === 0) return null;
  try {
    const db = getFirestore();

    // Find past conversations (excluding current one) — match by clientPhone
    const snap = await db.collection('whatsapp_conversations')
      .where('clientPhone', '==', clientPhone)
      .orderBy('lastMessageAt', 'desc')
      .limit(6) // up to 6 to allow excluding current
      .get();

    const past = snap.docs.filter((d) => d.id !== currentConversationId);
    if (past.length === 0) return null;

    let hasPurchasedBefore = false;
    const servicesBought: string[] = [];
    let lastInteractionMs = 0;
    let lastConversationSummary: string | null = null;

    for (const doc of past) {
      const data = doc.data();
      const tags = (data.tags || []) as string[];
      if (tags.includes('purchased') || tags.includes('completed')) {
        hasPurchasedBefore = true;
      }
      // Try to extract service from existing conversation analysis (if stored)
      const requestedService = data.requestedService || data.summary?.service;
      if (typeof requestedService === 'string' && requestedService) {
        if (!servicesBought.includes(requestedService)) servicesBought.push(requestedService);
      }
      const ts = data.lastMessageAt as Timestamp | undefined;
      if (ts && ts.toMillis() > lastInteractionMs) {
        lastInteractionMs = ts.toMillis();
        // Use lastMessage preview as a simple "summary" of last conversation
        if (typeof data.lastMessage === 'string' && data.lastMessage) {
          lastConversationSummary = data.lastMessage.slice(0, 150);
        }
      }
    }

    const lastInteractionDaysAgo = lastInteractionMs > 0
      ? Math.floor((Date.now() - lastInteractionMs) / (24 * 60 * 60 * 1000))
      : null;

    return {
      conversationsCount: past.length,
      lastInteractionDaysAgo,
      hasPurchasedBefore,
      servicesBought,
      lastConversationSummary,
      isReturningClient: true,
    };
  } catch (err) {
    console.warn('[client-history] failed', err);
    return null;
  }
}

/**
 * Format the history as a prompt-injection block.
 */
export function formatHistoryForPrompt(history: ClientHistorySummary, clientName?: string): string {
  const name = clientName || 'العميل';
  const parts: string[] = [];

  if (history.lastInteractionDaysAgo !== null) {
    if (history.lastInteractionDaysAgo === 0) {
      parts.push(`${name} كان معانا في محادثة مختلفة اليوم.`);
    } else if (history.lastInteractionDaysAgo < 7) {
      parts.push(`${name} كان معانا في محادثة من ${history.lastInteractionDaysAgo} أيام.`);
    } else if (history.lastInteractionDaysAgo < 30) {
      parts.push(`${name} عميل قديم — آخر تفاعل من ${history.lastInteractionDaysAgo} يوم.`);
    } else {
      const months = Math.floor(history.lastInteractionDaysAgo / 30);
      parts.push(`${name} عميل قديم — آخر تفاعل من ${months} شهر.`);
    }
  }

  if (history.hasPurchasedBefore) {
    parts.push(`✅ اشترى من قبل (عميل عائد).`);
  }

  if (history.servicesBought.length > 0) {
    parts.push(`خدمات سابقة: ${history.servicesBought.join('، ')}`);
  }

  if (history.lastConversationSummary) {
    parts.push(`آخر رسالة في محادثة سابقة: "${history.lastConversationSummary}"`);
  }

  if (parts.length === 0) return '';
  return `═══ تاريخ العميل (مهم — اعترف به في الرد) ═══\n${parts.join('\n')}\n═══════════════════════════════════════════════════════════`;
}
