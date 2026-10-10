import { z } from 'zod';
const amount = z.number().finite().nonnegative().max(100000000).multipleOf(0.01);
export const catalogItemSchema = z.object({
  name: z.string().trim().min(1).max(2000),
  kind: z.enum(['product', 'service']),
  price: amount,
  maxDiscount: amount,
  colors: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  sizes: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  images: z.array(z.string().url().max(2000)).max(20).default([]),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0)
}).refine(i => i.maxDiscount <= i.price, 'الخصم أكبر من السعر');
export type CatalogItem = z.infer<typeof catalogItemSchema> & { id: string; coverUrl?: string | null; itemCount?: number; mediaMigratedAt?: unknown; archivedAt?: unknown; createdAt?: unknown; createdBy?: string; updatedAt?: unknown; updatedBy?: string };
export function validateDiscountCap(items: { catalogItemId?: string; qty: number }[], catalog: CatalogItem[], discount = 0) {
  const cap = items.reduce((sum, item) => {
    const model = catalog.find(c => c.id === item.catalogItemId);
    if (!model) throw new Error('اختر صنفاً من الكتالوج');
    return sum + model.maxDiscount * item.qty;
  }, 0);
  if (!Number.isFinite(discount) || discount < 0 || Math.round(discount * 100) > Math.round(cap * 100)) throw new Error('الخصم يتجاوز الحد المسموح');
  return cap;
}
export function validateCatalogSelection(items: { catalogItemId?: string; qty: number; unitPrice: number; color?: string; size?: string }[], catalog: CatalogItem[], discount: number) {
  for (const item of items) {
    const model = catalog.find(c => c.id === item.catalogItemId);
    if (!model || !model.active || model.archivedAt || model.price <= 0) throw new Error('الصنف غير متاح');
    if (item.unitPrice !== model.price) throw new Error('سعر الصنف تغير، أعد اختيار الصنف');
    if ((model.colors.length ? !model.colors.includes(item.color || '') : !!item.color) || (model.sizes.length ? !model.sizes.includes(item.size || '') : !!item.size)) throw new Error('اللون أو المقاس غير صحيح');
  }
  validateDiscountCap(items, catalog, discount);
}
