import { z } from 'zod';
import { defaultBrandAttributes, qtyError, unitOf, validateVariant, MAX_VARIANT_VALUE, type BrandAttributes } from './attributes';
const amount = z.number().finite().nonnegative().max(100000000).multipleOf(0.01);
const url = z.string().url().max(2000);
export const catalogItemSchema = z.object({
  name: z.string().trim().min(1).max(2000),
  kind: z.enum(['product', 'service']),
  /** Price per unit (per kilo for a «كيلو» item). */
  price: amount,
  maxDiscount: amount,
  unit: z.string().max(40).default('piece'),
  /** Template «info» values by property id. */
  info: z.record(z.string().max(2000)).default({}),
  /** Template «variant» values this item comes in, by property id (e.g. color → [أحمر، أسود]). */
  variants: z.record(z.array(z.string().trim().min(1).max(MAX_VARIANT_VALUE)).max(100)).default({}),
  /** «صورة لكل لون»: property id → value → photo URL. */
  variantImages: z.record(z.record(url)).default({}),
  images: z.array(url).max(20).default([]),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0)
}).refine(i => i.maxDiscount <= i.price, 'الخصم أكبر من السعر');
export type CatalogItem = z.infer<typeof catalogItemSchema> & { id: string; coverUrl?: string | null; itemCount?: number; mediaMigratedAt?: unknown; archivedAt?: unknown; createdAt?: unknown; createdBy?: string; updatedAt?: unknown; updatedBy?: string };
/** Read-side defaults; items saved before the template still carry the old `colors` / `sizes` arrays. */
export function normalizeCatalogItem<T extends Record<string, any>>(item: T) {
  const legacy = { ...(item.colors?.length ? { color: item.colors } : {}), ...(item.sizes?.length ? { size: item.sizes } : {}) };
  return { ...item, unit: item.unit || 'piece', info: item.info || {}, variants: item.variants || legacy, variantImages: item.variantImages || {} };
}
export function validateDiscountCap(items: { catalogItemId?: string; qty: number }[], catalog: CatalogItem[], discount = 0) {
  const cap = items.reduce((sum, item) => {
    const model = catalog.find(c => c.id === item.catalogItemId);
    if (!model) throw new Error('اختر صنفاً من الكتالوج');
    return sum + model.maxDiscount * item.qty;
  }, 0);
  if (!Number.isFinite(discount) || discount < 0 || Math.round(discount * 100) > Math.round(cap * 100)) throw new Error('الخصم يتجاوز الحد المسموح');
  return cap;
}
export function validateCatalogSelection(items: { catalogItemId?: string; qty: number; unitPrice: number; variant?: Record<string, string> }[], catalog: CatalogItem[], discount: number, template: BrandAttributes = defaultBrandAttributes()) {
  for (const item of items) {
    const model = catalog.find(c => c.id === item.catalogItemId);
    if (!model || !model.active || model.archivedAt || model.price <= 0) throw new Error('الصنف غير متاح');
    if (item.unitPrice !== model.price) throw new Error('سعر الصنف تغير، أعد اختيار الصنف');
    validateVariant(template, model, item.variant);
    const error = qtyError(item.qty, unitOf(template, model.unit).decimals);
    if (error) throw new Error(model.name + ': ' + error);
  }
  validateDiscountCap(items, catalog, discount);
}
