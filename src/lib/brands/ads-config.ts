import { z } from 'zod';

/**
 * Per-brand ads & tracking settings (owner decision Oct-11 2026): every brand carries its own Meta ad accounts, pixel,
 * token and the events it reports, all set from the dashboard so a new brand needs no code. Only NON-secret values
 * live here (on `gateway_brands/{id}.ads`, which staff browsers can read); the access token is stored server-side in
 * `brand_secrets/{id}` and never leaves the server.
 */
export const AD_EVENT_KEYS = ['firstAdMessage', 'qualifiedLead', 'unqualifiedLead', 'purchase', 'subscribe'] as const;
export type AdEventKey = typeof AD_EVENT_KEYS[number];
export const AD_EVENT_LABELS: Record<AdEventKey, { title: string; hint: string }> = {
  firstAdMessage: { title: 'أول رسالة من إعلان', hint: 'عميل كتب لأول مرة بعد ما داس على إعلان' },
  qualifiedLead: { title: 'عميل مهم', hint: 'المودريتور علّمته مهم، أو الذكاء الاصطناعي بعد 48 ساعة من غير تحديد' },
  unqualifiedLead: { title: 'عميل غير مهم', hint: 'مايتبعتش كحدث — بيتستخدم في التقارير وجمهور الاستبعاد' },
  purchase: { title: 'شراء', hint: 'بيعة مؤكدة بالمبلغ' },
  subscribe: { title: 'اشتراك', hint: 'للبراندات اللي فيها اشتراكات' },
};
/** Meta standard event names the owner can pick (custom names are allowed too). */
export const META_EVENT_NAMES = ['Lead', 'Contact', 'CompleteRegistration', 'Purchase', 'Subscribe', 'InitiateCheckout', 'SubmitApplication'] as const;

const eventSchema = z.object({ send: z.boolean(), name: z.string().trim().min(1).max(50).regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'اسم الحدث بالإنجليزي من غير مسافات') });
const accountId = z.string().trim().transform(v => v.replace(/^act_/i, '')).pipe(z.string().regex(/^\d{5,25}$/, 'رقم حساب الإعلانات أرقام بس (من غير act_)'));
export const brandAdsSchema = z.object({
  meta: z.object({
    adAccountIds: z.array(accountId).max(10),
    pixelId: z.union([z.string().trim().regex(/^\d{5,25}$/, 'رقم البيكسل أرقام بس'), z.literal('')]),
  }).strict(),
  events: z.object(Object.fromEntries(AD_EVENT_KEYS.map(k => [k, eventSchema])) as Record<AdEventKey, typeof eventSchema>).strict(),
  /** Hours a moderator has to mark a lead before the AI decides (owner: 48). */
  aiDecidesAfterHours: z.number().int().min(1).max(720),
}).strict();
export type BrandAds = z.infer<typeof brandAdsSchema>;

export const DEFAULT_BRAND_ADS: BrandAds = {
  meta: { adAccountIds: [], pixelId: '' },
  events: {
    firstAdMessage: { send: false, name: 'Contact' },
    qualifiedLead: { send: true, name: 'Lead' },
    // Owner decision (Oct-11): unqualified leads are not sent to Meta — reports + exclusion audience only.
    unqualifiedLead: { send: false, name: 'UnqualifiedLead' },
    purchase: { send: true, name: 'Purchase' },
    subscribe: { send: false, name: 'Subscribe' },
  },
  aiDecidesAfterHours: 48,
};

/** Stored (possibly partial or old-shaped) settings → a complete object; never throws. */
export function normalizeBrandAds(raw: unknown): BrandAds {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<BrandAds> & { meta?: Partial<BrandAds['meta']>; events?: Partial<BrandAds['events']> };
  const ids = Array.isArray(r.meta?.adAccountIds) ? r.meta!.adAccountIds.map(String).map(v => v.replace(/^act_/i, '')).filter(v => /^\d{5,25}$/.test(v)) : [];
  const pixel = typeof r.meta?.pixelId === 'string' && /^\d{5,25}$/.test(r.meta.pixelId) ? r.meta.pixelId : '';
  const events = Object.fromEntries(AD_EVENT_KEYS.map(k => {
    const e = r.events?.[k];
    const ok = e && typeof e.send === 'boolean' && typeof e.name === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(e.name);
    return [k, ok ? { send: e.send, name: e.name } : DEFAULT_BRAND_ADS.events[k]];
  })) as BrandAds['events'];
  const hours = Number.isInteger(r.aiDecidesAfterHours) && r.aiDecidesAfterHours! >= 1 && r.aiDecidesAfterHours! <= 720 ? r.aiDecidesAfterHours! : DEFAULT_BRAND_ADS.aiDecidesAfterHours;
  return { meta: { adAccountIds: [...new Set(ids)].slice(0, 10), pixelId: pixel }, events, aiDecidesAfterHours: hours };
}

/** What the settings screen may know about the token: whether one is saved, its last 4 characters, when. */
export interface TokenStatus { set: boolean; last4: string | null; updatedAt: string | null }
export const tokenSchema = z.string().trim().min(20, 'التوكن قصير — انسخه كامل').max(1000).regex(/^[A-Za-z0-9_\-|.]+$/, 'التوكن فيه حروف غريبة — انسخه من غير مسافات');
