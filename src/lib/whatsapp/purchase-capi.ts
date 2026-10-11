import { getDb } from './db';
import { getClientForConversation } from './analytics';
import { sendPurchaseEvent, type ConversionResult } from '../facebook-conversions';

/** Diagnostic: why does a "completed" conversation skip the Purchase? Shows the
 *  sales rows + their finalAmount + the client's totalSpent for a conversation. */
// Gateway threads carry a compound `session__phone` id and live in their own
// collection — resolve the client/phone from there, else the whatsapp_conversations
// lookup returns null and the Purchase is skipped for a real gateway sale.
function collectionForConversation(conversationId: string): string {
  return conversationId.includes('__') ? 'gateway_conversations' : 'whatsapp_conversations';
}

export async function diagnoseSaleValue(conversationId: string): Promise<Record<string, unknown>> {
  const data = await getClientForConversation(conversationId, collectionForConversation(conversationId));
  const conversation = data?.conversation as Record<string, unknown> | undefined;
  const client = data?.client as Record<string, unknown> | null;
  const out: Record<string, unknown> = {
    conversationId,
    convFound: !!conversation,
    clientPhone: conversation?.clientPhone ?? null,
    ctwaClid: conversation?.ctwaClid ?? null,
    status: conversation?.status ?? null,
    tags: conversation?.tags ?? null,
    clientId: client?.id ?? null,
    clientTotalSpent: client?.totalSpent ?? null,
  };
  try {
    const snap = await getDb().collection('sales').where('conversationId', '==', conversationId).get();
    out.salesCount = snap.size;
    out.sales = snap.docs.map(d => {
      const s = d.data() as { finalAmount?: number; packageId?: string; paymentStatus?: string; createdAt?: { seconds?: number } };
      return { id: d.id, finalAmount: s.finalAmount ?? null, packageId: s.packageId ?? null, paymentStatus: s.paymentStatus ?? null, createdAt: s.createdAt?.seconds ?? null };
    });
  } catch (e) {
    out.salesError = e instanceof Error ? e.message : 'query failed';
  }
  return out;
}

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
  const data = await getClientForConversation(conversationId, collectionForConversation(conversationId));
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

  // Each brand reports to its own pixel once set up (brands/meta-events.ts); official-line threads carry no brandId
  // and are cveeez's. Until a brand is set up its sales keep going to the global pixel, as they always did.
  const { routeBrandEvent } = await import('../brands/meta-events');
  const route = await routeBrandEvent(getDb(), String(conversation?.brandId || 'cveeez'), 'purchase');
  if (!route.send) return { success: false, messages: ['Purchase not sent: ' + route.reason] };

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
  }, route);
}
