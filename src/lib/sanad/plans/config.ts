import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { sanadLog } from '../redact';
import { DEFAULT_SANAD_PLANS, DEFAULT_FREE_PREVIEW_LIMITS, PAYMENT_METHOD_IDS, TRACK_PLAN_LABEL_AR, type PaymentMethod, type SanadPlansConfig, type SanadTrack } from './types';
import { isSanadTrack, SANAD_TRACK_IDS, SANAD_TRACK_PLAN_PREFIX } from '../tracks';
export { DEFAULT_SANAD_PLANS } from './types';

const integer = (min: number, max: number) => z.number().int().min(min).max(max);
/** Engineering and accounting were required from v1; a stored document written before the Dec 17, 2026 tracks
 * has no key for them, so a missing one takes the default instead of invalidating the config (and sales). */
const tracks = <T extends z.ZodTypeAny>(value: T, fallback: Record<SanadTrack, z.infer<T>>) => z.object(
  Object.fromEntries(SANAD_TRACK_IDS.map(track => [track,
    track === 'engineering' || track === 'accounting' ? value : value.default(fallback[track])])) as Record<SanadTrack, T>);
const schema = z.object({
  version: z.literal(1),
  paymentInstructionsAr: z.string().trim().max(2000).default(''),
  paymentMethods: z.array(z.object({ id: z.enum(PAYMENT_METHOD_IDS), labelAr: z.string().trim().min(1).max(40),
    textAr: z.string().trim().min(10).max(600).refine(text => text.includes('{amount}'), 'the text must contain {amount}') }))
    .max(PAYMENT_METHOD_IDS.length).refine(methods => new Set(methods.map(m => m.id)).size === methods.length, 'duplicate payment methods').default([]),
  freePreview: z.object({
    maxExtractionAttempts: integer(1, 20).default(DEFAULT_FREE_PREVIEW_LIMITS.maxExtractionAttempts),
    maxReplacementUploads: integer(0, 20).default(DEFAULT_FREE_PREVIEW_LIMITS.maxReplacementUploads),
    llmMonthlyMicroUsd: integer(0, 30_000_000).default(DEFAULT_FREE_PREVIEW_LIMITS.llmMonthlyMicroUsd),
    jsearchMonthlyRequests: integer(0, 200).default(DEFAULT_FREE_PREVIEW_LIMITS.jsearchMonthlyRequests),
  }).default({ ...DEFAULT_FREE_PREVIEW_LIMITS }),
  plans: z.array(z.object({ id: z.string().regex(/^sanad_[a-z0-9_]{1,40}$/),
    track: z.enum(SANAD_TRACK_IDS), labelAr: z.string().trim().min(1).max(60),
    priceEgp: integer(1, 100000).nullable(), durationDays: integer(1, 90), returning: z.boolean(), active: z.boolean(),
    trial: z.object({ jobs: integer(1, 100), maxExtensions: integer(0, 10) }).optional(),
  }).refine(p => !(p.trial && p.returning), 'a trial cannot be a returning plan')).min(1).max(80).refine(plans => new Set(plans.map(p => p.id)).size === plans.length, 'duplicate plan ids'),
  seats: tracks(integer(0, 10000).nullable(), DEFAULT_SANAD_PLANS.seats),
  guarantee: z.object({ target: tracks(integer(1, 500), DEFAULT_SANAD_PLANS.guarantee.target), extendStepDays: integer(1, 30), guarantee2ApprovedSends: integer(1, 500),
    // Defaulted so plans documents stored before the B1 cap existed stay valid and gain the cap.
    maxExtensions: integer(0, 52).default(DEFAULT_SANAD_PLANS.guarantee.maxExtensions) }),
  updatedBy: z.string().nullable(), updatedAtMs: z.number().finite().nonnegative().nullable(),
});
export type PlansValidation = { ok: true; config: SanadPlansConfig } | { ok: false; errors: string[] };
/** Owner decision Dec 17, 2026 (DECISIONS #112, 4-ب): the new tracks sell at the accounting price. A track
 * with no plan of its own yet gets its default plans (ids, labels) priced AND switched on/off like the 30-day
 * accounting plan of the same kind (new / returning) — the active priced one first — and the accounting trial,
 * so every field makes the same offer (#146). Once staff save
 * «باقات سند» the plans are stored and stand alone. */
function withInheritedPlans(config: SanadPlansConfig): SanadPlansConfig {
  const missing = SANAD_TRACK_IDS.filter((track): track is keyof typeof TRACK_PLAN_LABEL_AR => track !== 'engineering' && track !== 'accounting'
    && !config.plans.some(p => p.track === track));
  if (!missing.length) return config;
  const accounting = (returning: boolean) => {
    const candidates = config.plans.filter(p => p.track === 'accounting' && p.returning === returning && p.durationDays === 30);
    return candidates.find(p => p.active && p.priceEgp !== null) ?? candidates.find(p => p.active) ?? candidates[0];
  };
  const inherited = DEFAULT_SANAD_PLANS.plans.filter(p => missing.some(track => track === p.track) && !config.plans.some(c => c.id === p.id))
    .map(p => {
      const source = accounting(p.returning);
      return source ? { ...p, priceEgp: source.priceEgp, active: source.active } : { ...p };
    });
  const trials = config.plans.filter(p => p.track === 'accounting' && p.trial && p.active);
  const inheritedTrials = missing.flatMap(track => trials.map(p => ({ ...p, id: `${SANAD_TRACK_PLAN_PREFIX[track]}${p.durationDays}d`, track,
    labelAr: `سند ${TRACK_PLAN_LABEL_AR[track]} – ${daysAr(p.durationDays)} تجربة` }))).filter((p, i, all) => all.findIndex(o => o.id === p.id) === i
    && ![...config.plans, ...inherited].some(o => o.id === p.id));
  return { ...config, plans: [...config.plans, ...inherited, ...inheritedTrials] };
}
/** `inherit: false` returns exactly the stored/submitted plans — what a save writes and validates. */
export function parseSanadPlansConfig(raw: unknown, opts: { inherit?: boolean } = {}): PlansValidation {
  try {
    const parsed = schema.safeParse(raw);
    return parsed.success ? { ok: true, config: opts.inherit === false ? parsed.data : withInheritedPlans(parsed.data) } : {
      ok: false, errors: parsed.error.issues.map(e => `${e.path.join('.')}: ${e.message}`),
    };
  } catch { return { ok: false, errors: ['Invalid plans config'] }; }
}
/** Keep archive/track checks pure as well as enforcing them inside the save transaction. */
export function validatePlansUpdate(before: SanadPlansConfig, after: SanadPlansConfig): string[] {
  return before.plans.flatMap(p => {
    const next = after.plans.find(n => n.id === p.id);
    return !next ? [`Plan ${p.id} cannot be deleted; archive it instead`] : next.track !== p.track ? [`Plan ${p.id} cannot change track`] : [];
  });
}
export async function readSanadPlansWithStatus(db: Firestore, tx?: Transaction): Promise<{ config: SanadPlansConfig; valid: boolean; defaultsUsed: boolean }> {
  const ref = db.doc('sanad_config/plans'), snap = await (tx ? tx.get(ref) : ref.get());
  if (snap.exists) {
    const parsed = parseSanadPlansConfig(snap.data());
    if (parsed.ok) return { config: parsed.config, valid: true, defaultsUsed: false };
    // Do not log customer-controlled config values or validation messages.
    sanadLog.warn('plans', 'Invalid stored plans config; new sales blocked');
    const config = structuredClone(DEFAULT_SANAD_PLANS);
    config.plans.forEach(plan => { plan.active = false; });
    return { config, valid: false, defaultsUsed: false };
  }
  return { config: structuredClone(DEFAULT_SANAD_PLANS), valid: true, defaultsUsed: true };
}
export async function readSanadPlans(db: Firestore, tx?: Transaction): Promise<SanadPlansConfig> {
  return (await readSanadPlansWithStatus(db, tx)).config;
}
/** Keep the actual corrupt document for repair audit, with an explicit bound for oversized input. */
export function boundedPlansAuditBefore(raw: unknown): unknown {
  const json = JSON.stringify(raw ?? null);
  return Buffer.byteLength(json, 'utf8') <= 32_768 ? raw
    : { truncated: true, originalBytes: Buffer.byteLength(json, 'utf8'), jsonPrefix: json.slice(0, 8_000) };
}
export async function saveSanadPlans(db: Firestore, input: unknown, opts: { by: string; nowMs: number }): Promise<PlansValidation> {
  // The input is written as-is: inheriting here would let an old dashboard tab (loaded before the new tracks)
  // silently re-add them at the accounting price over a price staff set, or revive an archived plan. Instead the
  // check below compares it with the INHERITED previous config, so omitting those plans is refused.
  const parsed = parseSanadPlansConfig(input, { inherit: false });
  if (!parsed.ok) return parsed;
  if (!opts.by.trim() || !Number.isFinite(opts.nowMs) || opts.nowMs < 0) return { ok: false, errors: ['Invalid update metadata'] };
  const after = { ...parsed.config, updatedBy: opts.by, updatedAtMs: opts.nowMs };
  const audit = db.collection('sanad_config_audit').doc();
  return db.runTransaction(async tx => {
    const snap = await tx.get(db.doc('sanad_config/plans'));
    const raw = snap.exists ? snap.data()! : null;
    // A dashboard tab opened before the payment methods existed sends none: that is no order to delete them.
    if (raw?.paymentMethods && !(input && typeof input === 'object' && 'paymentMethods' in input)) {
      const kept = schema.shape.paymentMethods.safeParse(raw.paymentMethods);
      if (kept.success) after.paymentMethods = kept.data;
    }
    const previous = raw === null ? { ok: true as const, config: DEFAULT_SANAD_PLANS } : parseSanadPlansConfig(raw);
    // Preserve recoverable plan identities even while repairing another corrupt field.
    const plans = previous.ok ? previous.config.plans : (Array.isArray(raw?.plans) ? raw.plans : [])
      .filter((p: unknown): p is SanadPlansConfig['plans'][number] => !!p && typeof p === 'object'
        && typeof (p as { id?: unknown }).id === 'string' && /^sanad_[a-z0-9_]{1,40}$/.test((p as { id: string }).id)
        && isSanadTrack((p as { track: unknown }).track));
    const errors = validatePlansUpdate({ ...DEFAULT_SANAD_PLANS, plans }, after);
    const before = boundedPlansAuditBefore(raw);
    if (errors.length) return { ok: false, errors };
    tx.set(db.doc('sanad_config/plans'), after);
    tx.create(audit, { doc: 'plans', by: opts.by, atMs: opts.nowMs, before, after });
    return { ok: true, config: after };
  });
}
const sellable = (config: SanadPlansConfig, track: SanadTrack | null, subscribedBefore: boolean) => config.plans.filter(p =>
  p.active && p.priceEgp !== null && (track === null || p.track === track) && !(p.trial && subscribedBefore));
const daysAr = (days: number) => days === 7 ? 'أسبوع' : days > 2 && days < 11 ? `${days} أيام` : `${days} يوم`;
/** The two offers a first-time customer chooses between, in the owner's own numbers. */
export interface OfferTerms {
  trial: { durationAr: string; priceEgp: number;
    /** Fewer suitable jobs than this adds `extensionAr` for free; null when the trial has no extension. */
    guarantee: { jobs: number; extensionAr: string } | null };
  /** The plan bought without a trial, or null when the field has none or several prices. */
  month: { durationAr: string; priceEgp: number } | null;
}
/** Null when no trial is sold — or its terms differ by track, so there is no single offer to say. */
export function offerTerms(config: SanadPlansConfig, track: SanadTrack | null): OfferTerms | null {
  const single = <T>(values: T[]): T | null => new Set(values.map(value => JSON.stringify(value))).size === 1 ? values[0] : null;
  const plans = sellable(config, track, false);
  const trial = single(plans.flatMap(p => p.trial ? [{ durationAr: daysAr(p.durationDays), priceEgp: p.priceEgp!,
    guarantee: p.trial.maxExtensions ? { jobs: p.trial.jobs, extensionAr: daysAr(config.guarantee.extendStepDays) } : null }] : []));
  return trial && { trial, month: single(plans.filter(p => !p.trial && !p.returning)
    .map(p => ({ durationAr: p.durationDays === 30 ? 'شهر' : daysAr(p.durationDays), priceEgp: p.priceEgp! }))) };
}
function trialTermsAr(plans: SanadPlansConfig['plans'], extendDays: number): string | null {
  const terms = new Set(plans.flatMap(p => p.trial ? [`${daysAr(p.durationDays)} التجربة بيبدأ من أول قايمة وظايف توصلك.`
    + (p.trial.maxExtensions ? ` ولو بعتنالك فيه أقل من ${p.trial.jobs} وظايف مناسبة، بنمدّه ${daysAr(extendDays)} كمان مجانًا.` : '')] : []));
  return terms.size === 1 ? [...terms][0] : null;
}
export function priceTextAr(config: SanadPlansConfig, track: SanadTrack | null, subscribedBefore = false): string | null {
  const plans = sellable(config, track, subscribedBefore)
    .sort((a, b) => Number(a.returning) - Number(b.returning) || Number(!a.trial) - Number(!b.trial));
  // When no field is known, combine identical standard offers. Preserve custom terms verbatim.
  const groups = new Map<string, { labels: string[]; terms: string }>();
  for (const p of plans) {
    const duration = `${p.durationDays} يوم`;
    const suffix = p.returning ? ' – تجديد أو عميل سابق' : p.trial ? ` – ${daysAr(p.durationDays)} تجربة` : ' – ' + duration;
    const standard = p.labelAr.startsWith('سند ') && p.labelAr.endsWith(suffix);
    const label = standard ? p.labelAr.slice(0, -suffix.length) : p.labelAr;
    const terms = p.trial ? `${daysAr(p.durationDays)} تجربة لأول مرة · ${p.priceEgp} جنيه`
      : (standard && p.returning ? 'تجديد أو عميل سابق · ' : '') + `${p.priceEgp} جنيه لمدة ${duration}`;
    const key = standard ? terms : p.id;
    const group = groups.get(key) ?? { labels: [], terms };
    group.labels.push(group.labels.length ? label.replace(/^سند /u, '') : label);
    groups.set(key, group);
  }
  // Every track at one price needs no list of names.
  const lines = [...groups.values()].map(group =>
    `• ${group.labels.length === SANAD_TRACK_IDS.length ? 'كل التخصصات' : group.labels.join('، ')} — ${group.terms}`);
  const trialTerms = trialTermsAr(plans, config.guarantee.extendStepDays);
  return lines.length ? 'سعر الاشتراك في سند 👇\n' + lines.join('\n') + (trialTerms ? '\n' + trialTerms : '') : null;
}
/** Unknown tracks must never be offered prices from an unrelated track. `headline` = what this customer chose, instead of the whole price list. */
export function paymentInstructionsTextAr(config: SanadPlansConfig, track: SanadTrack | null, subscribedBefore = false, headline: string | null = null): string | null {
  if (!track || !config.paymentInstructionsAr.trim()) return null;
  const price = priceTextAr(config, track, subscribedBefore);
  return price ? `${headline ?? price}\n\nطريقة الدفع 👇\n${config.paymentInstructionsAr.trim()}\n\nبعد التحويل ابعت صورة الإيصال هنا عشان الفريق يراجع الدفع ويفعّل اشتراكك.` : null;
}
/** The ways to pay as a numbered list, and the price list for a customer with no offer of their own. Null: no methods, or no price for this track. */
export function paymentMethodsFor(config: SanadPlansConfig, track: SanadTrack | null, subscribedBefore = false): { methods: PaymentMethod[]; priceAr: string } | null {
  // Before we know their field, only while a first customer pays the same in every field.
  if (!config.paymentMethods.length || !track && (subscribedBefore || !offerTerms(config, null)?.month)) return null;
  const priceAr = priceTextAr(config, track, subscribedBefore);
  return priceAr ? { methods: config.paymentMethods, priceAr } : null;
}
