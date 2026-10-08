import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';

export type SalesIntent = 'greeting' | 'inquiry' | 'pricing' | 'service_request' | 'follow_up' | 'complaint' | 'objection' | 'closing' | 'other';

export interface SuccessfulExample {
  id?: string;
  intent: SalesIntent;
  clientMessage: string;       // The trigger phrase that led to this winning reply
  winningReply: string;        // The reply that worked
  conversationId: string;
  clientName?: string;
  salePrice?: number;
  context?: string;            // Brief context (last 2-3 messages before)
  createdAt?: Timestamp;
}

const COLLECTION = 'successful_sales_examples';

/**
 * Extracts a few "winning patterns" from a conversation that just got the `purchased` tag.
 * Looks for moderator replies that came right before client commitment.
 */
export async function extractWinningPatterns(conversationId: string): Promise<number> {
  if (getApps().length === 0) return 0;
  try {
    const db = getFirestore();
    const convDoc = await db.collection('whatsapp_conversations').doc(conversationId).get();
    const conv = convDoc.data();
    if (!conv) return 0;

    // Get last 30 messages — winning pattern is usually here
    const msgsSnap = await db.collection('whatsapp_messages')
      .where('conversationId', '==', conversationId)
      .orderBy('timestamp', 'desc')
      .limit(30)
      .get();

    type MsgRow = { id: string; direction?: string; sentBy?: string; content?: { text?: string } };
    const messages = msgsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MsgRow, 'id'>) })).reverse() as MsgRow[];

    // Find pairs: client message → moderator reply (not AI) → client positive response
    const examples: Omit<SuccessfulExample, 'id'>[] = [];
    for (let i = 0; i < messages.length - 1; i++) {
      const m = messages[i];
      const next = messages[i + 1];

      // Pattern: moderator outbound after client inbound, where moderator is human (not AI)
      if (
        m.direction === 'outbound' &&
        m.sentBy &&
        !m.sentBy.startsWith('ai-') &&
        m.content?.text &&
        i > 0
      ) {
        const prev = messages[i - 1];
        if (prev.direction === 'inbound' && prev.content?.text) {
          const example: Record<string, unknown> = {
            intent: classifyIntent(prev.content.text),
            clientMessage: prev.content.text.slice(0, 500),
            winningReply: m.content.text.slice(0, 800),
            conversationId,
            createdAt: Timestamp.now(),
          };
          if (conv.clientName) example.clientName = conv.clientName;
          if (typeof conv.lastPaymentAmount === 'number') example.salePrice = conv.lastPaymentAmount;
          if (next.content?.text) example.context = next.content.text.slice(0, 200);
          examples.push(example as typeof examples[number]);
        }
      }
    }

    // Save up to 5 best examples (avoid spamming)
    const toSave = examples.slice(-5);
    for (const ex of toSave) {
      await db.collection(COLLECTION).add(ex);
    }
    return toSave.length;
  } catch (err) {
    console.error('[successful-examples] extract failed', err);
    return 0;
  }
}

/**
 * Returns top N most relevant successful examples for the given intent + recent message.
 * Uses simple intent matching — works well without vector search infrastructure.
 */
export async function findRelevantSuccessfulExamples(
  intent: SalesIntent,
  recentMessage: string,
  limit = 3
): Promise<SuccessfulExample[]> {
  if (getApps().length === 0) return [];
  try {
    const db = getFirestore();
    // Fetch examples matching intent first
    let snap = await db.collection(COLLECTION)
      .where('intent', '==', intent)
      .orderBy('createdAt', 'desc')
      .limit(limit * 3)
      .get();

    // If not enough, fetch any recent successful examples
    if (snap.size < limit) {
      snap = await db.collection(COLLECTION)
        .orderBy('createdAt', 'desc')
        .limit(limit * 3)
        .get();
    }

    // Score by keyword overlap × time decay (newer examples ranked higher).
    // Half-life: 60 days → example from 2 months ago = half the weight of today's
    const recentLower = recentMessage.toLowerCase();
    const now = Date.now();
    const HALF_LIFE_DAYS = 60;
    const scored = snap.docs.map((d) => {
      const data = d.data() as SuccessfulExample;
      const overlap = countKeywordOverlap(recentLower, (data.clientMessage || '').toLowerCase());
      const ageDays = data.createdAt ? (now - data.createdAt.toMillis()) / (24 * 60 * 60 * 1000) : 0;
      const decay = Math.pow(0.5, ageDays / HALF_LIFE_DAYS); // exponential decay
      const score = (overlap + 0.1) * decay; // +0.1 so even no-overlap examples have some weight
      return { data, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => ({ id: s.data.id, ...s.data }));
  } catch (err) {
    console.error('[successful-examples] find failed', err);
    return [];
  }
}

function classifyIntent(text: string): SalesIntent {
  const t = text.toLowerCase();
  if (/سعر|تكلفة|كام|بكام|بـ\d|كم/.test(t)) return 'pricing';
  if (/^(السلام|اهلا|أهلا|مرحبا|hi|hello)/i.test(t.trim())) return 'greeting';
  if (/مكلف|غالي|خصم|أرخص|بدل|مش مناسب/i.test(t)) return 'objection';
  if (/تمام عاوز|هبدأ|هدفع|ابعتلي|عاوز اشترك|كيف ادفع|ازاي ادفع/i.test(t)) return 'closing';
  if (/شكوى|مشكلة|غلط|مش شغال|مش مظبوط/i.test(t)) return 'complaint';
  if (/لو سمحت|محتاج|عايز|اطلب|سيرة|cv|لينكدإن|بورتفوليو/i.test(t)) return 'service_request';
  if (/تمام|ماشي|اوكي|ok/i.test(t)) return 'follow_up';
  return 'inquiry';
}

function countKeywordOverlap(a: string, b: string): number {
  const tokens = (s: string) => new Set(s.split(/\s+/).filter((w) => w.length > 2));
  const sa = tokens(a);
  const sb = tokens(b);
  let overlap = 0;
  sa.forEach((w) => { if (sb.has(w)) overlap++; });
  return overlap;
}

/**
 * Format a list of successful examples as a few-shot block to inject into the AI prompt.
 */
export function formatExamplesForPrompt(examples: SuccessfulExample[]): string {
  if (!examples.length) return '';
  return examples.map((ex, i) =>
    `مثال ${i + 1} (نية: ${ex.intent}):\nالعميل: ${ex.clientMessage}\nالرد الناجح: ${ex.winningReply}`
  ).join('\n\n');
}
