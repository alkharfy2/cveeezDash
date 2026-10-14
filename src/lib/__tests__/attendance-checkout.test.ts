/**
 * قواعد الانصراف (قرار المالك، أكتوبر 2026) + قراءة لينكات خرائط جوجل.
 * Run: npx tsx src/lib/__tests__/attendance-checkout.test.ts
 */
import assert from 'node:assert/strict';
import { checkoutDecision } from '../attendance/checkin-timing';
import { DEFAULT_ATTENDANCE_SETTINGS, verifyLocation } from '../attendance/settings-types';
import { extractCoordinates, isShortMapLink, resolveMapCoordinates } from '../attendance/location-ref';
import { checkoutUntilHourOf, DEFAULT_SHIFT_CONFIG } from '../shift-types';
import { computeMonthDeductions } from '../attendance/deductions';

const H = 3_600_000;
const day = Date.UTC(2026, 9, 15, 0, 0) - 3 * H; // Cairo midnight (UTC+3 in October)
const end = day + 17 * H;
const until = day + 19 * H;
const OFFICE = { id: 'office', label: 'المكتب', lat: 26.569868, lng: 31.708889, radiusMeters: 150 };
const settings = { ...DEFAULT_ATTENDANCE_SETTINGS, locations: [OFFICE] };
const atOffice = verifyLocation({ lat: 26.56995, lng: 31.70892, accuracy: 90 }, settings, []);
const atHome = verifyLocation({ lat: 26.5880, lng: 31.7150, accuracy: 30 }, settings, []);

// الصباحي: الزرار لحد 7، ونهاية الشيفت 5.
assert.equal(checkoutUntilHourOf(DEFAULT_SHIFT_CONFIG.morning), 19);
assert.equal(checkoutUntilHourOf({ startHour: 17, endHour: 24 }), 24, 'no setting = shift end');
assert.equal(checkoutUntilHourOf({ startHour: 9, endHour: 17, checkoutUntilHour: 15 }), 17, 'never before the shift end');
assert.equal(checkoutUntilHourOf({ startHour: 9, endHour: 17, checkoutUntilHour: 30 }), 24, 'never past midnight');

// المكتب: لازم يكون في المكتب.
assert.equal(atOffice.verified, true);
assert.deepEqual(checkoutDecision({ status: 'present_offline', nowMs: day + 17.5 * H, endMs: end, checkoutUntilMs: until, officeVerdict: atOffice }), { ok: true, earlyLeaveMinutes: 0 });
assert.deepEqual(checkoutDecision({ status: 'present_offline', nowMs: day + 17.5 * H, endMs: end, checkoutUntilMs: until, officeVerdict: atHome }), { ok: false, error: 'not-at-office' });
const noFix = verifyLocation(null, settings, []);
assert.deepEqual(checkoutDecision({ status: 'present_offline', nowMs: day + 17.5 * H, endMs: end, checkoutUntilMs: until, officeVerdict: noFix }), { ok: false, error: 'not-at-office' }, 'refused location = no office checkout');
// مكتب مش متسجّل = إعداد ناقص، مش مخالفة.
const unconfigured = verifyLocation({ lat: 1, lng: 1, accuracy: 10 }, { ...settings, locations: [] }, []);
assert.equal(checkoutDecision({ status: 'present_offline', nowMs: day + 17.5 * H, endMs: end, checkoutUntilMs: until, officeVerdict: unconfigured }).ok, true);

// البيت: الموقع مش شرط للانصراف.
assert.equal(checkoutDecision({ status: 'present_online', nowMs: day + 23 * H, endMs: day + 24 * H, checkoutUntilMs: day + 24 * H, officeVerdict: null }).ok, true);

// بعد 7 الزرار مقفول، وقبل 5 = انصراف بدري.
assert.deepEqual(checkoutDecision({ status: 'present_offline', nowMs: until + 60_000, endMs: end, checkoutUntilMs: until, officeVerdict: atOffice }), { ok: false, error: 'checkout-closed' });
assert.deepEqual(checkoutDecision({ status: 'present_offline', nowMs: end - 30 * 60_000, endMs: end, checkoutUntilMs: until, officeVerdict: atOffice }), { ok: true, earlyLeaveMinutes: 30 });
// تسجيل قديم من غير ميعاد = مفيش قفل.
assert.equal(checkoutDecision({ status: 'present_online', nowMs: day + 30 * H, endMs: 0, checkoutUntilMs: 0, officeVerdict: null }).ok, true);

// نسي الانصراف = خصم ساعة من شيفته (من 15 أكتوبر)، جوّه سقف اليوم، والمعذور مالوش خصم.
const present = { status: 'present_offline' as const, lateMinutes: 0, earlyLeaveMinutes: 0, autoCheckout: true };
const forgot = (days: Parameters<typeof computeMonthDeductions>[0]['days']) => computeMonthDeductions({ days, settings: DEFAULT_ATTENDANCE_SETTINGS });
assert.equal(DEFAULT_ATTENDANCE_SETTINGS.autoCheckoutPenaltyMinutes, 60);
assert.equal(forgot([{ ymd: '2026-10-15', ...present, shiftMinutes: 480 }]).days[0].totalDays, 0.13, 'an hour of an 8-hour morning');
assert.equal(forgot([{ ymd: '2026-10-15', ...present, shiftMinutes: 420 }]).days[0].totalDays, 0.14, 'an hour of a 7-hour evening');
assert.equal(forgot([{ ymd: '2026-10-14', ...present, shiftMinutes: 480 }]).days[0].totalDays, 0, 'never before the decision date');
assert.equal(forgot([{ ymd: '2026-10-15', ...present, shiftMinutes: 480, excused: true }]).days[0].totalDays, 0, 'excused = no deduction');
assert.equal(forgot([{ ymd: '2026-10-15', ...present, autoCheckout: false, shiftMinutes: 480 }]).days[0].totalDays, 0, 'checked out = no deduction');
assert.equal(computeMonthDeductions({ days: [{ ymd: '2026-10-15', ...present, shiftMinutes: 480 }], settings: { ...DEFAULT_ATTENDANCE_SETTINGS, autoCheckoutPenaltyMinutes: 0 } }).days[0].totalDays, 0, '0 = off');
assert.match(forgot([{ ymd: '2026-10-15', ...present, shiftMinutes: 480 }]).days[0].reasons.join(), /نسي يسجّل الانصراف/);

// لينكات خرائط جوجل.
assert.deepEqual(extractCoordinates('https://www.google.com/maps/search/26.565136,+31.711132?entry=tts'), { lat: 26.565136, lng: 31.711132 });
assert.deepEqual(
  extractCoordinates('https://www.google.com/maps/place/x/@26.70,31.50,17z/data=!4m6!3m5!1s0x0:0x0!7e2!8m2!3d26.7550526!4d31.545168699999998'),
  { lat: 26.7550526, lng: 31.545168699999998 },
  'the pin (!3d!4d) wins over the camera centre (@)',
);
assert.equal(isShortMapLink('https://maps.app.goo.gl/kxs4mZJRbC2dNtAp9?g_st=aw'), true);
assert.equal(isShortMapLink('https://www.google.com/maps/@30,31,15z'), false);
assert.equal(isShortMapLink('http://maps.app.goo.gl/x'), false);

const redirects: Record<string, string> = {
  'https://maps.app.goo.gl/kxs4mZJRbC2dNtAp9?g_st=aw': 'https://www.google.com/maps/place/x/data=!4m6!3m5!1s0x0:0x0!7e2!8m2!3d26.7550526!4d31.5451687',
};
const fakeFetch = (async (u: string) => ({ headers: new Headers(redirects[u] ? { location: redirects[u] } : {}) })) as unknown as typeof fetch;
(async () => {
  const marwa = await resolveMapCoordinates('https://maps.app.goo.gl/kxs4mZJRbC2dNtAp9?g_st=aw', fakeFetch);
  assert.deepEqual(marwa, { lat: 26.7550526, lng: 31.5451687 });
  let called = false;
  const spy = (async () => { called = true; return { headers: new Headers() }; }) as unknown as typeof fetch;
  assert.equal(await resolveMapCoordinates('https://169.254.169.254/latest', spy), null);
  assert.equal(called, false, 'never fetches a non-Google host');
  console.log('attendance checkout + map links: all passed');
})().catch((err) => { console.error(err); process.exit(1); });
