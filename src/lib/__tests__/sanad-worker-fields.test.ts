import './sanad-test-guard';
// Dec 24, 2026 (#146): the fields the campaign's customers asked for and were refused. Titles are real posts, phrases are real messages without names.
import assert from 'node:assert/strict';
import { ANY_JOB, areaSeed, buildJSearchParams, classifyRole, PHASE_B_SEED, SANAD_ROLES, WORKER_SEED, WORKER_TRACKS } from '../sanad/jobs/roles';
import { areaWindow, searchWindow } from '../sanad/jobs/run';
import { chosenRoles, nearbyJobs, outsideCurrentFields, pickedField, ruledOut, searchChoices } from '../sanad/funnel/job-search';
import * as copy from '../sanad/funnel/copy';
import { matchJobFromVacancy } from '../sanad/match/job';

for (const [title, role] of [
  ['فرد أمن', 'sec_guard'], ['أفراد أمن وحراسة', 'sec_guard'], ['مشرف أمن', 'sec_supervisor'], ['مراقب كاميرات', 'sec_cctv'], ['Security Guard', 'sec_guard'],
  ['سائق ملاكي', 'drv_driver'], ['سائق نقل ثقيل', 'drv_driver'], ['مندوب توصيل', 'drv_delivery'], ['سائق كلارك', 'drv_heavy'], ['سائق كلارك (كهرباء)', 'drv_heavy'], ['Personal Driver', 'drv_driver'],
  ['شيف', 'hsp_chef'], ['ويتر', 'hsp_waiter'], ['باريستا', 'hsp_waiter'], ['كاشير', 'hsp_cashier'], ['Housekeeping Supervisor', 'hsp_housekeeping'],
  ['عامل نظافة', 'srv_cleaner'], ['أوفيس بوي', 'srv_office_boy'], ['عامل بوفيه', 'srv_office_boy'],
  ['عمال إنتاج', 'trd_production'], ['عمال تعبئة وتغليف', 'trd_production'], ['مراقب جودة', 'trd_quality'], ['فني صيانة', 'trd_mechanic'], ['فني تكييف', 'trd_hvac'], ['سباك', 'trd_plumber'],
  ['نجار', 'trd_carpenter'], ['فني لحام', 'trd_welder'], ['Machine Operator', 'trd_operator'], ['عامل مخزن', 'scm_worker'],
  // Other professions that share a word with them.
  ['أخصائي أمن معلومات', 'tech_security'], ['مسؤول أمن وسلامة', null], ['محاسب كاشير', 'acc_general'], ['مهندس كهرباء', 'eng_electrical'], ['مهندس صيانة', 'eng_maintenance'],
  ['Sales Representative – Driver’s License Required', 'sales_rep'], ['Quality Control Engineer', 'eng_qaqc'], ['أمين مخزن', 'scm_warehouse'],
  ['ممرضة', null], ['مدرس', null], ['صيدلي', null],
  // The labour ministry's own names for them (#160).
  ['مشغل إنتاج', 'trd_production'], ['فني تجميع', 'trd_production'], ['عامل جودة', 'trd_quality'], ['عامل فرز', 'trd_quality'], ['فني أول كهرباء', 'trd_electrician'], ['فني أول تكييف', 'trd_hvac'],
  // Sewing (#164), in the bulletin's words and in others'.
  ['عامل خياطة', 'trd_sewing'], ['مساعد خياط', 'trd_sewing'], ['مشرف خياطة', 'trd_sewing'], ['فني ماكينة خياطة أوفر', 'trd_sewing'], ['عامل حياكة جوكر', 'trd_sewing'], ['عامل أوفر', 'trd_sewing'], ['عامل أورلية', 'trd_sewing'],
  ['عامل مكواة', 'trd_sewing'], ['مشغل ماكينة خياطة', 'trd_sewing'], ['ترزي حريمي', 'trd_sewing'], ['Tailor', 'trd_sewing'], ['فني صيانة ماكينات خياطة', 'trd_mechanic'], ['مراقب جودة خياطة', 'trd_quality'],
  ['مندوب مبيعات ماكينات خياطة', 'sales_rep'], ['Tailor Made Travel Consultant', null], ['بائع ملابس', 'sales_retail'],
  // Weaving (#165).
  ['مساعد نساج', 'trd_weaving'], ['عامل نسيج', 'trd_weaving'], ['عمال لمصنع غزل ونسيج', 'trd_weaving'], ['Weaving Machine Operator', 'trd_weaving'], ['فني صيانة ماكينات نسيج', 'trd_mechanic'], ['مراقب جودة نسيج', 'trd_quality'],
  ['مهندس غزل ونسيج', null], ['محاسب بمصنع نسيج', 'acc_general'], ['مدير مصنع نسيج', null], ['مدير مصنع خياطة', null], ['عامل غزل بنات', null],
  ['عامل صيانة', 'trd_mechanic'], ['عامل مكابس', 'trd_operator'], ['فني لحامات', 'trd_welder'], ['أمين مستودع', 'scm_warehouse'], ['موظف استلام', 'scm_worker'], ['مهندس ميكاترونيكس', 'eng_automation'],
] as const) assert.equal(classifyRole(title), role, title);
// A word of an ordinary sentence names no job.
for (const text of ['الإشراف على نظافة الصالات والتأكد من ترتيب المكان قبل بداية اليوم', 'الالتزام بقواعد الأمن داخل الشركة والحفاظ على المعدات في كل الأوقات']) assert.equal(classifyRole(text), null, text);

for (const [said, track, role] of [
  ['عايز شغل أمن', 'security', 'sec_guard'], ['اشراف امني', 'security', 'sec_supervisor'], ['شغل سواق خاص في القاهرة', 'driving', 'drv_driver'], ['دليفري', 'driving', 'drv_delivery'], ['ونش شوكة', 'driving', 'drv_heavy'],
  ['مطاعم', 'hospitality', null], ['مدير مطعم', 'hospitality', null], ['مطاعم وكاشير', 'hospitality', null], ['سواقة وتوصيل في الجيزة', 'driving', null], ['فنيين وعمال إنتاج', 'trades', null],
  ['عامل نظافة', 'services', 'srv_cleaner'], ['بوفيه', 'services', 'srv_office_boy'], ['تعبئة وتغليف', 'trades', 'trd_production'], ['فني كهرباء', 'trades', 'trd_electrician'],
  ['خياطة', 'trades', 'trd_sewing'], ['صنيعي سنجر', 'trades', 'trd_sewing'], ['انا بعرف اشتغل على مكنه خياطه', 'trades', 'trd_sewing'], ['في ملابس الجاهزه', 'trades', 'trd_sewing'], ['مصنع ملابس', 'trades', 'trd_sewing'],
  ['غزل ونسيج', 'trades', 'trd_weaving'], ['منا بقول في مجال النسيج', 'trades', 'trd_weaving'], ['فى مجال الغزل والنسيج', 'trades', 'trd_weaving'], ['مصنع نسيج في المحلة', 'trades', 'trd_weaving'], ['فني صيانة في مصنع نسيج', 'trades', 'trd_mechanic'],
  ['بدور على مجال مكواه او مصنع', 'trades', 'trd_sewing'], ['وجوده مراحل فى مصنع ملابس', 'trades', 'trd_quality'], ['عمال مخازن', 'supply_chain', 'scm_worker'],
] as const) { assert.deepEqual(searchChoices(said).field, { track, roleId: role }, said); assert.equal(outsideCurrentFields(said), false, said); }
for (const said of ['تمريض', 'مدرس', 'صيدلي', 'محامي', 'جليسة اطفال', 'مشرفة باص مدرسة', 'فني جبس بورد', 'نقاش']) {
  assert.equal(searchChoices(said).field, undefined, said); assert.equal(outsideCurrentFields(said), true, said);
}
// A shop or a factory: neither guessed nor refused.
assert.deepEqual([searchChoices('مجال الملابس').field, outsideCurrentFields('مجال الملابس')], [undefined, false]);
assert.ok(!searchChoices('مش شرط سواق').field); assert.deepEqual(ruledOut('مش عايز أمن')?.tracks, ['security']);

// The named craft and what sits next to it; the whole field only when that is what they wrote.
assert.deepEqual(chosenRoles({ track: 'trades', roleId: 'trd_plumber' }), ['trd_plumber']); assert.deepEqual(chosenRoles({ track: 'security', roleId: 'sec_guard' }), ['sec_guard', 'sec_cctv']);
for (const track of WORKER_TRACKS) assert.ok(chosenRoles({ track, roleId: null }).length, `${track}: a first list needs roles`);
{
  const now = Date.parse('2026-12-24T09:00:00Z'), cairo = { governorate: 'cairo', metro: 'greater_cairo' } as const;
  const job = (id: string, title: string) => matchJobFromVacancy(id, { title, eligible: true, earliestMs: now - 3_600_000, ...cairo });
  const jobs = [job('driver', 'سائق ملاكي'), job('rider', 'مندوب توصيل'), job('guard', 'فرد أمن'), job('plumber', 'سباك'), job('maker', 'عمال إنتاج'), job('tailor', 'عامل خياطة')];
  const found = (said: string) => { const { field } = searchChoices(said); return nearbyJobs({ field: field!, place: cairo }, jobs, now, new Set()).map(j => j.vacancyId).sort(); };
  assert.deepEqual(found('سواق'), ['driver']); assert.deepEqual(found('سواقة وتوصيل'), ['driver', 'rider']); assert.deepEqual(found('أمن'), ['guard']);
  // #165: nothing in Cairo. The nearest governorate first, never one whose place is unknown or outside Egypt.
  const at = (id: string, governorate: string | null, more = {}) => matchJobFromVacancy(id, { title: 'عامل نسيج', eligible: true, earliestMs: now - 3_600_000, governorate, metro: governorate === 'alexandria' ? 'alexandria' : null, ...more });
  const mills = [at('aswan', 'aswan'), at('port_said', 'port_said'), at('sharqia', 'sharqia'), at('nowhere', null), at('abroad', 'sharqia', { nonEgypt: true }), at('two', null, { governorates: ['luxor', 'minya'] }), at('alexandria', 'alexandria'), at('here', 'giza')];
  const weaving = { track: 'trades', roleId: 'trd_weaving' } as const, order = (place: { governorate: 'cairo' | 'sohag' | null; metro: 'greater_cairo' | null }) => nearbyJobs({ field: weaving, place }, mills, now, new Set(), true).map(j => j.vacancyId);
  assert.deepEqual(nearbyJobs({ field: weaving, place: cairo }, mills, now, new Set()), []);
  assert.deepEqual(order(cairo), ['sharqia', 'port_said', 'alexandria', 'two', 'aswan']); assert.deepEqual(order({ governorate: null, metro: 'greater_cairo' }), order(cairo));
  assert.deepEqual(order({ governorate: 'sohag', metro: null }).slice(0, 2), ['two', 'aswan']); assert.deepEqual(order({ governorate: null, metro: null }), []);
  const line = { titleAr: 'عامل نسيج', roleAr: null, employerAr: null, placeAr: 'الشرقية', elsewhere: true } as unknown as import('../sanad/funnel/types').JobSuggestion;
  assert.match(copy.jobSuggestionsAr([{ ...line, farther: true }]), /محافظات تانية لو يناسبك الانتقال/u); assert.match(copy.jobSuggestionsAr([line]), /القاهرة والجيزة لو يناسبك/u);
  assert.deepEqual(found('سباك'), ['plumber']); assert.deepEqual(found('فنيين وعمال إنتاج'), ['maker', 'plumber', 'tailor']); assert.deepEqual(found('خياطة'), ['tailor']);
}

// What the customer reads: every list of fields offers the five by name, and what is closed is named as closed.
const line = 'أو اكتب: أمن، سواقة وتوصيل، مطاعم وكاشير، نظافة وبوفيه، فنيين وعمال إنتاج، خياطة، نسيج';
for (const text of [copy.ASK_JOB_FIELD, copy.ASK_JOB_FIELD_LIST, copy.JOB_SEARCH_HELP, copy.TRY_ANOTHER_FIELD, copy.OUTSIDE_AGAIN, copy.PICK_FIELD, copy.PICK_FIELD_AGAIN, copy.PICK_FIELD_PRO, copy.ANOTHER_SEARCH]) assert.ok(text.includes(line), text);
assert.ok(copy.OUTSIDE_AT_OFFER.includes('مشتريات ومخازن، أمن، سواقة وتوصيل')); assert.ok(!copy.OUTSIDE_AT_OFFER.includes('أو اكتب'));
const other = copy.pickOtherFieldAr({ tracks: ['sales', 'driving'] });
assert.ok(!other.includes('مبيعات') && !other.includes('سواقة') && other.includes('أو اكتب: أمن، مطاعم وكاشير') && other.includes('3️⃣'));
const fact = copy.SALES_FACTS.find(one => one.startsWith('سند بيدوّر في المجالات دي بس'))!, [open, closed] = fact.split('أي مجال تاني');
assert.ok(open.includes('سواقة وتوصيل') && !/سواقة|أمن|مطاعم|خياط|نسيج/u.test(closed) && open.includes('خياطة، نسيج') && closed.includes('التمريض'));
for (const name of ['أمن', 'سواقة وتوصيل', 'مطاعم وكاشير', 'نظافة وبوفيه', 'فنيين وعمال إنتاج', 'خياطة', 'نسيج']) assert.ok(WORKER_TRACKS.has(pickedField(name)!.track), name);

// The daily run: Arabic searches, no pair twice, and together with the core run inside the monthly quota (7 keys × 200).
assert.equal(buildJSearchParams('sec_guard', 'greater_cairo', '3days').query, 'وظائف فرد امن في القاهرة');
assert.equal(buildJSearchParams('drv_driver', 'alexandria', 'today').query, 'وظائف سائق في الإسكندرية');
assert.equal(buildJSearchParams('acc_general', 'greater_cairo', 'today').query, 'accountant jobs in Cairo', 'the earlier fields keep their searches');
assert.equal(new Set(WORKER_SEED.map(s => `${s.roleId}/${s.cityId}`)).size, WORKER_SEED.length);
for (const { roleId } of WORKER_SEED) assert.ok(SANAD_ROLES[roleId].queryAr, roleId);
for (const track of WORKER_TRACKS) assert.ok(WORKER_SEED.some(s => SANAD_ROLES[s.roleId].track === track), `${track} is searched every day`);
const areas = [areaSeed(0), areaSeed(1)];
assert.ok((WORKER_SEED.length + PHASE_B_SEED.length + Math.max(...areas.map(a => a.length))) * 23 <= 1_400 - 60, 'a month of working days, and the free searches');
// #159: every town is read within two run days, and any two run days in a row read all of them.
assert.equal(new Set(areas.flat().map(a => a.cityId)).size, 28); assert.equal(areas.flat().length, 28);
assert.equal(buildJSearchParams(ANY_JOB, 'assiut', 'week').query, 'وظائف في أسيوط');
assert.throws(() => buildJSearchParams(ANY_JOB, 'greater_cairo', 'today'), /unknown area/); assert.throws(() => buildJSearchParams('sec_guard', 'assiut', 'today'), /unknown cityId/);
assert.throws(() => buildJSearchParams(ANY_JOB, 'toString', 'today'), /unknown area/);
const lastRead = new Map<string, number>(); // two weeks of Sunday–Thursday runs: no day between two reads of a town is missed
for (let day = Date.parse('2026-12-27T00:00:00Z') / 86_400_000, n = 0; n < 28; day++, n++) {
  const weekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][n % 7];
  if (n % 7 > 4) continue;
  for (const { cityId } of areaSeed(day)) { const gap = day - (lastRead.get(cityId) ?? day); assert.ok(gap <= (areaWindow(weekday) === 'week' ? 7 : 3), `${cityId} ${weekday} ${gap}`); lastRead.set(cityId, day); }
}
// Three days back on a wave's first run and after a day off; a second run of the day keeps the window (the cache is per window).
const sunday = Date.parse('2026-12-27T04:30:00Z'), hour = 3_600_000;
assert.equal(searchWindow(undefined, sunday), '3days'); assert.equal(searchWindow({ atMs: sunday - 72 * hour, window: 'today' }, sunday), '3days');
assert.equal(searchWindow({ atMs: sunday - 24 * hour, window: '3days' }, sunday), 'today'); assert.equal(searchWindow({ atMs: sunday - 2 * hour, window: '3days' }, sunday), '3days');
console.log('✓ worker fields: titles, phrases, lists, copy and the daily run');
