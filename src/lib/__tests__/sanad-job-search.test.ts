import './sanad-test-guard';
import assert from 'node:assert/strict';
import { nearbyJobs, searchChoices } from '../sanad/funnel/job-search';
import { matchJobFromVacancy } from '../sanad/match/job';

const now = Date.parse('2026-12-21T09:00:00Z');
const hour = 3_600_000;
const cairo = { governorate: 'cairo', metro: 'greater_cairo' } as const;
const alex = { governorate: 'alexandria', metro: 'alexandria' } as const;
assert.deepEqual(searchChoices('المبيعات من اسكندرية'), { field: { track: 'sales', roleId: 'sales_rep' }, place: alex });
assert.deepEqual(searchChoices('مهندسة مدنية، القاهرة'), { field: { track: 'engineering', roleId: 'eng_civil' }, place: cairo });
assert.equal(searchChoices('خدمة عملاء من طنطا').place?.governorate, 'gharbia');
assert.equal(searchChoices('accountant in cairo').field?.roleId, 'acc_general');
// Campaign 2026-12-22: the article on every word still names the role.
assert.equal(searchChoices('السكرتاريه').field?.roleId, 'adm_office');
assert.equal(searchChoices('أنا مجال التدريس أو السكرتاريه أو إدخال البيانات').field?.track, 'hr_admin');
assert.equal(searchChoices('الكول سنتر').field?.roleId, 'cs_agent');
assert.deepEqual(searchChoices('السلام عليكم'), {});
assert.deepEqual(searchChoices('التمريض'), {});
assert.equal(searchChoices('من القاهرة والإسكندرية').place, undefined);
assert.deepEqual(searchChoices('بدور على شغل'), {});

const job = (id: string, patch: Record<string, unknown>) => matchJobFromVacancy(id, {
  title: 'محاسب', eligible: true, earliestMs: now - hour, ...cairo, ...patch,
});
const jobs = [
  job('old', { earliestMs: now - 11 * 24 * hour }),
  job('closed', { eligible: false }),
  job('expired', { validThroughMs: now - 1 }),
  job('foreign', { nonEgypt: true }),
  job('conflict', { placeConflict: true }),
  job('wrong_city', alex),
  job('wrong_field', { title: 'مهندس مدني' }),
  job('related', { title: 'محاسب تكاليف' }),
  job('commute', { governorate: 'giza' }),
  job('older', { earliestMs: now - 2 * hour }),
  job('newer', {}),
  // Campaign 2026-12-21 title guards: a foreign city in the title, a post sentence as the title.
  job('miami', { title: 'Accountant - Miami/South Florida' }),
  job('sentence', { title: 'We are looking for an accountant محاسب to join our growing team' }),
];
function matches(input: string) {
  const { field, place } = searchChoices(input);
  assert(field && place);
  return nearbyJobs({ field, place }, jobs, now, new Set()).map(j => j.vacancyId);
}
assert.deepEqual(matches('محاسب من القاهرة'), ['newer', 'older', 'commute', 'related']);
const remotes = [job('home', { title: 'Accountant - Remote' }), job('office', { title: 'Accountant - Not Remote' }), ...jobs];
assert.deepEqual(nearbyJobs({ field: { track: 'accounting', roleId: 'acc_general' }, place: cairo, remoteOnly: true }, remotes, now, new Set()).map(j => j.vacancyId), ['home']);
assert.equal(searchChoices('من شبين الكوم').place?.governorate, 'monufia');
assert.equal(searchChoices('من بلقاس').place?.governorate, 'dakahlia');
assert.deepEqual(matches('محاسب تكاليف من القاهرة'), ['related']);
assert.deepEqual(matches('محاسب من سوهاج'), []);
assert.deepEqual(matches('محاسب من اسكندرية'), ['wrong_city']);
console.log('✓ Local job suggestions respect role, area, eligibility and expiry');
