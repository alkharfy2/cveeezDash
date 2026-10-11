import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { businessYmd, businessHour, businessWeekday, formatBusinessTime, businessStartOfDayMs, businessStartOfDayMsForYmd } from '../tz';
import { getCurrentShiftSlot } from '../shift-slot';

// Oct-11 2026: `new Intl.DateTimeFormat` per call allocates ICU memory the GC does not see (400k calls → 5.4 GB RSS
// with a 100 MB heap); the VPS container was OOM-killed 22× on Oct 10. The hot helpers must reuse their formatters.
const source = readFileSync(join(__dirname, '..', 'tz.ts'), 'utf8');
for (const fn of ['businessYmd', 'businessHour', 'businessWeekday', 'formatBusinessTime']) {
  const body = source.slice(source.indexOf('export function ' + fn), source.indexOf('\n}\n', source.indexOf('export function ' + fn)));
  assert.ok(body.length > 0 && !body.includes('new Intl.'), fn + ' must reuse a module-level formatter');
}

// Exactly the answers of a fresh formatter (the old code), every 37 minutes across Cairo's DST change (Oct 29 has
// 25 hours: the clock goes back at its end).
const fresh = (options: Intl.DateTimeFormatOptions, locale: string, ms: number) => new Intl.DateTimeFormat(locale, { timeZone: 'Africa/Cairo', ...options }).format(new Date(ms));
for (let ms = Date.parse('2026-10-25T00:00:00Z'); ms < Date.parse('2026-11-02T00:00:00Z'); ms += 37 * 60_000) {
  assert.equal(businessYmd(ms), fresh({ year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA', ms));
  assert.equal(businessHour(ms), Number(fresh({ hour: '2-digit', hourCycle: 'h23' }, 'en-US', ms)) % 24);
  assert.equal(businessWeekday(ms), fresh({ weekday: 'long' }, 'en-US', ms).toLowerCase());
  assert.equal(formatBusinessTime(ms), fresh({ hour: '2-digit', minute: '2-digit', hour12: false }, 'en-GB', ms));
}
const at = Date.parse('2026-10-29T20:30:00Z'); // Cairo 23:30 on Thursday Oct 29, before the clock goes back
assert.equal(businessYmd(at), '2026-10-29');
assert.equal(businessWeekday(at), 'thursday');
assert.equal(businessStartOfDayMsForYmd('2026-10-30') - businessStartOfDayMsForYmd('2026-10-29'), 25 * 3600e3);
assert.equal(businessStartOfDayMs(Date.parse('2026-11-10T12:00:00Z')), businessStartOfDayMsForYmd('2026-11-10'));
const slot = getCurrentShiftSlot({ timezone: 'Africa/Cairo', morning: { startHour: 8, endHour: 16 }, evening: { startHour: 16, endHour: 24 }, night: { startHour: 0, endHour: 8 } } as never, new Date('2026-11-10T07:05:00Z'));
assert.equal(slot.shift, 'morning');

// Cost guard: reused formatters do 20k calls in ~25 ms; a formatter per call needs ~1.8 s.
const t0 = Date.now();
let sink = 0;
for (let i = 0; i < 20_000; i++) sink += businessHour(at + i * 60_000) + businessYmd(at + i * 60_000).length;
assert.ok(sink > 0 && Date.now() - t0 < 1000, 'tz helpers too slow: ' + (Date.now() - t0) + ' ms for 20k calls');
console.log('✓ tz/shift helpers reuse Intl formatters (same Cairo answers incl. DST, bounded cost)');
