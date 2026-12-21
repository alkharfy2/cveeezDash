import './sanad-test-guard';
import assert from 'node:assert/strict';
import { DEFAULT_SANAD_PLANS, parseSanadPlansConfig, priceTextAr, paymentInstructionsTextAr, validatePlansUpdate } from '../sanad/plans/config';
import { appendFreePeriod, applyPaidPeriod, DAY_MS, expiryDecision, guarantee2Due, guarantee2DueAt, guaranteeExtensionsUsed, guaranteePeriod } from '../sanad/plans/subscription';
import { guaranteeTypeFor } from '../sanad/plans/types';

const config = () => structuredClone(DEFAULT_SANAD_PLANS);
const plan = DEFAULT_SANAD_PLANS.plans[0];
const paid = (patch: Partial<Parameters<typeof applyPaidPeriod>[1]> = {}) => ({
  activationId: 'activation1', plan, priceEgp: plan.priceEgp, kind: 'new' as const, nowMs: 1000,
  by: 'staff', test: false, target: 30, ...patch,
});
assert.deepEqual(parseSanadPlansConfig(config()), { ok: true, config: config() });
// Free-preview defaults keep old stored plans documents backward compatible.
const { freePreview: _preview, ...legacyConfig } = config();
assert.deepEqual(parseSanadPlansConfig(legacyConfig), { ok: true, config: config() });
const { paymentInstructionsAr: _instructions, ...oldPaymentConfig } = config();
assert.deepEqual(parseSanadPlansConfig(oldPaymentConfig), { ok: true, config: config() });
for (const invalid of [null, 123, true, 'a'.repeat(2001)]) assert.equal(parseSanadPlansConfig({ ...config(), paymentInstructionsAr: invalid }).ok, false);
const instructions = parseSanadPlansConfig({ ...config(), paymentInstructionsAr: '  حوّل على وسيلة الدفع المحددة\nواحتفظ بالإيصال  ' });
assert(instructions.ok); assert.equal(instructions.config.paymentInstructionsAr, 'حوّل على وسيلة الدفع المحددة\nواحتفظ بالإيصال');
assert.equal(paymentInstructionsTextAr(config(), 'engineering'), null);
assert.equal(paymentInstructionsTextAr(instructions.config, null), null);
assert.equal(paymentInstructionsTextAr(instructions.config, 'accounting'), null);
assert.equal(paymentInstructionsTextAr(instructions.config, 'engineering'), priceTextAr(config(), 'engineering') + '\n\nطريقة الدفع 👇\nحوّل على وسيلة الدفع المحددة\nواحتفظ بالإيصال\n\nبعد التحويل ابعت صورة الإيصال هنا عشان الفريق يراجع الدفع ويفعّل اشتراكك.');
assert.deepEqual(config().freePreview, {
  maxExtractionAttempts: 2, maxReplacementUploads: 1, llmMonthlyMicroUsd: 10_000_000, jsearchMonthlyRequests: 60,
});
for (const [key, min, max] of [
  ['maxExtractionAttempts', 1, 20], ['maxReplacementUploads', 0, 20],
  ['llmMonthlyMicroUsd', 0, 30_000_000], ['jsearchMonthlyRequests', 0, 200],
] as const) {
  for (const value of [min - 1, max + 1, 1.5, '2', null, NaN, Infinity]) {
    const c = config(); Object.assign(c.freePreview, { [key]: value });
    assert.equal(parseSanadPlansConfig(c).ok, false, `freePreview.${key}=${value}`);
  }
  for (const value of [min, max]) {
    const c = config(); c.freePreview[key] = value;
    assert.equal(parseSanadPlansConfig(c).ok, true, `freePreview.${key}=${value}`);
  }
}
for (const [key, values] of Object.entries({
  id: ['sanad_', 'wrong', 'sanad_UPPER', 'sanad_' + 'a'.repeat(41)], priceEgp: [0, -1, 100001, 1.5, '990', undefined],
  durationDays: [0, 91, 1.1, '30'], labelAr: ['', ' ', 'a'.repeat(61)], track: ['medical'], returning: ['true'], active: [1],
})) {
  for (const value of values) {
    const c = config(); Object.assign(c.plans[0], { [key]: value });
    assert.equal(parseSanadPlansConfig(c).ok, false, `${key}=${value}`);
  }
}
for (const edit of [
  (c: ReturnType<typeof config>) => { c.plans.push(c.plans[0]); },
  (c: ReturnType<typeof config>) => { c.plans = []; },
  (c: ReturnType<typeof config>) => { c.seats.accounting = -1; },
  (c: ReturnType<typeof config>) => { c.guarantee.target.accounting = 501; },
  (c: ReturnType<typeof config>) => { c.guarantee.extendStepDays = 31; },
  (c: ReturnType<typeof config>) => { c.guarantee.guarantee2ApprovedSends = 0; },
]) { const c = config(); edit(c); assert.equal(parseSanadPlansConfig(c).ok, false); }
for (const raw of [null, {}, undefined, 2, 'plans']) assert.equal(parseSanadPlansConfig(raw).ok, false);
const stripped = parseSanadPlansConfig({ ...config(), injected: true,
  plans: config().plans.map(p => ({ ...p, labelAr: ` ${p.labelAr} `, injected: true })) });
assert(stripped.ok); assert.deepEqual(stripped.config, config());
const removed = config(); removed.plans.pop(); assert.equal(validatePlansUpdate(config(), removed).length, 1);
const retracked = config(); retracked.plans[0].track = 'accounting'; assert.equal(validatePlansUpdate(config(), retracked).length, 1);
const archived = config(); archived.plans[0].active = false; assert.deepEqual(validatePlansUpdate(config(), archived), []);
assert.equal(priceTextAr(config(), 'accounting'), null);
const eng = priceTextAr(config(), 'engineering'); assert(eng); assert(eng.startsWith('سعر الاشتراك في سند 👇\n• سند مهندسين'));
assert(!eng.includes('مهندسين – 30 يوم'), 'duration only appears once per plan');
assert(eng.includes('990 جنيه لمدة 30 يوم')); assert(eng.indexOf('990') < eng.indexOf('750'));
assert.equal(priceTextAr(config(), null), eng);
const all = config(); all.plans[2].priceEgp = 111; assert(priceTextAr(all, null)!.includes('111 جنيه'));
const grouped = structuredClone(all); grouped.plans[2].priceEgp = 990;
assert(priceTextAr(grouped, null)!.includes('سند مهندسين، محاسبين — 990 جنيه لمدة 30 يوم'));
assert.equal(priceTextAr(grouped, null)!.match(/990 جنيه/g)?.length, 1);
assert(!priceTextAr(all, 'engineering')!.includes('محاسبين'));
all.plans.forEach(p => { p.active = false; }); assert.equal(priceTextAr(all, null), null);

const first = applyPaidPeriod(null, paid());
assert.equal(first.endsAtMs, 1000 + 30 * DAY_MS); assert.equal(first.periods[0].guarantee?.type, 'email_sends');
assert.deepEqual(applyPaidPeriod(first, paid()), first);
const second = applyPaidPeriod(first, paid({ activationId: 'activation2', kind: 'renewal', nowMs: 2000 }));
assert.equal(second.periods[1].startMs, first.endsAtMs); assert.equal(second.endsAtMs, first.endsAtMs! + 30 * DAY_MS);
assert.equal(first.periods.length, 1, 'pure helpers do not mutate');
const overdueAt = first.endsAtMs! + 5 * DAY_MS;
const overdue = applyPaidPeriod(first, paid({ activationId: 'late', kind: 'renewal', nowMs: overdueAt }));
assert.equal(overdue.periods[1].startMs, overdueAt, 'an overdue renewal starts now, never in the past');
assert.throws(() => applyPaidPeriod(first, paid({ activationId: 'x', kind: 'renewal', plan: DEFAULT_SANAD_PLANS.plans[2] })), /invalid_renewal/);
const lapsed = { ...first, status: 'expired' as const };
assert.throws(() => applyPaidPeriod(lapsed, paid({ activationId: 'x', kind: 'renewal' })), /invalid_renewal/);
const restarted = applyPaidPeriod(lapsed, paid({ activationId: 'x', nowMs: first.endsAtMs! + DAY_MS }));
assert.equal(restarted.periods[1].startMs, first.endsAtMs! + DAY_MS);
const extended = appendFreePeriod(first, { kind: 'extension_manual', days: 7, by: 'ops', nowMs: 3000, reasonAr: 'تمديد' });
assert.equal(extended.endsAtMs, first.endsAtMs! + 7 * DAY_MS); assert.equal(extended.periods[1].guarantee, null);
const lateFree = appendFreePeriod(first, { kind: 'extension_manual', days: 7, by: 'synthetic-ops', nowMs: first.endsAtMs! + 10 * DAY_MS });
assert.equal(lateFree.periods.at(-1)!.startMs, first.endsAtMs! + 10 * DAY_MS);
assert.equal(lateFree.endsAtMs, first.endsAtMs! + 17 * DAY_MS);
assert.equal(guaranteePeriod(extended, first.endsAtMs! + 1), extended.periods[0]);
assert.equal(guaranteePeriod(first, 999), null); assert.equal(guaranteePeriod(second, second.periods[1].startMs), second.periods[1]);
assert.throws(() => appendFreePeriod(first, { kind: 'extension_manual', days: 0, by: 's', nowMs: 1 }), /invalid_days/);
assert.throws(() => appendFreePeriod(first, { kind: 'extension_manual', days: 1, by: 's', nowMs: 1, reasonAr: 'x'.repeat(201) }), /invalid_reason/);
assert.throws(() => applyPaidPeriod({ ...first, periods: Array(60).fill(first.periods[0]) }, paid({ activationId: 'overflow' })), /period_limit/);
for (const track of ['engineering', 'accounting'] as const) {
  assert.equal(guaranteeTypeFor(track), track === 'engineering' ? 'email_sends' : 'kits_or_sends');
  const p = applyPaidPeriod(null, paid({ plan: { ...plan, track } }));
  assert.equal(expiryDecision(p, config()), 'extend_guarantee');
  p.periods[0].guarantee!.count = 30; assert.equal(expiryDecision(p, config()), 'expire');
  p.periods[0].guarantee!.approvedSends = 14; assert.equal(guarantee2Due(p.periods[0], config()), false);
  p.periods[0].guarantee!.approvedSends++; assert.equal(guarantee2Due(p.periods[0], config()), true);
  p.periods[0].guarantee!.interviewReported = true; assert.equal(guarantee2Due(p.periods[0], config()), false);
}
const test = applyPaidPeriod(null, paid({ test: true }));
assert.equal(test.periods[0].guarantee, null); assert.equal(expiryDecision(test, config()), 'expire');
// --- Audit B1: the guarantee extension cap ---------------------------------------------
// Legacy stored configs without maxExtensions gain the default cap; out-of-range values are rejected.
const { guarantee: _g, ...noGuarantee } = config();
const legacyGuarantee = parseSanadPlansConfig({ ...noGuarantee, guarantee: { target: { engineering: 30, accounting: 30 }, extendStepDays: 7, guarantee2ApprovedSends: 15 } });
assert(legacyGuarantee.ok); assert.equal(legacyGuarantee.config.guarantee.maxExtensions, DEFAULT_SANAD_PLANS.guarantee.maxExtensions);
for (const bad of [-1, 53, 1.5]) { const c = config(); c.guarantee.maxExtensions = bad; assert.equal(parseSanadPlansConfig(c).ok, false, `maxExtensions=${bad}`); }
assert.equal(guaranteeExtensionsUsed(first), 0);
const legacyExtended = structuredClone(first); legacyExtended.flags = { guaranteeExtended: true };
assert.equal(guaranteeExtensionsUsed(legacyExtended), 1, 'the legacy boolean marker counts as one extension');
const capped = structuredClone(first); capped.flags = { guaranteeExtended: true, guaranteeExtensions: config().guarantee.maxExtensions };
assert.equal(expiryDecision(capped, config()), 'expire', 'at the extension cap the subscription must finally expire');
const almostCapped = structuredClone(first); almostCapped.flags = { guaranteeExtensions: config().guarantee.maxExtensions - 1 };
assert.equal(expiryDecision(almostCapped, config()), 'extend_guarantee', 'one extension remains below the cap');
const fullLedger = structuredClone(first); fullLedger.periods = Array(60).fill(first.periods[0]);
assert.equal(expiryDecision(fullLedger, config()), 'expire', 'a full period ledger expires instead of throwing period_limit forever');
const zeroCap = config(); zeroCap.guarantee.maxExtensions = 0;
assert.equal(expiryDecision(first, zeroCap), 'expire', 'a zero cap disables automatic guarantee extensions');
// --- Audit B12: guarantee-2 is only raised by events inside the paid period itself ------------
{
  const period = structuredClone(first.periods[0]);
  period.guarantee!.approvedSends = config().guarantee.guarantee2ApprovedSends;
  assert.equal(guarantee2Due(period, config()), true);
  assert.equal(guarantee2DueAt(period, config(), period.endMs - 1), true, 'an in-period event may raise guarantee-2');
  assert.equal(guarantee2DueAt(period, config(), period.endMs), false, 'an event in the guarantee-extension window must not stack guarantee-2');
  assert.equal(guarantee2DueAt(period, config(), period.endMs + 7 * DAY_MS), false);
}
console.log('✓ plans validation, archive rules, Arabic prices, periods and guarantees');
