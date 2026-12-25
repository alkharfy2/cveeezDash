import './sanad-test-guard';
import assert from 'node:assert/strict';
import { hasForeignWorkplace, listedGovernorates, placeFromChannel, placeMatches, reconcileWorkplace, resolvePlace } from '../sanad/jobs/places';
import { normalizePosting } from '../sanad/jobs/normalize';
import { normalizeCompany } from '../sanad/jobs/fingerprint';
import { displayJobTitle } from '../sanad/jobs/roles';
import { identityEvidence } from '../sanad/jobs/store';
import { telegramPosting } from '../sanad/jobs/collect';
import { telegramMessageToPosting } from '../sanad/sources/telegram';
import { placeLabelAr } from '../sanad/match/reasons';

/** #159 (owner, 2026-12-24): jobs outside Cairo and worker jobs were collected and never shown. The posts are real ones, shortened. */
const now = Date.parse('2026-12-24T10:00:00Z');
const post = (text: string, home?: Parameters<typeof telegramPosting>[1]) => telegramPosting(telegramMessageToPosting({ channel: 'TestJobs', id: '1', postedAtMs: now - 3_600_000, text }, now), home);
const where = (text: string) => { const { place } = post(text); return place.governorates ?? place.governorate; };

// ── One place, named by its town ──
for (const [text, want] of [
  ['مطلوب كاشير للعمل بسمالوط', 'minya'], ['مطلوب مندوب في ميت غمر', 'dakahlia'], ['مطلوب محاسب للعمل في منيا القمح', 'sharqia'], ['فرصة عمل بفندق في مرسى علم', 'red_sea'],
  ['Hotel receptionist – Marsa Alam', 'red_sea'], ['مطلوب موظف بمول في كفر الدوار', 'beheira'],
] as const) assert.equal(where(text), want, text);
// Words that are a town only inside a list, or for a customer: a class, a month, a person.
for (const text of ['مطلوب محاسب لبدء العمل في شهر اكتوبر', 'مطلوب مدرس الصف الأول', 'مطلوب مشرف الدور العاشر']) assert.equal(where(text), null, text);

// ── Several places: the post serves each of them, and nobody else ──
assert.deepEqual(where('مطلوب مندوبين مبيعات\n📍 أماكن العمل: قنا – سوهاج – الغردقة'), ['red_sea', 'sohag', 'qena']);
assert.deepEqual(where('Customer service agents\n📍 Work Locations:\nCairo | Giza | Alexandria | Hurghada'), ['cairo', 'giza', 'alexandria', 'red_sea']);
assert.deepEqual(where('مطلوب موظفات مبيعات بفرع النزهة الجديدة – القاهرة / المنصورة / العاشر من رمضان'), ['cairo', 'sharqia', 'dakahlia']);
assert.equal((where('مطلوب للتعيين مندوبي مبيعات بجميع محافظات مصر') as string[]).length, 27);
assert.deepEqual(where('مطلوب مدير مبيعات لمنطقة الصعيد'), ['beni_suef', 'minya', 'assiut', 'sohag', 'qena', 'luxor', 'aswan']);
for (const text of ['فروعنا في جميع المحافظات', 'مطلوب محاسب لشركة شحن توصيل لجميع المحافظات', 'مطلوب محاسب. خدماتنا تغطي منطقة الصعيد', 'مطلوب سائق على طريق القاهرة – الإسكندرية الصحراوي'])
  assert.deepEqual(listedGovernorates(text), [], text);
// The stated workplace outranks the company's branches, and a residents' list says who may apply.
assert.equal(where('مطلوب محصلين لشركة\n📍 مكان العمل: أسيوط – أبراج التجاريين.\nالتقديم لفروع الشركة بالقاهرة والإسكندرية وأسيوط.'), 'assiut');
assert.equal(where('تعلن شركة أجهزة كهربائية بأسوان عن حاجتها لأخصائي جودة\nالشروط:\n- السن من 28 إلى 40\n- من سكان (أسوان – الأقصر – قنا – سوهاج).'), 'aswan');
assert.deepEqual(where('مطلوب أخصائي جودة\n- من سكان (المنصورة – طنطا).'), ['dakahlia', 'gharbia']);
// A place the source gave is not widened by a list further down.
const cairo = resolvePlace('Cairo, Egypt');
assert.equal(reconcileWorkplace(cairo, 'محاسب', 'فروعنا: طنطا – المنصورة – أسيوط').governorates, undefined);

const list = reconcileWorkplace(resolvePlace(null), 'مندوب مبيعات', 'أماكن العمل: القاهرة – طنطا – أسيوط');
const serves = (governorate: Parameters<typeof placeMatches>[0]['governorate'], metro: Parameters<typeof placeMatches>[0]['metro'] = null) => placeMatches({ governorate, metro }, list);
assert.deepEqual([serves('gharbia'), serves('assiut'), serves('giza', 'greater_cairo'), serves('minya'), serves('alexandria', 'alexandria')], [true, true, true, false, false]);
assert.ok(placeLabelAr(list, 'assiut')!.startsWith('أسيوط'), 'their own governorate is the one they read');

// ── A local channel ──
assert.deepEqual([post('مطلوب كاشير خبرة. 01012345678', 'minya').place.governorate, post('مطلوب كاشير بالقاهرة. 01012345678', 'minya').place.governorate,
  post('مطلوب خدمة عملاء من البيت. 01012345678', 'minya').place.governorate, post('مطلوب كاشير للعمل بالسعودية', 'minya').place.governorate], ['minya', 'cairo', null, null]);
assert.equal(placeFromChannel(resolvePlace(null), 'alexandria').metro, 'alexandria');

// ── Who the advertiser is, when the ad names nobody ──
const id = (text: string) => identityEvidence(post(text));
const phone = id('مطلوب سائق بالمنيا للتواصل 01012345678');
assert.ok(phone.contactKey && !phone.textKey && !JSON.stringify(phone).includes('01012345678'), 'the number itself is not kept in the identity');
for (const same of ['مطلوب عامل بالمنيا ٠١٠١٢٣٤٥٦٧٨', 'مطلوب عامل بالمنيا +20 101 234 5678', 'مطلوب عامل 0101-234-5678', 'مطلوب عامل 00201012345678']) assert.equal(id(same).contactKey, phone.contactKey, same);
assert.notEqual(id('مطلوب سائق بالمنيا للتواصل 01112345678').contactKey, phone.contactKey);
const mail = id('مطلوب محاسب بطنطا ابعت CV على Tanta.Jobs@gmail.com');
assert.equal(mail.contactKey, id('مطلوب سكرتيرة بطنطا ابعت CV على tanta.jobs@gmail.com').contactKey);
assert.equal(id('مطلوب محاسب ابعت CV على jobs@factory-example.com').applyDomain, 'factory-example.com', 'a company address stays the stronger identity');
const bare = id('مطلوب محاسب بطنطا. التقديم من اللينك https://forms.gle/abc');
assert.ok(bare.textKey && !bare.contactKey, 'an ad with nothing but its text is shown and never allocated');
const named = (employerName: string) => identityEvidence(normalizePosting({ ...telegramMessageToPosting({ channel: 'TestJobs', id: '2', postedAtMs: now, text: 'مطلوب عمال' }, now), employerName }));
assert.deepEqual([named('مصنع النور').contactKey, named('مصنع النور').textKey, !!named('مصنع النور').nameKey], [undefined, undefined, true]);
for (const nobody of ['غير معلن', 'شركة غير معلنة', 'شركة (الاسم غير مذكور)', 'Confidential']) assert.equal(normalizeCompany(nobody).confidential, true, nobody);

for (const [title, want] of [['وظائف اسيوط - مطلوب كاشير (بدون خبرة)', 'مطلوب كاشير (بدون خبرة)'], ['وظائف العاشر من رمضان - مطلوب عمال إنتاج فى مصنع', 'مطلوب عمال إنتاج فى مصنع'], ['وظائف محاسبين - القاهرة', 'وظائف محاسبين - القاهرة']])
  assert.equal(displayJobTitle(title), want);

// Indeed files a few foreign ads under Cairo (2026-12-25): one in Dutch that never names Egypt is not here. A German-speaking job in Cairo is.
const dutch = 'Wat wij jou bieden: een salaris conform cao, een vast contract en goede begeleiding. Je bent verantwoordelijk voor het laden en lossen. Wij vragen een rijbewijs C, en je woont niet ver van onze vestiging. Stuur jouw cv naar ons op, dan nemen wij contact met je op.';
assert.equal(hasForeignWorkplace('Chauffeur C ochtend- of middagdienst', dutch), true);
assert.equal(hasForeignWorkplace('Kundenberater', 'Wir suchen für unser Team in Kairo einen Kundenberater. Sie sprechen Deutsch und arbeiten mit unserem Team. Wir bieten Ihnen das Gehalt, die Schulung und den Transport für die Schicht, und wir freuen uns auf Sie.'), false);
for (const english of ['Van driver for our die casting and sheet metal plant. You will be responsible for loading the van, and for delivery to our clients.', 'مطلوب سائق فان للعمل بشركة نقل. des les van'])
  assert.equal(hasForeignWorkplace('Driver', english), false);
console.log('✓ job places: towns, lists, regions, local channels and nameless advertisers');
