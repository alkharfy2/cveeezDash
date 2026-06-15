import { getDb } from './db';
import { getClientForConversation } from './analytics';
import { sendPurchaseEvent, type ConversionResult } from '../facebook-conversions';

export interface ConversationPurchaseOverrides {
  value?: number;       // explicit sale amount (register-sale passes finalAmount)
  eventId?: string;     // explicit dedup id (sale_<docId>)
  eventTime?: number;   // unix seconds of the actual purchase
  contentName?: string; // package name
  contentIds?: string[];// package id(s)
}

interface SaleRow {
  id: string;
  finalAmount?: number;
  packageId?: string;
  packageName?: string;
  createdAt?: { seconds?: number };
}

/**
 * Build + send ONE enriched, ad-attributed Purchase CAPI event for a WhatsApp
 * conversation. Called from BOTH the "completed" tag flow and the manual
 * register-sale route so they share the same event_id + routing (CTWA dataset
 * vs pixel) → Meta deduplicates them into a single, richly-matched purchase
 * instead of double-counting two weak events.
 *
 * Resolution order for value/eventId/eventTime/content: explicit overrides win
 * (register-sale already knows them), otherwise we read the latest real `sales`
 * row for the conversation (the "completed" tag case). The same sale doc id on
 * both paths is what guarantees a matching event_id.
 */
export async function sendConversationPurchase(
  conversationId: string,
  overrides: ConversationPurchaseOverrides = {}
): Promise<ConversionResult> {
  const data = await getClientForConversation(conversationId);
  const conversation = data?.conversation as Record<string, unknown> | undefined;
  const client = data?.client as Record<string, unknown> | null;

  const clientPhone = (conversation?.clientPhone as string) || '';
  if (!clientPhone) {
    return { success: false, messages: ['No clientPhone on conversation'] };
  }
  const ctwaClid = (conversation?.ctwaClid as string) || undefined;

  // Split stored full name → first/last for better Event Match Quality.
  const fullName = (client?.name as string) || '';
  const nameParts = fullName.trim().split(/\s+/).filter(Boolean);
  const firstName = nameParts[0] || undefined;
  const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : undefined;

  let value = overrides.value;
  let eventId = overrides.eventId;
  let eventTime = overrides.eventTime;
  let contentName = overrides.contentName;
  let contentIds = overrides.contentIds;

  // Fill any missing fields from the latest real sale for this conversation.
  if (value === undefined || value <= 0 || !eventId) {
    try {
      const salesSnap = await getDb().collection('sales').where('conversationId', '==', conversationId).get();
      const sales = salesSnap.docs
        .map(d => ({ id: d.id, ...(d.data() as Omit<SaleRow, 'id'>) }))
        .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
      const latest = sales.find(s => typeof s.finalAmount === 'number' && (s.finalAmount as number) > 0);
      if (latest) {
        if (value === undefined || value <= 0) value = latest.finalAmount;
        if (!eventId) eventId = `sale_${latest.id}`;
        if (!eventTime && latest.createdAt?.seconds) eventTime = latest.createdAt.seconds;
        if (!contentName) contentName = latest.packageName;
        if (!contentIds && latest.packageId) contentIds = [latest.packageId];
      }
    } catch { /* fall back to whatever we already have */ }
  }

  // Last-resort value: client lifetime spend (still guarded >0 downstream).
  if (value === undefined || value <= 0) {
    const totalSpent = client?.totalSpent as number | undefined;
    if (typeof totalSpent === 'number' && totalSpent > 0) value = totalSpent;
  }

  return sendPurchaseEvent({
    phone: clientPhone,
    ctwaClid,
    value,
    email: (client?.email as string) || undefined,
    firstName,
    lastName,
    externalId: (client?.id as string) || undefined,
    birthYear: (client?.birthYear as number) || undefined,
    eventId,
    eventTime,
    contentName,
    contentIds,
  });
}
