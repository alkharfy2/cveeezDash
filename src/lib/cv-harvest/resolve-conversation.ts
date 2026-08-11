/**
 * Find a conversation when all you have is its id.
 *
 * `Task.conversationId` records WHICH conversation, never which INBOX — and the
 * four inboxes live in four separate collection pairs. Most of the codebase
 * copes with a one-line guess (`id.includes('__') ? gateway : official`) which
 * is right for the two channels those routes were written for and silently
 * wrong for the other two: PromptMaster (sales) has `enableTasks: true`, so a
 * sales-linked task is a real thing, and the guess sends it to
 * `whatsapp_conversations` where it does not exist. The moderator is then told,
 * in Arabic, that their client's conversation does not exist — while it is
 * sitting in the sales inbox.
 *
 * So: use the id's shape where it is decisive, and otherwise ASK. A miss costs
 * one extra document read, which is nothing next to sending a moderator to look
 * for a thread the system just denied.
 */

import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';

export interface ResolvedConversation {
  channel: WhatsAppChannel;
  conversationsCollection: string;
  messagesCollection: string;
  data: Record<string, unknown>;
}

/**
 * Probe order for a plain (non-gateway) id.
 *
 * Official first because it is the CV line and the overwhelming majority of
 * tasks; sales second; messenger last — its ids are PSIDs, which cannot collide
 * with a phone number, so it can never steal a lookup from the other two.
 */
const PROBE_ORDER: WhatsAppChannel[] = ['cveeez', 'promptmaster', 'messenger'];

export async function resolveConversation(
  db: FirebaseFirestore.Firestore,
  conversationId: string,
): Promise<ResolvedConversation | null> {
  // A compound `session__phone` id belongs to the WAHA gateway and to nothing
  // else — decisive, so no probing.
  if (conversationId.includes('__')) {
    const cfg = CHANNELS.gateway;
    const snap = await db.collection(cfg.conversationsCollection).doc(conversationId).get();
    if (!snap.exists) return null;
    return {
      channel: 'gateway',
      conversationsCollection: cfg.conversationsCollection,
      messagesCollection: cfg.messagesCollection,
      data: snap.data() as Record<string, unknown>,
    };
  }

  for (const channel of PROBE_ORDER) {
    const cfg = CHANNELS[channel];
    const snap = await db.collection(cfg.conversationsCollection).doc(conversationId).get();
    if (!snap.exists) continue;
    return {
      channel,
      conversationsCollection: cfg.conversationsCollection,
      messagesCollection: cfg.messagesCollection,
      data: snap.data() as Record<string, unknown>,
    };
  }
  return null;
}

/**
 * The phone this conversation belongs to, per channel.
 *
 * The identity guard compares this against the task's phone, so getting it
 * wrong in either direction is bad: too strict blocks a legitimate harvest, too
 * loose pours ANOTHER client's CV into this task.
 *
 * - gateway: the id is `session__phone`; `clientPhone` may be absent, so fall
 *   back to the id's own phone half.
 * - messenger: `clientPhone` holds a PSID, NOT a phone. Comparing a PSID with a
 *   phone number can only ever fail, so a messenger thread returns null and the
 *   caller treats identity as unverifiable rather than as mismatched.
 */
export function conversationPhone(r: ResolvedConversation, conversationId: string): string | null {
  if (r.channel === 'messenger') return null;
  const stored = String(r.data.clientPhone || '').trim();
  if (stored) return stored;
  if (r.channel === 'gateway') {
    const phonePart = conversationId.split('__')[1] || '';
    return phonePart || null;
  }
  // Official/sales conversation ids ARE the client's digits.
  return conversationId || null;
}
