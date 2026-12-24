/**
 * Sanad's tracks: the specialty families it serves. A track is the unit of price, seats and guarantee,
 * and a customer belongs to exactly one (their roles all come from it).
 *
 * Engineering and accounting are the original v1 tracks (Nov 2026). The six others were added on
 * Dec 17, 2026 from the Egypt jobs-demand research (sales, customer service / call center and accounting
 * lead every job board; tech, marketing, HR/admin and supply chain complete the top 30).
 * The last five were added on Dec 24, 2026: the campaign's customers asked for these by name (DECISIONS #146).
 *
 * Pure module with no imports: client pages read the labels too.
 */
export const SANAD_TRACK_IDS = [
  'engineering', 'accounting', 'sales', 'customer_service', 'tech', 'marketing', 'hr_admin', 'supply_chain',
  'security', 'driving', 'hospitality', 'services', 'trades',
] as const;
export type SanadTrack = (typeof SANAD_TRACK_IDS)[number];

export function isSanadTrack(value: unknown): value is SanadTrack {
  return typeof value === 'string' && (SANAD_TRACK_IDS as readonly string[]).includes(value);
}

/** Who the track serves, as staff read it on the dashboard («باقة مبيعات», «مقاعد خدمة العملاء»). */
export const SANAD_TRACK_LABEL_AR: Record<SanadTrack, string> = {
  engineering: 'مهندسين',
  accounting: 'محاسبين',
  sales: 'مبيعات',
  customer_service: 'خدمة عملاء وكول سنتر',
  tech: 'تكنولوجيا وبرمجة',
  marketing: 'تسويق وتصميم',
  hr_admin: 'موارد بشرية وإدارة',
  supply_chain: 'مشتريات ومخازن ولوجستيات',
  security: 'أمن وحراسة',
  driving: 'سواقة وتوصيل',
  hospitality: 'مطاعم وفنادق وكاشير',
  services: 'نظافة وبوفيه',
  trades: 'فنيين وعمال إنتاج',
};

/** New plan ids start with the track's prefix (plan ids never change track). */
export const SANAD_TRACK_PLAN_PREFIX: Record<SanadTrack, string> = {
  engineering: 'sanad_eng_',
  accounting: 'sanad_acc_',
  sales: 'sanad_sales_',
  customer_service: 'sanad_cs_',
  tech: 'sanad_tech_',
  marketing: 'sanad_mkt_',
  hr_admin: 'sanad_hr_',
  supply_chain: 'sanad_scm_',
  security: 'sanad_sec_',
  driving: 'sanad_drv_',
  hospitality: 'sanad_hsp_',
  services: 'sanad_srv_',
  trades: 'sanad_trd_',
};
