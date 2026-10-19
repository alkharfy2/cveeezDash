import { z } from 'zod';
import type { Brand } from './registry';
export const brandIdSchema = z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/).refine(id => !['global','unknown','catalog','forms','inventory','new'].includes(id), 'معرف محجوز');
export const brandEditSchema = z.object({
  label: z.string().trim().min(1).max(200), color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  logo: z.union([z.string().url(), z.literal('')]).optional(), kind: z.enum(['service','product']),
  channels: z.array(z.object({ type: z.enum(['official','gateway','messenger']), id: z.string().trim().min(1).max(100) })).max(100),
  features: z.record(z.boolean()), whoReplies: z.union([z.literal('all'), z.array(z.string().min(1)).max(200)]),
  defaultDepositPercent: z.number().finite().min(0).max(100), serviceLines: z.array(z.string().trim().min(1).max(200)).max(100),
  aiEnabled: z.boolean().optional(), autoSendEnabled: z.boolean().optional(), hasInventory: z.boolean().optional(),
});
export type BrandEditPayload = z.infer<typeof brandEditSchema>;
/** A full payload for adding a brand from a draft. Edits send only the screen's fields. */
export function toBrandEditPayload(brand: Brand, patch: Partial<BrandEditPayload> = {}): BrandEditPayload {
  const next = { ...brand, ...patch };
  return {
    label: next.label, color: next.color, logo: next.logo || '', kind: next.kind,
    channels: next.channels.map(c => ({ type: c.type, id: c.id })), features: next.features, whoReplies: next.whoReplies,
    defaultDepositPercent: next.defaultDepositPercent, serviceLines: next.serviceLines,
    aiEnabled: next.aiEnabled, autoSendEnabled: next.autoSendEnabled === true,
    ...(next.hasInventory === undefined ? {} : { hasInventory: next.hasInventory }),
  };
}
export function planBrandMutation(role: string, action: string, old: Brand | undefined, raw: unknown, reason: string, at: string) {
  if (role !== 'admin') throw new Error('للمدير فقط');
  if (action === 'stop' || action === 'reactivate') {
    if (!old) throw new Error('البراند غير موجود');
    if (!reason.trim()) throw new Error('السبب مطلوب');
    if ((action === 'stop') === (old.status === 'stopped')) throw new Error('الحالة لم تتغير');
    return action === 'stop' ? { status: 'stopped' as const, archivedAt: at, archiveReason: reason.trim() } : { status: 'active' as const };
  }
  if (action !== 'add' && action !== 'edit') throw new Error('إجراء غير صحيح');
  if (action === 'add' && old) throw new Error('البراند موجود');
  if (action === 'edit' && !old) throw new Error('البراند غير موجود');
  if (action === 'add') return { ...brandEditSchema.parse(raw), status: 'active' as const };
  const patch = brandEditSchema.partial().parse(raw);
  return { ...patch, ...(patch.features ? { features: { ...(old?.features ?? {}), ...patch.features } } : {}) };
}
