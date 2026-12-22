import { guaranteeTypeFor, type Period, type SanadPlan, type SanadPlansConfig, type Subscription } from './types';
export const DAY_MS = 86_400_000;
export const MAX_PERIODS = 60;
/** A trial's days start with its first job list. Until then it stays open this long on top of them, so a customer who
 * never finishes the setup cannot hold a seat for good. */
export const TRIAL_SETUP_DAYS = 7;
export const awaitingFirstList = (sub: Subscription): boolean => sub.periods.some(p => p.daysFromFirstList !== undefined);
export function emptySubscription(input: Pick<Subscription, 'convId' | 'transport' | 'gatewayConversationId' | 'session' | 'sim' | 'test'>,
  nowMs: number): Subscription {
  return { ...input, status: 'none', track: null, planId: null, startedAtMs: null, endsAtMs: null,
    expiredAtMs: null, seatHeld: false, pendingActivationId: null, expiryTurnPending: false, periods: [], flags: {},
    createdAtMs: nowMs, updatedAtMs: nowMs };
}
function canAppend(sub: Subscription): void {
  if (sub.periods.length >= MAX_PERIODS) throw new Error('period_limit');
}
export function applyPaidPeriod(sub: Subscription | null, input: {
  activationId: string; plan: SanadPlan; priceEgp: number | null; kind: 'new' | 'renewal'; nowMs: number;
  by: string; test: boolean; target: number;
}): Subscription {
  const current = sub ?? emptySubscription({ convId: '', transport: 'sim', gatewayConversationId: null, session: null, sim: null, test: input.test }, input.nowMs);
  // A replay never appends the paid period twice, even following a crashed caller.
  if (current.periods.some(p => p.activationId === input.activationId)) return structuredClone(current);
  canAppend(current);
  if (input.kind === 'renewal' && (current.status !== 'active' || current.track !== input.plan.track || current.endsAtMs === null)) throw new Error('invalid_renewal');
  if (current.status === 'active' && current.test !== input.test) throw new Error('test_mode_change');
  // A renewal stacks on the current end — unless that end has already passed (expiry not processed yet), in
  // which case the paid days start now, never in the past.
  const startMs = input.kind === 'renewal' ? Math.max(current.endsAtMs!, input.nowMs) : input.nowMs;
  const trial = input.plan.trial;
  const period: Period = { activationId: input.activationId, planId: input.plan.id, priceEgp: input.priceEgp,
    startMs, endMs: startMs + (input.plan.durationDays + (trial ? TRIAL_SETUP_DAYS : 0)) * DAY_MS, kind: input.kind, by: input.by,
    guarantee: input.test ? null : { type: trial ? 'listed_jobs' : guaranteeTypeFor(input.plan.track), target: trial?.jobs ?? input.target,
      count: 0, approvedSends: 0, interviewReported: false, ...(trial ? { maxExtensions: trial.maxExtensions } : {}) },
    ...(trial ? { daysFromFirstList: input.plan.durationDays } : {}) };
  // A renewal keeps the ops flags (an ungranted guarantee-2 must stay visible); only the extension marker belongs to
  // the period that was extended. A new term after expiry starts clean.
  const { guaranteeExtended: _extended, guaranteeExtensions: _extensions, ...kept } = current.flags;
  return { ...structuredClone(current), status: 'active', test: input.test, track: input.plan.track, planId: input.plan.id,
    startedAtMs: input.kind === 'new' ? startMs : current.startedAtMs, endsAtMs: period.endMs, expiredAtMs: null,
    expiryTurnPending: false, periods: [...structuredClone(current.periods), period],
    flags: input.kind === 'renewal' ? structuredClone(kept) : {}, updatedAtMs: input.nowMs };
}
export function appendFreePeriod(sub: Subscription, input: {
  kind: 'extension_guarantee' | 'extension_manual' | 'guarantee2'; days: number; by: string; reasonAr?: string; nowMs: number;
}): Subscription {
  canAppend(sub);
  if (sub.status !== 'active' || sub.endsAtMs === null) throw new Error('not_active');
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > 90) throw new Error('invalid_days');
  if (input.reasonAr !== undefined && (typeof input.reasonAr !== 'string' || input.reasonAr.length > 200)) throw new Error('invalid_reason');
  const startMs = Math.max(sub.endsAtMs, input.nowMs);
  const endMs = startMs + input.days * DAY_MS;
  return { ...structuredClone(sub), endsAtMs: endMs, updatedAtMs: input.nowMs, periods: [...structuredClone(sub.periods), {
    activationId: null, planId: null, priceEgp: null, startMs, endMs, kind: input.kind, by: input.by,
    ...(input.reasonAr !== undefined ? { reasonAr: input.reasonAr.trim() } : {}), guarantee: null,
  }] };
}
/** The first list went out: the trial's days start now, and what was stacked on its provisional end moves with it. */
export function startOnFirstList(sub: Subscription, atMs: number): Subscription {
  const i = sub.periods.findIndex(p => p.daysFromFirstList !== undefined);
  if (i < 0 || sub.status !== 'active' || sub.endsAtMs === null) return sub;
  const next = structuredClone(sub), { daysFromFirstList, ...trial } = next.periods[i];
  const endMs = atMs + daysFromFirstList! * DAY_MS, shift = endMs - trial.endMs;
  next.periods[i] = { ...trial, startMs: atMs, endMs };
  for (const later of next.periods.slice(i + 1)) { later.startMs += shift; later.endMs += shift; }
  return { ...next, endsAtMs: sub.endsAtMs + shift, updatedAtMs: Math.max(sub.updatedAtMs, atMs) };
}
export function guaranteePeriod(sub: Subscription, atMs: number): Period | null {
  const paid = sub.periods.filter(p => (p.kind === 'new' || p.kind === 'renewal') && p.startMs <= atMs);
  return [...paid].reverse().find(p => atMs < p.endMs) ?? paid[paid.length - 1] ?? null;
}
/** Automatic guarantee extensions already granted for the current paid period (audit B1).
 * Legacy subscriptions only carry the boolean marker, which counts as one extension. */
export function guaranteeExtensionsUsed(sub: Subscription): number {
  if (typeof sub.flags.guaranteeExtensions === 'number' && Number.isFinite(sub.flags.guaranteeExtensions))
    return Math.max(0, Math.floor(sub.flags.guaranteeExtensions));
  return sub.flags.guaranteeExtended ? 1 : 0;
}
/** The cap of the period being served: the trial's own, else the configured one. */
export function extensionCap(sub: Subscription, config: SanadPlansConfig): number {
  return sub.periods.filter(p => p.kind === 'new' || p.kind === 'renewal').at(-1)?.guarantee?.maxExtensions ?? config.guarantee.maxExtensions;
}
export function expiryDecision(sub: Subscription, config: SanadPlansConfig): 'extend_guarantee' | 'expire' {
  const latest = sub.periods.filter(p => p.kind === 'new' || p.kind === 'renewal').at(-1);
  if (sub.test || !latest?.guarantee || latest.guarantee.count >= latest.guarantee.target) return 'expire';
  // B1: the guarantee must never extend forever. Once the configured extension cap is reached — or the
  // period ledger itself is full, so no extension could even be recorded — the subscription expires
  // for real (seat released by the caller) instead of staying active and holding its seat forever.
  if (guaranteeExtensionsUsed(sub) >= extensionCap(sub, config)) return 'expire';
  if (sub.periods.length >= MAX_PERIODS) return 'expire';
  return 'extend_guarantee';
}
export function guarantee2Due(period: Period, config: SanadPlansConfig): boolean {
  return !!period.guarantee && period.guarantee.type !== 'listed_jobs' && period.guarantee.approvedSends >= config.guarantee.guarantee2ApprovedSends && !period.guarantee.interviewReported;
}
/** B12: guarantee-2 may only be raised by an event that happened INSIDE the paid period itself.
 * Events landing in a guarantee-1 extension window fall back to the last paid period in
 * guaranteePeriod(); letting them raise guarantee-2 would stack a second guarantee on top of
 * the extension already being served. Their sends still count toward the period's progress. */
export function guarantee2DueAt(period: Period, config: SanadPlansConfig, atMs: number): boolean {
  return atMs < period.endMs && guarantee2Due(period, config);
}
