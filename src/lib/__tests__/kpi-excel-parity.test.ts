import assert from 'node:assert/strict';
import fixture from './fixtures/kpi-workbook-oct2026.json';
import { KPI_DICTIONARY, compositeQuality, dictionarySchema, type KpiDictionary } from '../kpi/dictionary';
import { scorecard, type ScorecardInput } from '../kpi/scorecard';
import { payrollV4 } from '../payroll-v4';
import { workingDays } from '../kpi/cycle';

const close = (actual: number, expected: number, reason: string) => assert.ok(Math.abs(actual - expected) <= .01, `${reason}: ${actual} != ${expected}`);
// Pin today's dictionary independently, so extracting constants cannot change behavior.
assert.deepEqual(KPI_DICTIONARY.indicators.map(r => [r.target, r.weight, r.cap]), [
  [30000,25,1.2], [2,10,1.2], [5,10,1.4], [40,5,1], [15,5,1.2], [80,10,1], [300,10,1],
  [.3,5,1.2], [1,5,1], [4,4,1], [85,4,1], [35,3,1], [.85,4,1],
]);
assert.equal(KPI_DICTIONARY.baselineDays, 26);
assert.equal(KPI_DICTIONARY.missingInputs, 'normalize');
assert.deepEqual(KPI_DICTIONARY.replyBands, [{ seconds: 80, achievement: 1 }, { seconds: 100, achievement: .75 }, { seconds: 120, achievement: .5 }]);
assert.deepEqual(KPI_DICTIONARY.ratingThresholds, [90,75,60]);
assert.throws(() => dictionarySchema.parse({ ...KPI_DICTIONARY, indicators: KPI_DICTIONARY.indicators.map(r => ({ ...r, weight: 0 })) }));
assert.throws(() => dictionarySchema.parse({ ...KPI_DICTIONARY, ratingThresholds: [60, 75, 90] }));
assert.deepEqual(KPI_DICTIONARY.quality, { delivery: .95, followup: .9, review: 4 });
assert.deepEqual(fixture.weights, KPI_DICTIONARY.indicators.map(r => r.weight));
assert.deepEqual(fixture.caps, KPI_DICTIONARY.indicators.map(r => r.cap));
assert.ok(fixture.formulas.O5.includes('SUMPRODUCT'));
assert.equal(fixture.settings.S_Days, 27);
assert.equal(workingDays('2026-10'), 33, 'ق39: inaugural cycle includes October 1–8');
assert.equal(workingDays('2026-10', ['friday'], '2026-10-08'), 7, 'ق39 + §5.1: normal cycle is 26 days, not inclusive Excel 27');

const workbookDictionary: KpiDictionary = { ...KPI_DICTIONARY, baselineDays: 27, missingInputs: 'zero',
  indicators: KPI_DICTIONARY.indicators.map(r => [1,3,4,5].includes(r.id) ? { ...r, scaling: 'fixed' } : r) };
dictionarySchema.parse(workbookDictionary);
type Raw = typeof fixture.probes[number]['raw'];
function inputs(raw: Raw, pm: number, days = 27): ScorecardInput {
  return { workingDays: days, approvedLeaveDays: 0, absenceDays: 0, pmTargetPerDay: pm as 2 | 4,
    collected: raw.collected, pmCopies: raw.pmCopies, prAgreements: raw.prAgreements, prContacts: raw.prContacts, crossSell: raw.crossSell,
    firstReplyMeanSec: raw.firstReplyMeanSec, activeMinutes: raw.activeMinutes, customers: raw.customers, boughtCustomers: raw.boughtCustomers,
    quality: compositeQuality(raw), courses: raw.courses ?? undefined, english: raw.english ?? undefined, typing: raw.typing ?? undefined, platformTests: raw.platformTests ?? undefined };
}
for (const employee of fixture.employees) {
  assert.match(employee.id, /^E\d+$/);
  assert.ok(Object.values(employee.raw).every(v => v === null), 'Owner workbook rows are empty; do not fabricate populated cached results');
  assert.deepEqual(employee.cached, employee.evaluated, 'Original workbook cached blank outputs match its COUNT guard');
  assert.equal(employee.cached.score, '');
}
const report: Record<string, unknown>[] = [];
for (const probe of fixture.probes) {
  const i = inputs(probe.raw, probe.pmTargetPerDay);
  const zero = scorecard(i, workbookDictionary);
  const normalized = scorecard(i, { ...workbookDictionary, missingInputs: 'normalize' });
  close(i.quality!, Number(probe.output.compositeQuality), `${probe.id}: quality J-column`);
  zero.rows.forEach((row, index) => close(row.achievement ?? 0, Number(probe.output.achievements[index]), `${probe.id}: indicator ${row.id}`));
  close(zero.score!, Number(probe.output.score), `${probe.id}: SUMPRODUCT O-column`);
  assert.equal(zero.rating, probe.output.rating, `${probe.id}: rating`);
  if (zero.applicableWeight < 100) {
    close(normalized.score!, zero.score! * 100 / zero.applicableWeight, 'OWNER decision pending: normalize available weights vs Excel missing=zero');
    assert.notEqual(normalized.score, zero.score);
  } else close(normalized.score!, zero.score!, 'Complete inputs: both policies match');
  const current = scorecard(inputs(probe.raw, probe.pmTargetPerDay, 33));
  for (const id of [1,3,4,5]) close(current.rows[id - 1].target, KPI_DICTIONARY.indicators[id - 1].target * 33 / 26, 'ق39: cycle-scaled sales/PR/cross-sell targets');
  close(current.rows[1].target, probe.pmTargetPerDay * 33, 'ق39: PM days');
  assert.equal(current.targetActive, 9900, 'ق39: 33 active days instead of workbook 8100');
  const payrollInput = { workingDays: 27, collected: i.collected, totalCollected: Math.max(i.collected, 1), adSpend: 0, refunds: 0,
    score: zero.score, lateStartMinutes: probe.raw.lateMinutes, replyDelayMinutes: 0, targetActive: 8100, activeMinutes: i.activeMinutes,
    presentDays: 27, absenceDays: 0, manualNet: 0 };
  const payroll = payrollV4(payrollInput);
  close(Number(payroll.commission), Number(probe.output.payroll.commission), 'ق51: commission equals Excel sales ×3% only when ads/refunds/carries=0');
  assert.equal(payroll.ratingBonus, probe.output.payroll.ratingBonus, 'Rating money matches with equal score');
  assert.equal(payroll.dayValue, 115.38, 'ق41: code 3000/26, Excel base/30=100');
  assert.equal(fixture.settings.S_DayValue, 100, 'Workbook day rate');
  close(payroll.base, 3000 * 27 / 26, 'ق39: base scales with working days');
  const workbookTimeDays = -(Number(probe.output.payroll.lateDeduction) + Number(probe.output.payroll.activeDeduction)) / 100;
  assert.equal(payroll.timeDeductionDays, Math.max(0, Math.min(27, workbookTimeDays)), 'ق40: time deductions capped at present days, absence excluded');
  close(payroll.totalDeduction, Math.round(Math.min(27, workbookTimeDays) * 115.38 * 100) / 100, 'ق41: same block counts, different day rate');
  close(Number(payroll.finalSalary), Math.max(0, Math.round((payroll.base + Number(payroll.commission) + Number(payroll.ratingBonus) - payroll.totalDeduction) * 100) / 100), 'ق39/ق41/ق42: scaled base, day rate, salary floor');
  const advertising = payrollV4({ ...payrollInput, adSpend: 1000, totalCollected: 100000 });
  const adShare = 1000 * i.collected / 100000;
  close(Number(advertising.commission), Math.round(Math.max(0, i.collected - adShare * 1.18) * .03 * 100) / 100, 'ق51: net profit after advertising, overrides ق30');
  if (i.collected > 0) assert.notEqual(advertising.commission, payroll.commission, 'ق51: workbook sales commission deliberately differs');
  report.push({ case: probe.id, Excel: probe.output.score, zero: zero.score, normalize: normalized.score, approved33days: current.score, approvedZero: scorecard(inputs(probe.raw, probe.pmTargetPerDay, 33), { ...KPI_DICTIONARY, missingInputs: 'zero' }).score });
}
const pathological = fixture.probes.at(-1)!;
assert.ok(Number(pathological.output.payroll.finalSalary) < 0, 'Workbook can pay a negative salary');
const hugeRefund = payrollV4({ workingDays: 33, collected: 0, totalCollected: 1, adSpend: 0, refunds: 0, afterPayrollRefunds: 9000,
  score: 100, lateStartMinutes: 0, replyDelayMinutes: 0, targetActive: 9900, activeMinutes: 9900, presentDays: 33, absenceDays: 0, manualNet: 0 });
assert.equal(hugeRefund.finalSalary, 0, 'ق42: salary never below zero');
assert.equal(hugeRefund.unrecoveredCarry, 4892.31, 'ق42: remainder retained');
console.table(report);
console.log('Excel parity: 6 cached blank rows; 6 synthetic formula probes; 13 achievements/quality/SUMPRODUCT/rating matched under workbook targets. Approved differences asserted.');
