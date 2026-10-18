import { z } from 'zod';

/**
 * «ذاكرة البراند» + «العروض» (owner decisions Oct-19 2026: 2-أ structured memory, 4-أ offers usable by follow-ups).
 * Stored on `brand_knowledge/{brandId}` — server-only (Admin SDK), never on the `gateway_brands` doc that every
 * dashboard client listens to. Pure module: the AI, the follow-up cron, the API and the screens all import it.
 */

const text = (max: number, what: string) => z.string().trim().max(max, `${what} طويل (أقصى ${max} حرف)`);

export const brandMemorySchema = z.object({
  about: text(2000, 'نبذة البراند').default(''),
  tone: text(1000, 'أسلوب الكلام').default(''),
  shippingPayment: text(2000, 'الشحن والدفع').default(''),
  faqs: z.array(z.object({
    q: z.string().trim().min(1, 'السؤال فاضي').max(300, 'السؤال طويل'),
    a: z.string().trim().min(1, 'الإجابة فاضية').max(1000, 'الإجابة طويلة'),
  }).strict()).max(30, 'أقصى حاجة 30 سؤال').default([]),
  forbidden: text(1000, 'الممنوعات').default(''),
  /** The AI reads the brand catalog (names, prices, variants, stock) on every reply. */
  useCatalog: z.boolean().default(true),
  /** The AI may mention the brand's active offers, as written. */
  mentionOffers: z.boolean().default(true),
}).strict();
export type BrandMemory = z.infer<typeof brandMemorySchema>;
export const EMPTY_BRAND_MEMORY: BrandMemory = brandMemorySchema.parse({});

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const brandOfferSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{8}$/, 'معرف العرض غير صحيح'),
  title: z.string().trim().min(1, 'اسم العرض مطلوب').max(120, 'اسم العرض طويل'),
  /** What the customer receives (follow-up message / what the AI may quote). */
  text: z.string().trim().min(2, 'نص العرض فاضي').max(1000, 'نص العرض طويل'),
  /** Offer price in EGP when the offer has one — the AI price guard allows exactly this number. */
  price: z.number().finite().positive().max(100000000).nullable().default(null),
  imageUrl: z.string().url().max(2000).refine(u => u.startsWith('https://'), 'رابط الصورة لازم https').nullable().default(null),
  /** Last day of the offer, Cairo date, inclusive. null = no end. */
  validUntil: z.string().regex(YMD, 'التاريخ لازم YYYY-MM-DD').nullable().default(null),
  active: z.boolean().default(true),
  /** Offers are archived, never deleted (owner rule). */
  archived: z.boolean().default(false),
}).strict();
export type BrandOffer = z.infer<typeof brandOfferSchema>;
export const MAX_OFFERS = 50;

export interface BrandKnowledge { memory: BrandMemory; offers: BrandOffer[] }

/** Stored (possibly partial / older) data → a complete object. Invalid pieces are dropped, never thrown. */
export function normalizeBrandKnowledge(raw: unknown): BrandKnowledge {
  const data = (raw && typeof raw === 'object' ? raw : {}) as { memory?: unknown; offers?: unknown };
  const memory = brandMemorySchema.safeParse(data.memory ?? {});
  const offers = Array.isArray(data.offers)
    ? data.offers.flatMap(o => { const p = brandOfferSchema.safeParse(o); return p.success ? [p.data] : []; })
    : [];
  return { memory: memory.success ? memory.data : EMPTY_BRAND_MEMORY, offers };
}

// Built once: a `new Intl.DateTimeFormat` per call leaks ICU memory (Oct-2026 OOM, tz.ts).
const CAIRO_YMD = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
export function cairoYmd(nowMs: number): string { return CAIRO_YMD.format(new Date(nowMs)); }

/** Live = switched on, not archived, and today (Cairo) is on or before its last day. */
export function isOfferLive(offer: BrandOffer, nowMs: number): boolean {
  return offer.active && !offer.archived && (!offer.validUntil || cairoYmd(nowMs) <= offer.validUntil);
}
export function liveOffers(offers: BrandOffer[], nowMs: number): BrandOffer[] {
  return offers.filter(o => isOfferLive(o, nowMs));
}

/** Enough memory for the AI to speak for the brand: at least the «about» text. */
export function memoryIsFilled(memory: BrandMemory): boolean {
  return memory.about.trim().length >= 20;
}

export function newOfferId(random: () => number = Math.random): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 8 }, () => chars[Math.floor(random() * chars.length)]).join('');
}

/** Brands whose AI brain is hand-built in code (prices, packages, funnel). Their memory lives in the WhatsApp settings. */
export const BUILT_IN_BRAIN_BRANDS = ['cveeez', 'promptmaster'] as const;
export function hasBuiltInBrain(brandId: string): boolean {
  return (BUILT_IN_BRAIN_BRANDS as readonly string[]).includes(brandId);
}
