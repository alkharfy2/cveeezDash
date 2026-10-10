import assert from 'node:assert/strict';
import { payrollV4, absenceDeductionDays } from '../payroll-v4';
import { scorecard, type ScorecardInput } from '../kpi/scorecard';
import { workingDays } from '../kpi/cycle';
import { computeMonthDeductions } from '../attendance/deductions';
import { DEFAULT_ATTENDANCE_SETTINGS } from '../attendance/settings-types';
import { usesPolicy4 } from '../kpi/policy';
const input = { workingDays: 33, collected: 40000, totalCollected: 400000, adSpend: 10000, refunds: 0, score: 95, lateStartMinutes: 200, replyDelayMinutes: 0, targetActive: 9900, activeMinutes: 9550, presentDays: 33, absenceDays: 0, manualNet: 0 };
const result = payrollV4(input);
assert.equal(workingDays('2026-10'), 33);
assert.equal(result.base, 3807.69);
assert.equal(result.dayValue, 115.38);
assert.equal(result.adShare, 1000);
assert.equal(result.netProfit, 38820);
assert.equal(result.commission, 1164.6);
assert.equal(result.timeDeductionDays, 1);
// Monetary components use the worked example cent-rounding convention.
// §5.3 excludes the overlapping 200 late-start minutes: 350 - 200 = 150,
// so the worked example has one lateness day and zero shortfall days (+115.38).
assert.equal(result.finalSalary, 5156.91);
assert.equal(payrollV4({ ...input, lateStartMinutes: 300, targetActive: 600, activeMinutes: 300 }).timeDeductionDays, 1);
const timeDay = { lateStartMinutes: 300, replyDelayMinutes: 600, targetActive: 900, activeMinutes: 0 };
assert.equal(payrollV4({ ...input, timeDays: [timeDay] }).timeDeductionDays, 1, 'per-day cap');
assert.equal(payrollV4({ ...input, timeDays: [timeDay, { ...timeDay, absent: true }], absenceDays: 1 }).timeDeductionDays, 1, 'absent day excluded');
assert.equal(payrollV4({ ...input, timeDays: [{ ...timeDay, absent: true }], absenceDays: 1 }).absenceDeductionDays, 2);
assert.equal(payrollV4({ ...input, timeDays: [{ ...timeDay, lateStartMinutes: 300, replyDelayMinutes: 0, targetActive: 600, activeMinutes: 300 }, { ...timeDay, lateStartMinutes: 0, replyDelayMinutes: 0, targetActive: 300, activeMinutes: 600 }] }).timeDeductionDays, 1, 'extra activity on another day cannot erase deduction');
// Lateness accumulates over the cycle: 10 days x 20 late minutes = 200 -> one day (not 0 because no single day hit 180).
const lateDays = Array.from({ length: 10 }, () => ({ lateStartMinutes: 20, replyDelayMinutes: 0, targetActive: 300, activeMinutes: 300 }));
assert.equal(payrollV4({ ...input, timeDays: lateDays }).timeDeductionDays, 1, 'accumulated lateness');
// Shortfall accumulates too: 6 days x 50 missing active minutes = 300 -> one day.
const shortDays = Array.from({ length: 6 }, () => ({ lateStartMinutes: 0, replyDelayMinutes: 0, targetActive: 300, activeMinutes: 250 }));
assert.equal(payrollV4({ ...input, timeDays: shortDays }).timeDeductionDays, 1, 'accumulated shortfall');
assert.deepEqual([0, 1, 3].map(absenceDeductionDays), [0, 2, 10]);
assert.equal(payrollV4({ ...input, lateStartMinutes: 999999, activeMinutes: 0, presentDays: 3 }).timeDeductionDays, 3);
assert.equal(payrollV4({ ...input, collected: 100, totalCollected: 100, adSpend: 10000 }).commission, 0);
assert.equal(payrollV4({ ...input, refunds: undefined }).finalSalary, 'missing');
assert.equal(payrollV4({ ...input, baseSalary: 4000 }).base, 5076.92);
const k: ScorecardInput = { workingDays: 26, approvedLeaveDays: 0, absenceDays: 0, pmTargetPerDay: 2, collected: 30000, pmCopies: 52, prAgreements: 5, prContacts: 40, crossSell: 15, firstReplyMeanSec: 80, activeMinutes: 7800, customers: 10, boughtCustomers: 3, quality: 1, courses: 4, english: 85, typing: 35, platformTests: .85 };
assert.equal(scorecard(k).score, 100);
const na = scorecard({ ...k, firstReplyMeanSec: null, customers: 0 });
assert.equal(na.applicableWeight, 85);
assert.equal(na.score, 100);
assert.equal(na.rows[5].achievement, null);
assert.equal(na.rows[7].achievement, null);
for (const [value, expected] of [[80, 1], [81, .75], [100, .75], [101, .5], [120, .5], [121, 0]]) {
  assert.equal(scorecard({ ...k, firstReplyMeanSec: value }).rows[5].achievement, expected);
}
const attendance = computeMonthDeductions({ settings: DEFAULT_ATTENDANCE_SETTINGS, days: [{ ymd: '2026-10-08', status: 'pending' }, { ymd: '2026-10-09', status: 'pending' }, { ymd: '2026-10-10', status: 'leave_planned' }, { ymd: '2026-10-11', status: 'absent', excused: true }] });
assert.equal(attendance.totals.absentCount, 1);
assert.equal(usesPolicy4({ payrollPolicyVersion: 4 }, '2026-09'), false);
assert.equal(usesPolicy4({ payrollPolicyVersion: 4 }, '2026-10'), true);
assert.equal(usesPolicy4({}, '2026-10'), false);
assert.equal(usesPolicy4({ payrollPolicyVersion: 4, payrollPolicyEffectiveFrom: '2026-11' }, '2026-10'), false);
assert.equal(scorecard({ ...k, workingDays: 0, firstReplyMeanSec: null, customers: 0, quality: undefined, courses: undefined, english: undefined, typing: undefined, platformTests: undefined }).score, null);
console.log('payroll v4 and scorecard tests passed');
