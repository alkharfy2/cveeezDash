import type { Operator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { registerSaleCore } from '@/lib/whatsapp/register-sale-core';
import type { SaleInput } from '@/lib/sanad/plans/activate';

/** The existing sale path owns attribution, buyer locks and Purchase; only persistence is specialised. */
export async function recordSanadSale(op: Operator, input: Pick<SaleInput,
  'saleId' | 'activationId' | 'plan' | 'priceEgp' | 'paymentMethod' | 'gatewayConversationId'>): Promise<{ saleId: string }> {
  const db = getAdminDb();
  if (!input.gatewayConversationId) throw new Error('conversation_not_found');
  const conversation = (await db.doc(`gateway_conversations/${input.gatewayConversationId}`).get()).data();
  if (!conversation) throw new Error('conversation_not_found');
  // clientLid is deliberately never consulted, including when there is no phone.
  const phone = typeof conversation.clientPhone === 'string' && !conversation.clientPhone.includes('@lid')
    ? conversation.clientPhone : null;
  const body = { clientName: conversation.clientName ?? null, clientPhone: phone,
    conversationId: input.gatewayConversationId, packageId: input.plan.id, packageName: input.plan.labelAr,
    originalPrice: input.priceEgp, finalAmount: input.priceEgp, discount: 0, currency: 'EGP', paymentStatus: 'paid',
    paymentMethod: input.paymentMethod, notes: 'اشتراك سند', channel: 'gateway', brandId: conversation.brandId || 'cveeez' };
  const response = await registerSaleCore({ json: async () => body }, op, async data => {
    const ref = db.doc(`sales/${input.saleId}`);
    await ref.create({ ...data, sanad: { activationId: input.activationId, planId: input.plan.id, track: input.plan.track } });
    return { id: ref.id };
  });
  const result = await response.json();
  if (response.ok && typeof result.saleId === 'string' && result.saleId) return { saleId: result.saleId };
  throw new Error(typeof result.error === 'string' ? result.error : 'فشل تسجيل البيع');
}
