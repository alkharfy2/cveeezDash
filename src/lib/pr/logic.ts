import { KPI_EPOCH_MS } from '../kpi/cycle';
import { z } from 'zod';
export function entityKey(name: string) {
  return name.normalize('NFKC').trim().toLowerCase().replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(
    /[\u064B-\u065F\u0670ـ]/g,
    '').replace(
      /\s+/g,
      ' ');
}
export function duplicateOwner(contacts: {
  createdBy: string;
  createdByName: string;
  agreement?: {
    status: string;
  };
}[], uid: string) {
  return contacts.find(c => c.createdBy !== uid && c.agreement?.status === 'approved')?.createdByName;
}
const text = z.string().trim().min(1, 'الحقل مطلوب').max(4000);
export const contactSchema = z.object({
  entityName: text,
  entityType: z.enum([
    'company', 'school', 'university', 'training_center', 'page', 'influencer', 'other'
  ]),
  contactPerson: z.string().max(500).optional(),
  phone: z.string().max(100).optional(),
  channel: z.enum([
    'whatsapp', 'call', 'visit', 'email', 'social'
  ]),
  contactedAt: z.string().datetime({
    offset: true,
    message: 'تاريخ غير صحيح'
  }),
  notes: z.string().max(4000).optional()
});
export const prActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('request-agreement'),
    details: text,
    accountData: z.string().max(4000).optional()
  }),
  z.object({
    action: z.literal('decide'),
    decision: z.enum([
      'approved', 'rejected'
    ]),
    reason: z.string().trim().max(4000).optional()
  }),
]);
export const CONTACT_DATE_ERROR = 'تاريخ التواصل لازم يكون خلال آخر 10 أيام';
export function contactDateBounds(now = Date.now()) {
  return {
    min: Math.max(now - 10 * 24 * 60 * 60000, KPI_EPOCH_MS),
    max: now + 10 * 60000
  };
}
export function validContactDate(at: number, now = Date.now()) {
  const bounds = contactDateBounds(now);
  return Number.isFinite(at) && at >= bounds.min && at <= bounds.max;
}
