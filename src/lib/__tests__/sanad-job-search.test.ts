import './sanad-test-guard';
import assert from 'node:assert/strict';
import { isJobDigest } from '../sanad/jobs/roles';
import { arabicOnly, asksWhatIsAvailable, isRemoteTitle, menuPick, nearbyJobs, outsideCurrentFields, picksListedJob, searchChoices, starter, statedYears, anyWork, ruledOut, avoidsJob, yearsOfWork, tellsWork } from '../sanad/funnel/job-search';
import { JOB_FIELDS_MENU } from '../sanad/funnel/copy';
import { GOVERNORATE_IDS } from '../sanad/jobs/places';
import { GOVERNORATE_LABEL_AR } from '../sanad/match/reasons';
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
// Two cities: the first one named, instead of asking a customer who already answered.
assert.deepEqual(searchChoices('من القاهرة والإسكندرية').place, cairo);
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
  job('older', { earliestMs: now - 2 * hour, employerNameKeys: ['another company'] }),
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
// ── Campaign 2026-12-23: the work they turn down ──
{
  const rep = ['sales_rep', 'sales_medical_rep', 'sales_real_estate'];
  for (const [said, want] of [['مش مندوب', { roleIds: rep }], ['انا عايزه حاجه في المكان مش فى الشارع', { roleIds: rep }], ['مبيعات داخليه وليست خارج مكان الشغل', { roleIds: rep }],
    ['مش عايزه مبيعات ولا مندوب', { tracks: ['sales'], roleIds: [...rep, 'cs_telesales'] }], ['بلاش سكرتاريه', { tracks: ['hr_admin'] }], ['مش عايزة كول سنتر', { tracks: ['customer_service'] }],
    ['مش عايزة تارجت', { tracks: ['sales'], roleIds: ['cs_telesales'] }], ['انا مش عايزه حاجه خالص فيها مبيعات او مندوب مبيعات', { tracks: ['sales'], roleIds: ['cs_telesales'] }],
    ['أنا من القاهرة ومش عايز مبيعات', { tracks: ['sales'], roleIds: ['cs_telesales'] }], ['أنا عاوزة حاجة لغة عربية', { english: true }], ['كول سنتر عربي مش انجليش', { english: true }], ['الانجلش ضعيف', { english: true }], ['لينك التقديم كله انجليزي', { english: true }]] as const) assert.deepEqual(ruledOut(said), want, said);
  for (const said of ['مش لاقي شغل مبيعات', 'مش لاقي شغل مندوب', 'مش عايز غير مبيعات', 'مش مشكله مندوب', 'مش لازم مندوب', 'مش شرط خدمة عملاء', 'مش فارق معايا مندوب ولا محل', 'مش عايز شغل خارج مصر', 'مش هدفع عموله', 'مش عايز لف ودوران', 'مش عايز انام في الشارع',
    'مش عايز اسافر خارج القاهرة', 'معنديش خبرة مبيعات', 'انجليزي كويس', 'بلاش مبيعات؟', 'عايز مندوب مبيعات', 'محاسب في القاهرة']) assert.equal(ruledOut(said), null, said);
  // «لا …» turns down only what the card says; elsewhere it corrects a choice.
  assert.deepEqual(ruledOut('لا مندوب مبيعات', ['sales_retail', 'sales_rep']), { roleIds: rep }); assert.equal(ruledOut('لا مندوب مبيعات', ['acc_general']), null); for (const said of ['لا مبيعات بس', 'لا انا مندوب مبيعات', 'لا مبيعات معارض', 'لا عايز مندوب مبيعات']) assert.equal(ruledOut(said, ['sales_rep', 'sales_retail']), null, said);
  assert.equal(searchChoices('مش لاقي شغل مبيعات').field?.track, 'sales'); assert.equal(searchChoices('مش عايز غير مبيعات').field?.track, 'sales');
  assert.equal(searchChoices('انا مش مندوب انا مدير مبيعات').field?.roleId, 'sales_manager'); assert.equal(searchChoices('الانجلش ضعيف').languages, undefined);
  const posts = [job('outdoor', { title: 'Outdoor Sales Representative' }), job('shop', { title: 'Retail Sales Associate' }), job('en', { title: 'Customer Service Agent (English Speaker)' }), job('ar', { title: 'Customer Service Agent' })];
  assert.deepEqual(posts.filter(j => !avoidsJob({ roleIds: ['sales_rep'], english: true }, j)).map(j => j.vacancyId), ['shop', 'ar']);
  assert.deepEqual(nearbyJobs({ field: { track: 'sales', roleId: null }, place: cairo, avoid: { roleIds: ['sales_rep'] } }, posts, now, new Set()).map(j => j.vacancyId), ['shop']);
  assert.deepEqual(posts.filter(j => !avoidsJob(null, j)).length, 4);
}
// ── Campaign 2026-12-22: what customers really typed (no names) ──
const gov = (text: string) => searchChoices(text).place?.governorate ?? searchChoices(text).place?.metro ?? null;
for (const [text, want] of [['المبيعات ميت غمر دقهليه', 'dakahlia'], ['انا من الممصورة', 'dakahlia'], ['من مدينه السنبلاوين', 'dakahlia'], ['المنوفيه مركز منوف', 'monufia'],
  ['من القليوبية المرج الجديدة', 'cairo'], ['الشيخ زايد', 'giza'], ['October', null], ['اكتوبر', 'giza'], ['شبرا مصر', 'cairo'], ['من شبرا الخيمه', 'qalyubia'],
  ['بدوّر على شغل فى الزقازيق', 'sharqia'], ['لو هتشوفلي شغل ف مصر تمام', 'greater_cairo'], ['الترقيه كويسة', null], ['عايز اعرف الدنيا ماشية ازاي', null]] as const) {
  assert.equal(gov(text), want, text);
}
assert.equal(searchChoices('محتاج شغل في السعودية').abroad, true);
// Campaign Dec 22: past work abroad is experience, not a wish to travel.
for (const text of ['عندي خبره في الزراعه علشان انا كنت مهندس زراعي في السعوديه', 'كنت شغال محاسب في دبي ٣ سنين'])
  assert.equal(searchChoices(text).abroad, undefined, text);
for (const text of ['كنت محاسب في دبي وعايز ارجع', 'بدوّر على شغل في الرياض وعندي خبره']) assert.equal(searchChoices(text).abroad, true, text);
for (const text of ['أي محافظة', 'اي محافظه', 'ايوه عادي في القاهرهوالجيزه'])
  assert.deepEqual(searchChoices(text).place, { governorate: null, metro: 'greater_cairo' }, text);
assert.equal(searchChoices('افضل في الواحات').place?.governorate, 'new_valley');
assert.equal(searchChoices('المنوفيه \nحاصله علي كليه تربيه جامعه القاهره رياض الأطفال').place?.governorate, 'monufia');
assert.equal(searchChoices('خريج تجارة جامعة عين شمس من الجيزة').place?.governorate, 'giza');
const track = (text: string) => searchChoices(text).field?.track ?? null;
for (const [text, want] of [['كول سنتر عربي من التجمع', 'customer_service'], ['شغل مثلا ارد على رسايل', 'customer_service'], ['مدخل بيانات من المنيب جيزه', 'hr_admin'],
  ['خبرة في الحسابات من الجيزة', 'accounting'], ['مسؤل صرف فى مخازن الجيزه', 'supply_chain'], ['انا كونت كريتور ومدوريتور', 'customer_service'], ['موظف اداري', 'hr_admin'],
  ['مندوب تسليم', 'driving'], ['مندوب توصيل', 'driving'], ['سواق درجة تانية من المنصورة', 'driving'], ['امن معلومات', 'tech'], ['الامن الصناعي', 'engineering'], ['مدير تسويق', 'marketing']] as const) {
  assert.equal(track(text), want, text);
}
// #146: most of what the campaign's customers were told is «not available» is served now.
for (const text of ['تمريض خاص', 'فني جبس بورد محافظه القليوبيه']) assert.ok(outsideCurrentFields(text), text);
for (const [text, role] of [['عامل', 'trd_production'], ['شغل عامل', 'trd_production'], ['السباكه', 'trd_plumber'], ['امن بنات', 'sec_guard'], ['سائق رخصة تانية', 'drv_driver'], ['نظافه من الجيزه', 'srv_cleaner'],
  ['مدير مطعم فاست فوود', null], ['كاشير', 'hsp_cashier'], ['مندوب تسليم', 'drv_delivery'], ['بارستا من شبين القناطر', 'hsp_waiter']] as const) {
  assert.ok(!outsideCurrentFields(text), text); assert.equal(searchChoices(text).field?.roleId, role, text);
}
for (const text of ['انا حاصله ع معهد فني تجاري', 'معايا دبلوم فني', 'بدور على شغل', 'مبيعات في القاهرة', 'امن معلومات'].slice(0, 4)) assert.ok(!outsideCurrentFields(text), text);
// Campaign 2026-12-23: the city first, a filler glued to the number, a misspelt «مدينة», and a licence next to a degree.
assert.deepEqual([menuPick('اسكندريه 2')?.n, menuPick('القاهرة رقم 3')?.n, menuPick('طب5\nمحافظه المنوفيه')?.n, menuPick('طب 5')?.n], [2, 3, 5, 5]);
for (const text of ['خبره 2', 'عندي خبره القاهره 3', 'عايز 3 فرص', 'مدينة 6 اكتوبر', 'موافق 1']) assert.equal(menuPick(text), null, text);
assert.equal(searchChoices('القاهره مدنيه بدر').field, undefined); assert.equal(searchChoices('القاهره مدنيه بدر').place?.governorate, 'cairo');
assert.equal(searchChoices('مهندسة مدنيه القاهره').field?.roleId, 'eng_civil');
assert.ok(!outsideCurrentFields('دبلوم تجاره 35سنه مركز ديرمواس محافظة المنيا رخصه قياده 3')); for (const text of ['رخصه قياده خاصه القاهره', 'دبلوم صنايع سواق رخصه قياده']) assert.equal(searchChoices(text).field?.roleId, 'drv_driver', text);
assert.equal(searchChoices('انا عايزه ارد مثلا علي رسايل او ارد علي مكلمات').field?.track, 'customer_service');
assert.ok(!outsideCurrentFields('عامل ايه'));
assert.equal(searchChoices('ميكانيكا سيارات في الجيزة').field?.roleId, 'trd_mechanic'); assert.equal(searchChoices('مهندس ميكانيكا سيارات').field?.track, 'engineering');
assert.equal(searchChoices('اشتغل غفره').field?.roleId, 'sec_guard'); assert.equal(searchChoices('الميكانيك السيارات').field?.roleId, 'trd_mechanic');
for (const text of ['منا بقول في مجال النسيج', 'وظيفه عامل بنزينه في الجيزه', 'بيبي سيتر', 'رعايه مسنين']) assert.ok(outsideCurrentFields(text), text);
for (const text of ['هندسة ميكانيكا', 'مهندس صيانة']) assert.ok(!outsideCurrentFields(text), text);
for (const text of ['عايز شغل عامل في القاهرة', 'عامل في الجيزة']) assert.equal(searchChoices(text).field?.roleId, 'trd_production', text);
for (const title of ['خدمة عملاء - الشغل مش من البيت', 'مبيعات مش عن بعد']) assert.ok(!isRemoteTitle(title), title);
assert.ok(isRemoteTitle('خدمة عملاء من البيت'));
for (const title of ['تجميعة الوظائف اليومية — مطلوب خدمة عملاء', 'تجميع وظايف اليوم']) assert.ok(isJobDigest(title), title);
for (const text of ['خبرتي ١٠ سنين؟', 'خبرتي ١٠ سنين ❌']) assert.equal(statedYears(text), null, text);
for (const [text, years] of [['الخبره 10سنين', 10], ['لا خبره 10', 10], ['خبرتي ٦ سنين', 6], ['عندي 4 سنين خبرة', 4], ['خبرتي ٦ سنين وساكن في الجيزة', null], ['لا انا عندي 25 سنه خبره 10 سنين', null],
  ['عمري 30 سنه', null], ['خبره 99', null]] as const) assert.equal(statedYears(text), years, text);
for (const [text, years] of [['محاسب خبرة 4 سنين في القاهرة', 4], ['أنا محاسب سني 25 سنة، خبرة 3 شهور', null], ['عمري 30 سنة وعندي خبرة 6 سنين', 6], ['عندي 25 سنة، خبرة 3 شهور', null],
  ['عندي 25 سنة، خبرة ست شهور', null], ['العمر 25 سنة، خبرة ست شهور', null], ['عندي 25 سنة خبرة 3 شهور', null], ['عندي 5 سنين خبرة، 3 منهم في البنك', 5], ['محاسب خبرة في البنوك، 4 سنين', 4],
  ['عندي 10 سنين خبرة', 10], ['عندي 25 سنه وعايز شغل', null], ['من غير خبرة', 0]] as const) assert.equal(yearsOfWork(text), years, text);
// Exclusions: they asked for anything but these and got exactly these.
assert.deepEqual(searchChoices('محتاجة شغل اون لاين غير التسويق والمبيعات'), { excluded: ['marketing', 'sales'] });
assert.deepEqual(searchChoices('انا عايز شغل بره مجال المبيعات').excluded, ['sales']);
assert.equal(gov('بولاق دكرور'), 'giza'); assert.equal(track('رد علي العملاء'), 'customer_service');
assert.deepEqual(searchChoices('مبيعات لا').excluded, ['sales']); assert.equal(track('مبيعات لا'), null);
assert.equal(track('اشتغلت كذا حاجة غير المحاماه سكرتارية واستقبال'), 'hr_admin');
for (const [text, want] of [['محلات ملابس', 'sales'], ['بعرف ابيع كويس', 'sales'], ['شغل محل في الجيزة', 'sales']] as const) assert.equal(track(text), want, text);
for (const [text, role] of [['أنا لحام كهرباء', 'trd_welder'], ['نجار مسلح', 'trd_carpenter'], ['فني كهرباء', 'trd_electrician']] as const) assert.equal(searchChoices(text).field?.roleId, role, text);
assert.equal(track('مهندس كهرباء'), 'engineering');
for (const text of ['فني او مهني او تركيبات', 'كنت بشتغل مشرفه في مدارس انترناشيونال']) assert.ok(outsideCurrentFields(text), text);
for (const [text, role] of [['شيف جزار اسماك', 'hsp_chef'], ['يدور علي شغل بوفيه', 'srv_office_boy'], ['مشرف قسم مخبوزات في القاهره', 'hsp_chef'], ['انا اشراف هوس في مستشفي خاص', 'hsp_housekeeping'], ['فني صيانه تكييفات', 'trd_hvac'],
  ['مجال النجاره من المكن', 'trd_carpenter'], ['بدور على شغل بالسيارة', 'drv_driver']] as const) { assert.ok(!outsideCurrentFields(text), text); assert.equal(searchChoices(text).field?.roleId, role, text); }
for (const text of ['ممكن خدمه عملاء بس عربي فقط', 'كول سنتر عربي', 'انا مش بفهم انجليزي عايزه حاجه بالعربي', 'خدمة عملاء عربي من البيت']) assert.ok(arabicOnly(text), text);
for (const text of ['بجيد العربي والانجليزي', 'والإنجليزية متوسطه']) assert.ok(!arabicOnly(text), text);
for (const text of ['اي حاجه', 'اوافق ع اي', 'بدور على شغل في اي مجال']) assert.ok(anyWork(text), text);
for (const text of ['تقلي مبتدأ', 'ست بيت', 'اول مرة اشتغل', 'معايا دبلوم تجاره', 'طالبه']) assert.ok(starter(text), text);
for (const text of ['هو المتاح شغل ايه', 'اية الشغل المتاح حاليا']) assert.ok(asksWhatIsAvailable(text), text);
assert.ok(picksListedJob('عجبتني التانية')); assert.ok(!picksListedJob('ورينى كدة الاول')); assert.ok(!picksListedJob('لما نشوف الشغل الاول'));
// The numbered menu: the same order as the message, alone or with a city; an address or years are never a choice.
const menuLines = JOB_FIELDS_MENU.split('\n');
assert.deepEqual(menuLines.slice(0, 9).map((_, i) => menuPick(String(i + 1))?.field.track),
  ['accounting', 'sales', 'customer_service', 'hr_admin', 'hr_admin', 'marketing', 'tech', 'engineering', 'supply_chain']);
// #146: the last line has no numbers; each name on it, alone or with a city, opens its field.
assert.equal(menuLines.length, 10); assert.ok(menuLines[9].startsWith('أو اكتب: '));
const named = menuLines[9].replace('أو اكتب: ', '').split('، ');
assert.deepEqual(named.map(name => searchChoices(name).field?.track), ['security', 'driving', 'hospitality', 'services', 'trades', 'trades']);
for (const name of named) for (const said of [`${name} الجيزة`, `عايز ${name} في القاهرة`]) { const got = searchChoices(said); assert.equal(got.field?.track, searchChoices(name).field?.track, said); assert.ok(got.place, said); }
for (const [text, n, alone] of [['3', 3, true], ['٣', 3, true], ['3️⃣', 3, true], ['رقم 3', 3, true], ['3 الجيزة', 3, false], ['3-الجيزه', 3, false], ['2 و 3', 2, true], ['4 من البيت', 4, false]] as const) {
  const pick = menuPick(text); assert.equal(pick?.n, n, text); assert.equal(pick?.alone, alone, text);
}
for (const text of ['6 اكتوبر', '3 سنين خبرة', '15 مايو', '10', '01000000000', '5 ساعات']) assert.equal(menuPick(text), null, text);
// «أي حاجة»: one job from each beginner field in turn; never a manager, a foreign language or a post reserved for others.
const mixed = [job('cs1', { title: 'Call Center Agent' }), job('cs2', { title: 'Customer Service Representative' }), job('sale', { title: 'Sales Representative' }),
  job('desk', { title: 'Secretary' }), job('boss', { title: 'Sales Manager' }), job('greek', { title: 'Customer Service - Greek Speaking' }), job('acc', {}),
  job('reserved', { title: 'Call Center Agent - Disability Hiring' })];
const any = { field: { track: 'customer_service', roleId: null }, place: cairo, any: true } as const;
assert.deepEqual(nearbyJobs(any, mixed, now, new Set()).map(j => j.track), ['customer_service', 'sales', 'hr_admin', 'customer_service']);
assert.deepEqual(nearbyJobs({ ...any, excluded: ['sales'] }, mixed, now, new Set()).map(j => j.track), ['customer_service', 'hr_admin', 'customer_service']);
// «عربي بس» hides posts that name English; without it they come last.
const langs = [job('en', { title: 'Customer Service Agent (English)' }), job('ar', { title: 'Customer Service Agent', earliestMs: now - 5 * hour }),
  job('digest', { title: 'تجميع وظائف اليوم — خدمة عملاء' }), job('level', { title: 'Customer service B1+/B2 Grads', earliestMs: now - 2 * hour })];
const cs = { field: { track: 'customer_service', roleId: 'cs_agent' }, place: cairo } as const;
assert.deepEqual(nearbyJobs(cs, langs, now, new Set()).map(j => j.vacancyId), ['ar', 'en', 'level']);
assert.deepEqual(nearbyJobs({ ...cs, arabicOnly: true }, langs, now, new Set()).map(j => j.vacancyId), ['ar']);
// What they say about their own work is no question; a question about pay is no payroll job.
for (const said of ['عندي خبرة 5 سنين في شغل المحاسبة', 'محاسب تكلفة خبرة سنتين', 'بعرف ازاي اتعامل مع العملاء في المبيعات']) assert.equal(tellsWork(said), true, said);
for (const [said, governorate] of [['محاسب مش عايز غير القاهره', 'cairo'], ['محاسب مفيش غير القاهره', 'cairo'], ['محاسب بلاش القاهرة والجيزة عايز اسكندرية', 'alexandria'], ['بلاش القاهرة وعايز الجيزة', 'giza']] as const) assert.equal(searchChoices(said).place?.governorate, governorate, said);
for (const said of ['انا في مصر وعايز شغل في السعوديه محاسب', 'انا مقيم في السعوديه ومش في مصر محاسب']) assert.equal(searchChoices(said).abroad, true, said);
for (const said of ['محاسب من السودان مقيم في مصر عايز شغل', 'كنت في السعودية ورجعت مصر وعايز شغل محاسب']) assert.ok(!searchChoices(said).abroad, said);
for (const said of ['how does it work', 'الجيميل مش شغال', 'الايميل مش شغال عندي', 'المحاسبة بكام', 'محاسب', 'شغل المحاسبة ده فين', 'عايز اعرف وظايف المحاسبة']) assert.equal(tellsWork(said), false, said);
assert.equal(searchChoices('المرتبات كام').field, undefined); assert.equal(searchChoices('المرتبات قليلة').field, undefined); assert.equal(searchChoices('عندي خبرة في شغل المرتبات').field?.track, 'accounting');
for (const said of ['شغل بره مصر', 'عايز شغل خارج مصر', 'عايز اسافر']) assert.equal(searchChoices(said).abroad, true, said);
for (const said of ['عايز اسافر اسكندرية', 'كنت شغال بره مصر ورجعت', 'مش عايز شغل بره مصر']) assert.ok(!searchChoices(said).abroad, said);
// 1,850 real messages, Dec 23. Letters glued to a field or a city, the numbers of the menu inside words, and trades Sanad does not serve.
for (const [said, governorate] of [['عايز شغل فى الضرايب بسوهاج', 'sohag'], ['يكون لسيوط أو للوادي', 'assiut'], ['باسوان', 'aswan'], ['وطنطا', 'gharbia']] as const) assert.equal(searchChoices(said).place?.governorate, governorate, said);
assert.equal(searchChoices('عاوزة بأكتوبر').place?.metro, 'greater_cairo'); assert.equal(searchChoices('اشتغلت من ٢٠٠٦ حتي أكتوبر ٢٠٢٤').place, undefined); assert.equal(searchChoices('لحد اكتوبر').place, undefined);
for (const [said, track] of [['عندى خبرة بخدمه العملاء', 'customer_service'], ['اوالمخازن', 'supply_chain'], ['للمبيعات', 'sales']] as const) assert.equal(searchChoices(said).field?.track, track, said);
for (const said of ['تغطى تكاليف المعيشة', 'بيانات', 'بسمة', 'وليد', 'لبنى']) assert.equal(searchChoices(said).field, undefined, said);
for (const [said, role] of [['صيانه', 'trd_mechanic'], ['جوده', 'trd_quality'], ['السوبرماركت', 'hsp_cashier'], ['انا كبابجي', 'hsp_chef'], ['اوامن', 'sec_guard'], ['بريستا من المنصوره', 'hsp_waiter']] as const) assert.equal(searchChoices(said).field?.roleId, role, said);
for (const said of ['اخصائي اجتماعي', 'زراعة', 'عايزه عيادات', 'أنا عاوزة بمدرسة']) assert.equal(outsideCurrentFields(said), true, said);
for (const said of ['مش شرط سواق', 'خريجة زراعة قسم وقاية', 'ليسانس آداب علم نفس', 'شغالة في شركة', 'صيانة هاردات ولاب توب', 'اوقات الشغل', 'المعيشة صعبة']) assert.equal(outsideCurrentFields(said), false, said);
for (const [said, n] of [['وممكن رقم 3', 3], ['طب لو 3او 4', 3], ['2 أو 9ممكن', 2], ['1الي 4', 1], ['عباره عن رقم 3', 3], ['الجيزة3', 3], ['ورقم 9', 9], ['2/9 اوسائق خاص', 2], ['او 5 اسوان ادفو', 5]] as const) assert.equal(menuPick(said)?.n, n, said);
for (const said of ['اكتوبر 6', '6 اكتوبر', 'عندي 3 عيال', 'من 7الي 4', '3 سنين خبرة', 'مواليد 2']) assert.equal(menuPick(said), null, said);
for (const said of ['من السودان', 'بس في الخارج', 'اسافر', 'رياض', 'موجد با رياض']) assert.equal(searchChoices(said).abroad, true, said);
for (const said of ['انا من شارع السودان', 'رياض اطفال', 'نفسي اسافر بس دلوقتي عايز شغل محاسب', 'كنت شغال بره مصر ونزلت وعايز شغل هنا']) assert.ok(!searchChoices(said).abroad, said);
for (const said of ['محتاج عربي', 'ممكن عربي', 'عايز اكونت عربي']) assert.equal(arabicOnly(said), true, said);
for (const said of ['محتاج عربيه', 'عندي عربيه وعايز شغل', 'مدرس عربي وانجليزي']) assert.equal(arabicOnly(said), false, said);
for (const said of ['مؤهل متوسط', 'انا المؤهل ابتدائي', 'مش معايا موهل', 'ينفع بدون مؤهل']) assert.equal(starter(said), true, said);
for (const said of ['ليس لي مجال', 'المهم أحصل علي عمل']) assert.equal(anyWork(said), true, said);
// Campaign 2026-12-23: «كفرالشيخ» and «غربيه» got the city question again. Every governorate, typed joined, without «ال» and with either ه or ة.
for (const id of GOVERNORATE_IDS) {
  const name = GOVERNORATE_LABEL_AR[id], bare = name.split(' ').map(word => word.replace(/^ال/u, '')).join(' ');
  for (const form of new Set([name, bare, name.replace(/ /gu, ''), bare.replace(/ /gu, '')].flatMap(said => [said, said.replace(/ة/gu, 'ه'), said.replace(/ه$/u, 'ة')])))
    for (const said of [form, `محاسب ${form}`, `ساكن في ${form}`]) assert.equal(searchChoices(said).place?.governorate, id, said);
}
for (const said of ['حي غربي', 'مطبخ غربي', 'غربي', 'شرقي', 'بحري', 'ساحل', 'حلويات شرقية', 'حلويات غربيه', 'موسيقى شرقيه', 'ملابس غربية', 'كفر', 'الشيخ', 'وادي', 'جديد', 'احمر', 'جنوب', 'شمال', 'بني', 'عربيه', 'غريبه', 'تجربه'])
  assert.equal(searchChoices(said).place, undefined, said);
assert.equal(searchChoices('منيا').place?.governorate, 'minya'); assert.equal(searchChoices('منيا القمح').place?.governorate, 'sharqia');
console.log('✓ Local job suggestions respect role, area, eligibility and expiry');
