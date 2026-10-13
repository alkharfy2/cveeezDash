import { cycleBounds } from '../kpi/cycle';
import { z } from 'zod';
import type { BrandForm } from './forms';
import { resolveRegistryBrand, type Brand } from '../brands/registry';
const text = z.string().trim().min(1, 'الحقل مطلوب').max(2000);
const money = z.number().finite().nonnegative('المبلغ لا يكون سالباً').max(100000000).multipleOf(
  0.01,
  'المبلغ لا يزيد عن منزلتين عشريتين');
const optionalText = z.string().trim().max(2000).optional();
const url = z.string().url('رابط غير صحيح').max(2000).optional();
export const methods = [
  'cash', 'instapay', 'vodafone_cash', 'bank', 'kashier', 'other'
] as const;
export const methodLabels: Record<typeof methods[number], string> = {
  cash: 'كاش',
  instapay: 'إنستاباي',
  vodafone_cash: 'فودافون كاش',
  bank: 'تحويل بنكي',
  kashier: 'كاشير',
  other: 'أخرى'
};
export const paymentSchema = z.object({
  amount: money.positive('المبلغ يجب أن يكون أكبر من صفر'),
  method: z.enum(methods),
  receiptUrl: url,
  note: optionalText
});
export const createOrderSchema = (resolve: (id: string) => Brand = resolveRegistryBrand) => z.object({
  brandId: z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/),
  customer: z.object({
    name: text,
    phone: text,
    whatsapp: optionalText,
    governorate: optionalText,
    city: optionalText,
    address: optionalText,
    landmark: optionalText
  }),
  items: z.array(z.object({
    catalogItemId: optionalText,
    name: text,
    /** Template variant values by property id; the server re-derives the snapshots below from it. */
    variant: z.record(z.string().trim().max(100)).optional(),
    options: z.array(z.object({ label: z.string().max(100), value: z.string().max(100) })).max(10).optional(),
    unit: z.string().trim().max(30).optional(),
    /** Free-text orders (brand without a catalog) and orders saved before the template. */
    color: optionalText,
    size: optionalText,
    // Up to 3 decimals for items sold by weight; the item's unit decides whether fractions are allowed.
    qty: z.number().positive().max(10000).refine(n => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6, 'الكمية بحد أقصى 3 أرقام عشرية'),
    unitPrice: money,
    imageUrl: url
  })).max(100).optional(),
  service: z.object({
    packageName: text,
    email: z.string().email('البريد غير صحيح'),
    subscriptionImageUrl: url,
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'تاريخ غير صحيح').optional()
  }).optional(),
  password: text.optional(),
  price: money.optional(),
  shippingFee: money.default(0),
  discount: money.default(0),
  deposit: money.optional(),
  firstPayment: paymentSchema.optional(),
  assistUids: z.array(text).max(50).default([]),
  conversation: z.object({
    collection: text,
    id: text,
    channel: z.enum([
      'cveeez', 'promptmaster', 'gateway', 'messenger'
    ]),
    brandId: text
  }).optional(),
  crossSellManual: z.object({
    requested: z.literal(true)
  }).optional(),
  formVersion: z.number().int().positive().optional(),
  customAnswers: z.record(z.string().max(2000)).optional(),
  serviceCatalogItemId: optionalText,
  notes: optionalText,
}).superRefine((o, ctx) => {
  if (resolve(o.brandId).kind === 'product' && (o.service || o.password || o.price !== undefined)) {
    ctx.addIssue({
      code: 'custom',
      message: 'بيانات الخدمة لا تخص طلب منتجات'
    });
  }
  if (resolve(o.brandId).kind === 'service' && o.items) {
    ctx.addIssue({
      code: 'custom',
      message: 'الأصناف لا تخص طلب خدمة'
    });
  }
  if (resolve(o.brandId).kind === 'product' && !o.items?.length) {
    ctx.addIssue({
      code: 'custom',
      message: 'أضف صنفاً واحداً على الأقل'
    });
  }
  if (resolve(o.brandId).kind === 'service' && (!o.service || !o.password || o.price === undefined)) {
    ctx.addIssue({
      code: 'custom',
      message: 'الباقة والبريد وكلمة المرور والسعر مطلوبون'
    });
  }
});
export const orderSchema = createOrderSchema();
export type OrderInput = z.infer<typeof orderSchema>;
export type Kind = 'product' | 'service';
export const transitions: Record<Kind, Record<string, string[]>> = {
  product: {
    ordered: [
      'confirmed', 'cancelled'
    ],
    confirmed: [
      'shipped', 'cancelled'
    ],
    shipped: [
      'delivered', 'cancelled'
    ],
    delivered: [
      'returned', 'cancelled'
    ],
    returned: [
      'cancelled'
    ],
    cancelled: []
  },
  service: {
    ordered: [
      'active', 'cancelled'
    ],
    active: [
      'cancelled', 'refunded'
    ],
    cancelled: [],
    refunded: []
  },
};
export function canTransition(kind: Kind, from: string, to: string, reason?: string) {
  return !!transitions[kind][from]?.includes(to) && (![
    'cancelled', 'returned', 'refunded'
  ].includes(to) || !!reason?.trim());
}
export const roundMoney = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export function totals(o: OrderInput, resolve: (id: string) => Brand = resolveRegistryBrand) {
  const subtotal = roundMoney(
    resolve(o.brandId).kind === 'product' ? (o.items || []).reduce((s, i) => s + i.qty * i.unitPrice, 0) : o.price || 0);
  const total = roundMoney(subtotal + o.shippingFee - o.discount);
  if (total < 0) {
    throw new Error('الخصم أكبر من قيمة الطلب');
  }
  const deposit = roundMoney(o.deposit ?? total * resolve(o.brandId).defaultDepositPercent / 100); // ق53
  if (deposit > total) {
    throw new Error('الديبوزت أكبر من الإجمالي');
  }
  return {
    subtotal,
    total,
    deposit
  };
}
export function isCrossSell(brandId: string, conversation?: {
  brandId: string;
}, approved = false) {
  return conversation ? conversation.brandId !== brandId : approved;
}
export function answersSnapshot(o: OrderInput, form?: BrandForm, resolve: (id: string) => Brand = resolveRegistryBrand) {
  const answers: {
    label: string;
    value: string;
  }[] = [];
  const add = (label: string, value: unknown) => {
    if (value !== undefined && value !== '') {
      answers.push({
        label,
        value: String(value)
      });
    }
  };
  add('البراند', resolve(o.brandId).label);
  for (const [key, label] of Object.entries({
    name: 'الاسم',
    phone: 'الهاتف',
    whatsapp: 'واتساب',
    governorate: 'المحافظة',
    city: 'المدينة',
    address: 'العنوان',
    landmark: 'أقرب معلم'
  }))
    add(label, o.customer[key as keyof typeof o.customer]);
  o.items?.forEach((i, n) => {
    add('الصنف ' + (n + 1), i.name);
    for (const option of i.options || []) add(option.label, option.value);
    add('اللون', i.color);
    add('المقاس', i.size);
    add('الكمية', i.unit ? i.qty + ' ' + i.unit : i.qty);
    add('سعر الوحدة', i.unitPrice);
    add('صورة الصنف', i.imageUrl);
  });
  if (o.service) {
    add('الباقة', o.service.packageName);
    add('البريد', o.service.email);
    add('بدء الاشتراك', o.service.startDate);
    add('صورة الاشتراك', o.service.subscriptionImageUrl);
  }
  const amounts = totals(o, resolve);
  add('المجموع', amounts.subtotal);
  add('الشحن', o.shippingFee);
  add('الخصم', o.discount);
  add('الإجمالي', amounts.total);
  add('الديبوزت', amounts.deposit);
  add('المحصّل', o.firstPayment?.amount ?? 0);
  add('طريقة الدفع', o.firstPayment?.method);
  add('الإيصال', o.firstPayment?.receiptUrl);
  add('ملاحظة الدفع', o.firstPayment?.note);
  add('المساعدون', o.assistUids.join('، '));
  add('طلب بيع متبادل يدوي', o.crossSellManual?.requested ? 'نعم' : undefined);
  add('ملاحظات', o.notes);
  if (form && form.version === o.formVersion) {
    for (const q of form.questions) add(q.label, o.customAnswers?.[q.id]);
  }
  return answers;
}
export function involvedUids(closerUid: string, assistUids: string[]) {
  return [
    ...new Set([
      closerUid, ...assistUids
    ])
  ];
}
export function canChangeStatus(kind: Kind, from: string, to: string, actor: {
  admin: boolean;
  closer: boolean;
  creator: boolean;
}) {
  if (!transitions[kind][from]?.includes(to)) {
    return false;
  }
  if (actor.admin) {
    return true;
  }
  if (to === 'cancelled') {
    return actor.creator && from === 'ordered';
  }
  return actor.closer && ![
    'returned', 'refunded'
  ].includes(to);
}
// ق37: only owner-confirmed payments count as verified collections.
export function paymentTotals(payments: {
  amount: number;
  verified: boolean;
}[], total: number) {
  const collected = roundMoney(payments.reduce((sum, p) => sum + p.amount, 0));
  if (collected > total) {
    throw new Error('المبلغ أكبر من المتبقي');
  }
  const collectedVerified = roundMoney(payments.reduce((sum, p) => sum + (p.verified ? p.amount : 0), 0));
  return {
    collected,
    collectedVerified
  };
}
export function orderCycleBounds(cycle: string | null) {
  if (!cycle) {
    return null;
  }
  const bounds = cycleBounds(cycle);
  return {
    start: new Date(bounds.startMs),
    end: new Date(bounds.endMs)
  };
}
export function verifyPayment<T extends {
  id: string;
  amount: number;
  verified: boolean;
}>(payments: T[], paymentId: string, admin: boolean, confirmation: {
  verifiedBy: string;
  verifiedAt: unknown;
}) {
  if (!admin) {
    throw new Error('تأكيد الدفع للمدير فقط');
  }
  if (!payments.some(p => p.id === paymentId)) {
    throw new Error('الدفعة غير موجودة');
  }
  return payments.map(p => p.id === paymentId && !p.verified ? {
    ...p,
    verified: true,
    ...confirmation
  } : p);
}
