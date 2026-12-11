import { loadPhoneOptOutRecords } from '../whatsapp/opt-out';
import type { Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getConversation } from '@/lib/whatsapp/conversations';
import { isBsuid } from '@/lib/whatsapp/identity';
import { normalizePhoneForConversationId } from './normalize';

import { SUPPRESSION_CODE, SUPPRESSION_REASON_AR, type Suppression, evaluateSuppression } from './suppression-policy';
export * from './suppression-policy';
export interface SuppressionInput { collection?: string; conversationId?: string; to?: string; campaign?: boolean; db?: Firestore }
/** Fresh reads only. A failed read throws; callers must defer/refuse rather than send. */
async function loadRecipientSuppression(input: SuppressionInput): Promise<Suppression> {
  const db = input.db ?? getAdminDb();
  const collection = input.collection ?? 'whatsapp_conversations';
  const id = input.conversationId ?? input.to?.replace(/^\+/, '');
  if (!id || id.includes('/')) throw new Error('suppression_identity_missing');
  const conversation = await getConversation(id, collection, db);
  if (!conversation && input.conversationId && !input.campaign) throw new Error('suppression_conversation_missing');
  const c = conversation ?? {};
  const raw = String(c.clientPhone || input.to || (collection === 'gateway_conversations' ? '' : id));
  const phone = isBsuid(raw) ? null : normalizePhoneForConversationId(raw);
  const records = phone ? await loadPhoneOptOutRecords(db, phone, raw) : [];
  return evaluateSuppression(c, records, input.campaign);
}
export class SuppressionUnavailable extends Error {
  readonly code = 'suppression_unavailable';
  constructor() { super('تعذّر التحقق من إيقاف الرسائل'); }
}
export async function recipientSuppression(input: SuppressionInput): Promise<Suppression> {
  try { return await loadRecipientSuppression(input); }
  catch { throw new SuppressionUnavailable(); }
}
export class RecipientSuppressed extends Error {
  readonly code = SUPPRESSION_CODE;
  constructor() { super(SUPPRESSION_REASON_AR); }
}
export async function assertRecipientNotSuppressed(input: SuppressionInput): Promise<void> {
  if ((await recipientSuppression(input)).suppressed) throw new RecipientSuppressed();
}
