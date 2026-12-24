import { SANAD_TRACK_IDS, SANAD_TRACK_PLAN_PREFIX, type SanadTrack } from '../tracks';

export type { SanadTrack };
export interface SanadPlan {
  id: string; track: SanadTrack; labelAr: string; priceEgp: number | null;
  durationDays: number; returning: boolean; active: boolean;
  /** DECISIONS #122: a one-time trial for a customer with no paid Sanad period yet. Its days start with the first job
   * list, and it promises `jobs` listed jobs or up to `maxExtensions` free extensions. */
  trial?: { jobs: number; maxExtensions: number };
}
export const PAYMENT_METHOD_IDS = ['vodafone_cash', 'instapay', 'card', 'bank'] as const;
export type PaymentMethodId = (typeof PAYMENT_METHOD_IDS)[number];
/** One way to pay (#140). `labelAr` is a line of the numbered list; `textAr` goes out alone once they pick it, with `{amount}` replaced by the price of what they chose. */
export interface PaymentMethod { id: PaymentMethodId; labelAr: string; textAr: string }
export interface FreePreviewLimits {
  maxExtractionAttempts: number; maxReplacementUploads: number;
  llmMonthlyMicroUsd: number; jsearchMonthlyRequests: number;
}
export const DEFAULT_FREE_PREVIEW_LIMITS: FreePreviewLimits = {
  maxExtractionAttempts: 2, maxReplacementUploads: 1,
  llmMonthlyMicroUsd: 10_000_000, jsearchMonthlyRequests: 60,
};
export interface SanadPlansConfig {
  /** One text with every account, sent when `paymentMethods` is empty. */
  paymentInstructionsAr: string;
  paymentMethods: PaymentMethod[];
  freePreview: FreePreviewLimits;
  version: 1; plans: SanadPlan[]; seats: Record<SanadTrack, number | null>;
  guarantee: { target: Record<SanadTrack, number>; extendStepDays: number; guarantee2ApprovedSends: number;
    /** Hard cap on automatic guarantee extensions per paid period (audit B1). The DEFAULT value is a
     * conservative placeholder that still needs the owner's explicit approval — see DECISIONS.md. */
    maxExtensions: number };
  updatedBy: string | null; updatedAtMs: number | null;
}
export type GuaranteeType = 'email_sends' | 'kits_or_sends' | 'listed_jobs';
export function guaranteeTypeFor(track: SanadTrack): GuaranteeType {
  return track === 'engineering' ? 'email_sends' : 'kits_or_sends';
}
/** Same value for every track (defaults for seats and guarantee targets). */
export function tracksRecord<T>(value: T): Record<SanadTrack, T> {
  return Object.fromEntries(SANAD_TRACK_IDS.map(track => [track, value])) as Record<SanadTrack, T>;
}
/** Plan names of every track after the first two. */
export const TRACK_PLAN_LABEL_AR: Record<Exclude<SanadTrack, 'engineering' | 'accounting'>, string> = {
  sales: 'مبيعات', customer_service: 'خدمة عملاء', tech: 'تكنولوجيا', marketing: 'تسويق', hr_admin: 'موارد بشرية وإدارة', supply_chain: 'مشتريات ومخازن',
  security: 'أمن وحراسة', driving: 'سواقة وتوصيل', hospitality: 'مطاعم وفنادق', services: 'نظافة وبوفيه', trades: 'فنيين وعمال إنتاج',
};
const NEW_TRACK_PLANS: SanadPlan[] = (Object.keys(TRACK_PLAN_LABEL_AR) as (keyof typeof TRACK_PLAN_LABEL_AR)[])
  .map(track => [track, SANAD_TRACK_PLAN_PREFIX[track], TRACK_PLAN_LABEL_AR[track]] as const).flatMap(([track, prefix, label]) => [
  { id: `${prefix}30d`, track, labelAr: `سند ${label} – 30 يوم`, priceEgp: null, durationDays: 30, returning: false, active: true },
  { id: `${prefix}30d_returning`, track, labelAr: `سند ${label} – تجديد أو عميل سابق`, priceEgp: null, durationDays: 30, returning: true, active: true },
]);
export const DEFAULT_SANAD_PLANS: SanadPlansConfig = {
  version: 1,
  paymentInstructionsAr: '',
  paymentMethods: [],
  freePreview: { ...DEFAULT_FREE_PREVIEW_LIMITS },
  plans: [
    { id: 'sanad_eng_30d', track: 'engineering', labelAr: 'سند مهندسين – 30 يوم', priceEgp: 990, durationDays: 30, returning: false, active: true },
    { id: 'sanad_eng_30d_returning', track: 'engineering', labelAr: 'سند مهندسين – تجديد أو عميل سابق', priceEgp: 750, durationDays: 30, returning: true, active: true },
    { id: 'sanad_acc_30d', track: 'accounting', labelAr: 'سند محاسبين – 30 يوم', priceEgp: null, durationDays: 30, returning: false, active: true },
    { id: 'sanad_acc_30d_returning', track: 'accounting', labelAr: 'سند محاسبين – تجديد أو عميل سابق', priceEgp: null, durationDays: 30, returning: true, active: true },
    // Owner pricing decision 2026-12-01 (DECISIONS #79, audit B2): founders cohort (first 50) at
    // 490 EGP for the first month, and the 3-month bundle at 1,990 EGP. These structures are
    // INACTIVE on purpose: activating them — and any founders-eligibility gate (the 50-customer
    // cohort cap is not the per-track seats rule) — needs the owner's explicit go-ahead.
    { id: 'sanad_eng_30d_founders', track: 'engineering', labelAr: 'سند مهندسين – فوج المؤسسين (الشهر الأول)', priceEgp: 490, durationDays: 30, returning: false, active: false },
    { id: 'sanad_eng_90d', track: 'engineering', labelAr: 'سند مهندسين – باقة 3 شهور', priceEgp: 1990, durationDays: 90, returning: false, active: false },
    // Dec 17, 2026 tracks: same price as accounting (owner 4-ب). A stored config without them gets them
    // priced from its accounting plans on read (config.ts withInheritedPlans); here they mirror the default
    // accounting plans above, which are unpriced.
    ...NEW_TRACK_PLANS,
  ],
  seats: tracksRecord(20),
  guarantee: { target: tracksRecord(30), extendStepDays: 7, guarantee2ApprovedSends: 15, maxExtensions: 2 }, // DECISIONS #88
  updatedBy: null, updatedAtMs: null,
};

export interface Period {
  activationId: string | null; planId: string | null; priceEgp: number | null; startMs: number; endMs: number;
  kind: 'new' | 'renewal' | 'extension_guarantee' | 'extension_manual' | 'guarantee2'; by: string; reasonAr?: string;
  guarantee: { type: GuaranteeType; target: number; count: number; approvedSends: number; interviewReported: boolean;
    /** Trial only: overrides the config's cap for this period. */
    maxExtensions?: number } | null;
  /** Trial only: the days this period gets from the first job list; endMs is provisional until it is sent. */
  daysFromFirstList?: number;
  /** Staff ended the subscription before endMs; endMs stays as the contractual date for audit. */
  endedAtMs?: number;
}
export interface Subscription {
  convId: string; transport: 'gateway' | 'sim'; gatewayConversationId: string | null; session: string | null;
  sim: { staffUid: string; label: string } | null;
  status: 'none' | 'active' | 'expired' | 'ended'; test: boolean; track: SanadTrack | null; planId: string | null;
  startedAtMs: number | null; endsAtMs: number | null; expiredAtMs: number | null; seatHeld: boolean;
  pendingActivationId: string | null;
  /** Only a reserved/approved activation fences expiry; an unanswered request does not. */
  pendingActivationAwaiting?: boolean;
  activationNotice?: 'approval_lapsed' | null;
  expiryTurnPending: boolean; periods: Period[];
  flags: { guaranteeExtended?: boolean; /** Count of automatic guarantee extensions already granted (audit B1). */
    guaranteeExtensions?: number; guarantee2?: 'due' | 'granted'; endedBy?: string };
  createdAtMs: number; updatedAtMs: number;
}
export type SanadSubscription = Subscription;
