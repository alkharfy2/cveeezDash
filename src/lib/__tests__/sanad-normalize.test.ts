// Phase B · B4 normalisation: Arabic relative dates, working-day freshness, places, roles, seniority.
import assert from 'node:assert/strict';
import {
  judgeFreshness, parseRelativeAge, publicationInterval, vacancyEarliestMs, workingHoursBetween,
} from '../sanad/jobs/dates';
import { placeMatches, resolvePlace } from '../sanad/jobs/places';
import { buildJSearchParams, classifyRole, extractSeniority, PHASE_B_SEED } from '../sanad/jobs/roles';

const cairo = (iso: string) => Date.parse(`${iso}+02:00`); // Cairo is UTC+2 in late November (no DST)
const H = 3_600_000;
const NONE = new Set<string>();

async function main() {
  // ── Relative ages, exactly as the Egypt feed writes them ──
  assert.deepEqual(parseRelativeAge('قبل يومين'), { n: 2, unit: 'day', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل ٤ أيام'), { n: 4, unit: 'day', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل يوم واحد'), { n: 1, unit: 'day', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل ١٠ ساعات'), { n: 10, unit: 'hour', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل ٢٤ ساعة'), { n: 24, unit: 'hour', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل ٢٨ دقيقة'), { n: 28, unit: 'minute', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل أسبوعين'), { n: 2, unit: 'week', openEnded: false });
  assert.deepEqual(parseRelativeAge('قبل شهر'), { n: 1, unit: 'month', openEnded: false });
  assert.deepEqual(parseRelativeAge('2 days ago'), { n: 2, unit: 'day', openEnded: false });
  assert.equal(parseRelativeAge('30+ days ago')?.openEnded, true);
  for (const bad of ['', null, 'اليوم', 'منذ', 'قريبا', 'posted recently']) assert.equal(parseRelativeAge(bad as string), null, String(bad));
  console.log('✓ relative Arabic/English ages parsed; unclear labels → null');

  // ── Interval: rounded-down label → judged on its OLDEST end ──
  const sunday10 = cairo('2026-11-22T10:00:00');
  const iv = publicationInterval(parseRelativeAge('قبل يومين')!, sunday10)!;
  assert.equal(iv.earliestMs, sunday10 - 72 * H);
  assert.equal(iv.latestMs, sunday10 - 48 * H);
  assert.equal(publicationInterval(parseRelativeAge('30+ days ago')!, sunday10), null, 'open-ended has no defensible bound');

  // ── Working hours: Fri/Sat and holidays don't age a post (DECISIONS #21) ──
  // Thu 10:00 → Sun 10:00 = 14 h (Thu) + 0 (Fri) + 0 (Sat) + 10 h (Sun).
  assert.equal(workingHoursBetween(cairo('2026-11-19T10:00:00'), sunday10, NONE), 24);
  assert.equal(workingHoursBetween(cairo('2026-11-20T09:00:00'), cairo('2026-11-21T20:00:00'), NONE), 0, 'a whole weekend counts zero');
  assert.equal(workingHoursBetween(cairo('2026-11-22T00:00:00'), cairo('2026-11-24T00:00:00'), new Set(['2026-11-23'])), 24, 'a holiday counts zero');
  const thu = judgeFreshness(iv.earliestMs, sunday10, NONE);
  assert.equal(thu.fresh, true, '«قبل يومين» on Sunday = posted Thursday → 24 working hours');
  // «قبل ٤ أيام» seen on Thursday 12:00 → oldest end Saturday 12:00 → Sun..Thu 12:00 = 108 working hours.
  const thu26 = cairo('2026-11-26T12:00:00');
  const old = judgeFreshness(publicationInterval(parseRelativeAge('قبل ٤ أيام')!, thu26)!.earliestMs, thu26, NONE);
  assert.equal(old.fresh, false);
  assert.equal(old.workingHours, 108);
  // A cached label is never re-anchored: the same observation judged a day later is older.
  const later = judgeFreshness(iv.earliestMs, sunday10 + 24 * H, NONE);
  assert.equal(later.workingHours, 48);
  assert.equal(judgeFreshness(null, sunday10).fresh, false, 'no defensible date → never fresh');
  assert.equal(judgeFreshness(sunday10 - 11 * 24 * H, sunday10, new Set(['2026-11-12', '2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19'])).expired, true, '> 10 calendar days is expired even if few working hours');
  assert.equal(vacancyEarliestMs([{ earliestMs: 5 }, { earliestMs: null }, { earliestMs: 3 }]), 3, 'a repost never makes a vacancy newer');
  assert.equal(vacancyEarliestMs([{ earliestMs: null }]), null);
  console.log('✓ freshness: oldest bound, working hours only, holidays, no re-anchoring, 10-day cap');

  // ── Places: governorate and metro area separately ──
  const p = (t: string) => { const r = resolvePlace(t); return [r.governorate, r.metro, r.nonEgypt]; };
  assert.deepEqual(p('القاهرة     •  عبر LinkedIn'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('محافظة القاهرة‬'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مدينه نصر، المنطقة الأولى، مدينة نصر'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مصر الجديدة، المطار، قسم النزهة'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مدينة القاهرة الجديدة'), ['cairo', 'greater_cairo', false]);
  assert.deepEqual(p('مدينة ٦ أكتوبر'), ['giza', 'greater_cairo', false]);
  assert.deepEqual(p('الجيزة، قسم العمرانية'), ['giza', 'greater_cairo', false]);
  assert.deepEqual(p('Smart Village'), ['giza', 'greater_cairo', false]);
  assert.deepEqual(p('مدينة العبور'), ['qalyubia', 'greater_cairo', false]);
  assert.deepEqual(p('الإسكندرية'), ['alexandria', 'alexandria', false]);
  assert.deepEqual(p('Cairo or 6th of October'), [null, 'greater_cairo', false], 'two governorates, one metro');
  assert.deepEqual(p('Cairo or Alexandria'), [null, null, false], 'two metros → no metro');
  assert.deepEqual(p('الرياض، السعودية'), [null, null, true]);
  assert.deepEqual(p('Dubai, UAE'), [null, null, true]);
  assert.deepEqual(p('مصر'), [null, null, false], '"Egypt" alone is no city');
  assert.deepEqual(p('السلام عليكم، مطلوب محاسب'), [null, null, false], 'a greeting is not a district');
  assert.deepEqual(p('Mohamed Faisal, HR'), [null, null, false], 'a name is not a district');
  const nasr = { metro: 'greater_cairo' as const, governorate: 'cairo' as const };
  assert.equal(placeMatches(nasr, resolvePlace('مدينة ٦ أكتوبر')), true, 'Nasr City customer sees 6 October jobs');
  assert.equal(placeMatches({ ...nasr, restrictToGovernorate: true }, resolvePlace('مدينة ٦ أكتوبر')), false);
  assert.equal(placeMatches(nasr, resolvePlace('الإسكندرية')), false);
  assert.equal(placeMatches(nasr, resolvePlace('Riyadh')), false);
  console.log('✓ places: districts → governorate + metro; ambiguous/non-Egypt/names → null');

  // ── Roles (discipline) from real spike titles ──
  const cases: [string, string | null][] = [
    ['Financial Accountant - MENA', 'acc_general'],
    ['Junior Accountant/Admin Assistant (Cairo (CAI), EG, 33537)', 'acc_general'],
    ['Senior Accountant – Fixed Assets & Inventory', 'acc_general'],
    ['مطلوب محاسبين', 'acc_general'],
    ['Cost Accountant', 'acc_cost'],
    ['Internal Auditor', 'acc_audit'],
    ['Mechanical Site Engineer - Finishing & Fit Out', 'eng_mechanical'],
    ['Electrical BIM Engineer (Mid & Senior)', 'eng_electrical'],
    ['Senior Electrical Engineer - Technical Office & Site (PMO)', 'eng_electrical'],
    ['Civil Site Engineer', 'eng_civil'],
    ['مهندس مدني', 'eng_civil'],
    ['Site Engineer', 'eng_site'],
    ['Technical Sales Engineer', 'eng_sales'],
    ['Architect', 'eng_architect'],
    ['Accounting Supervisor', 'acc_general'],
    ['مشرف حسابات', 'acc_general'],
    ['Cost Accounting Manager', 'acc_cost'],
    ['External Audit Director', 'acc_audit'],
    ['Planning Engineer ( Site Based )', 'eng_technical_office'],
    ['مهندس حصر كميات (Quantity Surveying Engineer)', 'eng_technical_office'],
    ['مهندس مناقصات', 'eng_technical_office'],
    ['Presales Engineer – Wiring Devices', 'eng_sales'],
    ['Sales & Business Development Engineer – MEP', 'eng_sales'],
    ['MEP Engineer', 'eng_mechanical'],
    ['Senior C++ Engineer', null],
    ['Junior Inventory Ordering & Night Audit Travel Agent', null],
    ['Installation Engineer', null],
  ];
  for (const [title, want] of cases) assert.equal(classifyRole(title), want, title);
  console.log('✓ roles: titles → canonical discipline, most specific first; unknown → null');

  // ── S10: search parameters only from canonical ids ──
  assert.deepEqual(buildJSearchParams('eng_civil', 'greater_cairo', 'today'), {
    query: 'civil engineer jobs in Cairo', country: 'eg', date_posted: 'today', num_pages: 1,
  });
  for (const [r, c, w] of [['محمد أحمد محاسب', 'greater_cairo', 'today'], ['eng_civil', 'Nasr City', 'today'], ['eng_civil', 'greater_cairo', 'all']]) {
    assert.throws(() => buildJSearchParams(r, c, w), /unknown/, `${r}/${c}/${w}`);
  }
  assert.throws(() => buildJSearchParams('eng_civil', 'greater_cairo', 'today', 9), /pages/);
  assert.equal(PHASE_B_SEED.length, 20, '10 roles × 2 metros');
  console.log('✓ S10: queries built from canonical ids only; free text refused');

  // ── Seniority ──
  const s: [string, string, number?][] = [
    ['Accountant with 3-5 years of experience', 'mid_3_5'],
    ['خبرة من ٣ إلى ٥ سنوات', 'mid_3_5'],
    ['لا تقل عن 5 سنوات', 'senior_5_plus'],
    ['2+ years', 'junior_1_3'],
    ['خبرة سنتين', 'junior_1_3'],
    ['حديث التخرج', 'fresh_grad'],
    ['Senior Accountant', 'senior_5_plus'],
    ['Junior Accountant', 'junior_1_3'],
    ['Accountant', 'unspecified'],
    ['Registration 300 EGP', 'unspecified'],
    ['anything', 'mid_3_5', 4],
  ];
  for (const [text, want, minYears] of s) assert.equal(extractSeniority(text, minYears), want, text);
  console.log('✓ seniority: parser years first, then text; unclear → unspecified');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
