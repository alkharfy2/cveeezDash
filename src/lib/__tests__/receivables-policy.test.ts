import assert from 'node:assert/strict';
import { DEFAULT_WRITE_OFF_MS, receivablesTab } from '../receivables-policy';
import { businessStartOfDayMsForYmd } from '../tz';
const at = (date: string) => businessStartOfDayMsForYmd(date);
assert.equal(DEFAULT_WRITE_OFF_MS, at('2026-10-08'));
assert.equal(receivablesTab(DEFAULT_WRITE_OFF_MS - 1, DEFAULT_WRITE_OFF_MS, true, at('2026-10-20')), 'written-off');
assert.equal(receivablesTab(DEFAULT_WRITE_OFF_MS, DEFAULT_WRITE_OFF_MS, true, at('2026-10-20')), 'current');
assert.equal(receivablesTab(at('2026-10-31'), DEFAULT_WRITE_OFF_MS, true, at('2026-11-01')), 'overdue');
assert.equal(receivablesTab(at('2026-11-01'), DEFAULT_WRITE_OFF_MS, true, at('2026-11-01')), 'current');
assert.equal(receivablesTab(at('2026-10-08'), DEFAULT_WRITE_OFF_MS, false, at('2026-11-01')), 'current');
assert.equal(receivablesTab(at('2026-12-01'), DEFAULT_WRITE_OFF_MS, true, at('2026-11-01')), null);
assert.equal(receivablesTab(NaN, DEFAULT_WRITE_OFF_MS, true), null);
// القاهرة دخلت أكتوبر بينما التاريخ في UTC لسه سبتمبر.
assert.equal(receivablesTab(Date.parse('2026-09-30T21:00:00Z'), at('2026-09-01'), true, at('2026-10-08')), 'current');
console.log('  ✓ receivables cutoff, Cairo month boundaries, and monthly close');
