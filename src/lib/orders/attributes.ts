import { z } from 'zod';
// Per-brand item template (owner decision 13-Oct): every brand defines its own item properties
// instead of the fixed «اللون / المقاس». A property plays one of three roles:
//   info    — written once on the item, does not split stock (الخامة، اسم الموديل، الشركة)
//   variant — every value has its own stock balance (اللون، المقاس، حجم العبوة)
//   batch   — recorded with each delivery (تاريخ الصلاحية، رقم التشغيلة); one date may be the expiry
// Properties are archived, never deleted, and never change role: stock keys and stored values depend on both.
export const ATTRIBUTE_ROLES = ['info', 'variant', 'batch'] as const;
export const ATTRIBUTE_TYPES = ['text', 'number', 'choice', 'date', 'image'] as const;
export type AttributeRole = typeof ATTRIBUTE_ROLES[number];
export type AttributeType = typeof ATTRIBUTE_TYPES[number];
export const roleLabels: Record<AttributeRole, string> = { info: 'معلومة عن الصنف', variant: 'متغيّر بيقسم المخزون', batch: 'بيانات التوريد' };
export const roleHints: Record<AttributeRole, string> = {
  info: 'بتتكتب مرة على الصنف ومش بتقسم الرصيد — الخامة، اسم الموديل، الشركة',
  variant: 'كل قيمة ليها رصيد لوحدها — اللون، المقاس، حجم العبوة',
  batch: 'بتتسجل مع كل توريد — تاريخ الصلاحية، رقم التشغيلة',
};
export const typeLabels: Record<AttributeType, string> = { text: 'نص', number: 'رقم', choice: 'اختيار من قائمة', date: 'تاريخ', image: 'صورة' };
/** Variant values are always a per-item list, so a variant is a «choice». */
export const roleTypes: Record<AttributeRole, readonly AttributeType[]> = { info: ATTRIBUTE_TYPES, variant: ['choice'], batch: ['text', 'number', 'date'] };
export const MAX_VARIANT_ATTRIBUTES = 4;
/** Variant values are part of the stock document id (≤1500 bytes), so they stay short. */
export const MAX_VARIANT_VALUE = 40;

const slug = z.string().regex(/^[a-z0-9-]{1,40}$/, 'معرف غير صحيح');
export const attributeSchema = z.object({
  id: slug,
  label: z.string().trim().min(1, 'اكتب اسم الخاصية').max(60),
  role: z.enum(ATTRIBUTE_ROLES),
  type: z.enum(ATTRIBUTE_TYPES),
  options: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  required: z.boolean().default(false),
  expiry: z.boolean().default(false),
  valueImages: z.boolean().default(false),
  archived: z.boolean().default(false),
});
export const unitSchema = z.object({ id: slug, label: z.string().trim().min(1, 'اكتب اسم الوحدة').max(30), decimals: z.boolean().default(false) });
export const brandAttributesSchema = z.object({
  version: z.number().int().nonnegative().default(0),
  attributes: z.array(attributeSchema).max(30).default([]),
  units: z.array(unitSchema).min(1, 'لازم وحدة قياس واحدة على الأقل').max(20),
  expiryAlertDays: z.number().int().min(1, 'أيام التنبيه من 1 لـ 365').max(365, 'أيام التنبيه من 1 لـ 365').default(14),
}).superRefine((c, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  const live = c.attributes.filter(a => !a.archived);
  if (new Set(c.attributes.map(a => a.id)).size !== c.attributes.length) issue('خاصيتين بنفس المعرف');
  if (new Set(live.map(a => a.label)).size !== live.length) issue('خاصيتين بنفس الاسم');
  if (new Set(c.units.map(u => u.id)).size !== c.units.length || new Set(c.units.map(u => u.label)).size !== c.units.length) issue('وحدتين بنفس الاسم');
  for (const a of live) {
    if (!roleTypes[a.role].includes(a.type)) issue(`نوع «${a.label}» مش مناسب لدورها`);
    if (a.expiry && (a.role !== 'batch' || a.type !== 'date')) issue('تاريخ الصلاحية لازم يكون «بيانات توريد» من نوع تاريخ');
    if (a.valueImages && a.role !== 'variant') issue('الصورة لكل قيمة للمتغيرات بس');
    if (a.role === 'info' && a.type === 'choice' && !a.options.length) issue(`اكتب اختيارات «${a.label}»`);
  }
  if (live.filter(a => a.expiry).length > 1) issue('تاريخ صلاحية واحد بس');
  if (live.filter(a => a.role === 'variant').length > MAX_VARIANT_ATTRIBUTES) issue(`أقصى عدد للمتغيرات ${MAX_VARIANT_ATTRIBUTES}`);
});
export type BrandAttribute = z.infer<typeof attributeSchema>;
export type BrandUnit = z.infer<typeof unitSchema>;
export type BrandAttributes = z.infer<typeof brandAttributesSchema>;
export type Variant = Record<string, string>;
export type VariantOption = { label: string; value: string };

export const DEFAULT_UNITS: BrandUnit[] = [{ id: 'piece', label: 'قطعة', decimals: false }, { id: 'kg', label: 'كيلو', decimals: true }];
/** A brand that never saved a template keeps the two dimensions the catalog always had. */
export function defaultBrandAttributes(): BrandAttributes {
  const variant = (id: string, label: string, valueImages: boolean): BrandAttribute => ({ id, label, role: 'variant', type: 'choice', options: [], required: false, expiry: false, valueImages, archived: false });
  return { version: 0, expiryAlertDays: 14, units: DEFAULT_UNITS.map(u => ({ ...u })), attributes: [variant('color', 'اللون', true), variant('size', 'المقاس', false)] };
}
export const liveAttributes = (c: BrandAttributes, role?: AttributeRole) => c.attributes.filter(a => !a.archived && (!role || a.role === role));
export const expiryAttribute = (c: BrandAttributes) => liveAttributes(c, 'batch').find(a => a.expiry);
export const unitOf = (c: BrandAttributes, id?: string): BrandUnit => c.units.find(u => u.id === id) || c.units[0];

export const roundQty = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
/** Up to 3 decimals (grams of a kilo); whole numbers unless the unit allows fractions. */
export function qtyError(qty: number, decimals: boolean): string | null {
  if (!Number.isFinite(qty) || qty <= 0) return 'الكمية لازم تكون أكبر من صفر';
  if (Math.abs(qty * 1000 - Math.round(qty * 1000)) > 1e-6) return 'الكمية بحد أقصى 3 أرقام عشرية';
  if (!decimals && !Number.isInteger(roundQty(qty))) return 'الوحدة دي مش بتقبل كسور';
  return null;
}

export function cleanVariant(v?: Record<string, unknown>): Variant {
  return Object.fromEntries(Object.entries(v || {}).map(([k, val]) => [k, String(val ?? '').trim()] as const).filter(([, val]) => val));
}
/** Canonical, order-independent form of a variant: the stock identity of one combination. */
export function variantKey(v?: Record<string, unknown>) {
  return Object.entries(cleanVariant(v)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, val]) => encodeURIComponent(k) + '=' + encodeURIComponent(val)).join('&');
}
type TemplatedItem = { unit?: string; info?: Record<string, string>; variants?: Record<string, string[]>; variantImages?: Record<string, Record<string, string>> };
/** The variant properties this item uses — a bag leaves «المقاس» empty. */
export const itemVariantAttributes = (c: BrandAttributes, item: TemplatedItem) => liveAttributes(c, 'variant').filter(a => item.variants?.[a.id]?.length);
export function validateVariant(c: BrandAttributes, item: TemplatedItem, variant?: Record<string, unknown>): Variant {
  const v = cleanVariant(variant);
  const attrs = itemVariantAttributes(c, item);
  if (Object.keys(v).some(k => !attrs.some(a => a.id === k))) throw new Error('مواصفات غير صحيحة للصنف');
  for (const a of attrs) {
    if (!v[a.id]) throw new Error('اختار ' + a.label);
    if (!item.variants![a.id].includes(v[a.id])) throw new Error(a.label + ' غير صحيح');
  }
  return v;
}
/** Readable snapshot in template order, so an order or a stock row keeps its labels if the template changes later. */
export function variantOptions(c: BrandAttributes, variant?: Record<string, unknown>): VariantOption[] {
  const v = cleanVariant(variant);
  const known = c.attributes.filter(a => v[a.id]).map(a => ({ label: a.label, value: v[a.id] }));
  return [...known, ...Object.keys(v).filter(k => !c.attributes.some(a => a.id === k)).map(k => ({ label: k, value: v[k] }))];
}
export const optionsText = (options?: VariantOption[]) => (options || []).map(o => o.label + ': ' + o.value).join(' · ');
/** «صورة لكل لون»: the first chosen value that has its own photo. */
export function variantImage(c: BrandAttributes, item: TemplatedItem, variant?: Record<string, unknown>) {
  const v = cleanVariant(variant);
  for (const a of liveAttributes(c, 'variant')) if (a.valueImages && v[a.id] && item.variantImages?.[a.id]?.[v[a.id]]) return item.variantImages[a.id][v[a.id]];
  return undefined;
}

const ymd = /^\d{4}-\d{2}-\d{2}$/;
export const isYmd = (s: string) => ymd.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s);
function valueError(a: BrandAttribute, value: string): string | null {
  if (a.type === 'number' && !Number.isFinite(Number(value))) return `«${a.label}» لازم يكون رقم`;
  if (a.type === 'date' && !isYmd(value)) return `«${a.label}» تاريخ غير صحيح`;
  if (a.type === 'choice' && a.role === 'info' && !a.options.includes(value)) return `«${a.label}» غير صحيح`;
  if (a.type === 'image' && !/^https?:\/\/\S+$/.test(value)) return `صورة «${a.label}» غير صحيحة`;
  if (value.length > 2000) return `«${a.label}» طويل جداً`;
  return null;
}
/** Keeps only the given properties' values, trimmed and type-checked. */
export function validateValues(attrs: BrandAttribute[], values: Record<string, unknown> | undefined, enforceRequired: boolean) {
  const out: Record<string, string> = {};
  for (const a of attrs) {
    const value = String(values?.[a.id] ?? '').trim();
    if (!value) {
      if (enforceRequired && a.required) throw new Error('اكتب ' + a.label);
      continue;
    }
    const error = valueError(a, value);
    if (error) throw new Error(error);
    out[a.id] = value;
  }
  return out;
}
/**
 * Fits an item's template fields to the brand template. Values of archived properties are kept
 * (the owner may restore them); unknown keys are dropped.
 */
export function applyTemplate(c: BrandAttributes, item: TemplatedItem) {
  const archived = (role: AttributeRole) => c.attributes.filter(a => a.archived && a.role === role).map(a => a.id);
  const keep = <T,>(source: Record<string, T> | undefined, ids: string[]) => Object.fromEntries(Object.entries(source || {}).filter(([k]) => ids.includes(k)));
  if (!c.units.some(u => u.id === item.unit)) throw new Error('اختار وحدة القياس');
  const info = { ...keep(item.info, archived('info')), ...validateValues(liveAttributes(c, 'info'), item.info, true) };
  const variants: Record<string, string[]> = keep(item.variants, archived('variant'));
  const variantImages: Record<string, Record<string, string>> = keep(item.variantImages, archived('variant'));
  for (const a of liveAttributes(c, 'variant')) {
    const values = [...new Set((item.variants?.[a.id] || []).map(v => String(v).trim()).filter(Boolean))];
    if (values.some(v => v.length > MAX_VARIANT_VALUE)) throw new Error(`قيم «${a.label}» بحد أقصى ${MAX_VARIANT_VALUE} حرف`);
    if (values.length > 100) throw new Error(`قيم «${a.label}» كتير`);
    if (a.required && !values.length) throw new Error('اكتب قيم ' + a.label);
    if (values.length) variants[a.id] = values;
    if (!a.valueImages) continue;
    const images = Object.fromEntries(Object.entries(item.variantImages?.[a.id] || {}).filter(([value, url]) => values.includes(value) && /^https?:\/\/\S+$/.test(url) && url.length <= 2000));
    if (Object.keys(images).length) variantImages[a.id] = images;
  }
  return { unit: item.unit!, info, variants, variantImages };
}
