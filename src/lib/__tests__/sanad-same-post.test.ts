import './sanad-test-guard';
import assert from 'node:assert/strict';
import { ownerAlertText } from '../gateway/sanad-handoff';
import { planAllocations, type AllocationJob, type AllocationProfile } from '../sanad/alloc/batch';
import * as copy from '../sanad/funnel/copy';
import { routingIntent, wantsLinkedin } from '../sanad/funnel/grammar';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import { nearbyJobs, saidGender } from '../sanad/funnel/job-search';
import type { FunnelServices, FunnelState, JobSearch, JobSuggestion } from '../sanad/funnel/types';
import { DEMO_MATCH_PROFILES } from '../sanad/match/fixtures';
import { matchJobFromVacancy } from '../sanad/match/job';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { postGender, samePost, titleGender, uniquePosts } from '../sanad/match/post-identity';
import { exclusionReasonAr } from '../sanad/match/reasons';
import { evaluateRequirements } from '../sanad/match/requirements';

const now = Date.parse('2026-12-25T10:00:00Z'), hour = 3_600_000;
const cairo = { governorate: 'cairo', metro: 'greater_cairo' } as const;
const requirements = { version: 'req-v4', source: 'code', gender: null, militaryRequired: false, nationalities: null, minYears: null, maxYears: null,
  certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] };
const job = (id: string, title: string, patch: Record<string, unknown> = {}) =>
  matchJobFromVacancy(id, { title, eligible: true, ambiguousIdentity: false, earliestMs: now - hour, employerId: `e_${id}`, requirements, ...cairo, ...patch });
const ids = (jobs: { vacancyId: string }[]) => jobs.map(j => j.vacancyId);
const acme = { employerNameKeys: ['شركه الاختبار'] }, other = { employerNameKeys: ['شركه تانيه'] };

// ── One ad under several ids (the shapes found on 2026-12-25) ──
{
  // The channel posted the same words three times; the employer is only in the text.
  const said = '📢 شغل من البيت بارت تايم | مبيعات وموارد بشرية 🏠 — شركة تجريبية بتطلب: — 1️⃣ مسؤول مبيعات هاتفية | Telesales Executive';
  const three = ['a', 'b', 'c'].map(id => job(id, said, { governorate: null, metro: null }));
  assert.deepEqual(ids(uniquePosts(three, j => j)), ['a']);
  // The site's copy names the employer, the channel's copy ends with the link. The named one stays, in the first one's place.
  const cleaner = 'مطلوب فورا عاملة نظافة منزليه لترتيب منزل سكني بحي تجريبي أربع أيام';
  const copies = [job('channel', cleaner + ' — https://example.test/app/x1'), job('between', 'عامل بوفيه'), job('site', cleaner, acme)];
  assert.deepEqual(ids(uniquePosts(copies, j => j)), ['site', 'between']);
  assert(samePost(copies[0], copies[2]));
  // Two companies with one short title are two jobs, and so is a named one next to an unnamed one.
  const agents = [job('one', 'Telesales Agent', acme), job('two', 'Telesales Agent', other), job('unnamed', 'Telesales Agent'), job('again', 'Telesales Agent', acme)];
  assert.deepEqual(ids(uniquePosts(agents, j => j)), ['one', 'two', 'unnamed']);
  // The same line twice, with nothing to tell them apart, reads as a repeat; in another city it does not.
  assert.deepEqual(ids(uniquePosts([job('x', 'عامل نظافة'), job('y', 'مطلوب عامل نظافة'), job('z', 'عامل نظافة', { governorate: 'giza' }), job('w', 'عامل نظافة', { governorate: null, metro: null })], j => j)), ['x', 'z', 'w']);
  assert.deepEqual(uniquePosts([], (j: never) => j), []);
}
// ── «ذكور فقط» and «عاملة نظافة» ──
{
  for (const title of ['عاملة نظافة', 'مطلوب عاملة نظافة', 'مطلوبة عاملة بوفيه ونظافة', 'مطلوب موظفة Tele Sales', 'سكرتيرة', 'بائعة', 'آنسات للعمل في مصنع']) assert.equal(titleGender(title), 'female', title);
  for (const title of ['عامل نظافة', 'عمال نظافة', 'موظف / موظفة استقبال', 'عامل أو عاملة نظافة', 'محاسبة', 'خياطة', 'مساعدة إدارية', 'مدرسة لغات', 'Telesales Agent', 'شباب وبنات للعمل']) assert.equal(titleGender(title), null, title);
  const men = job('men', 'عامل نظافة فرع المعادي', { requirements: { ...requirements, gender: 'male' } }), women = job('women', 'عاملة بوفيه', acme);
  assert.equal(postGender(men), 'male'); assert.equal(postGender(women), 'female');
  assert.equal(postGender(job('both', 'عاملة نظافة', { requirements: { ...requirements, conflicts: ['gender'] } })), null);
  const pool = [men, women, job('open', 'عمال نظافة', { ...other, earliestMs: now - 9 * hour })];
  const list = (gender?: 'male' | 'female') => ids(nearbyJobs({ field: { track: 'services', roleId: null }, place: cairo, ...(gender ? { gender } : {}) }, pool, now, new Set()));
  assert.deepEqual(list('female').sort(), ['open', 'women']); assert.deepEqual(list('male').sort(), ['men', 'open']);
  assert.equal(list()[0], 'open', 'open to both comes first while nobody said who is asking'); assert.equal(list().length, 3);
  // The matcher behind the free matches and the paid lists.
  const base = DEMO_MATCH_PROFILES[0], ctx = { nowMs: now, policy: DEFAULT_MATCH_POLICY };
  const check = (gender: 'male' | 'female' | null) => evaluateRequirements({ ...base, gender }, women, ctx).checks.find(c => c.id === 'gender')!;
  assert.equal(check('male').status, 'fail'); assert.equal(check('female').status, 'pass');
  assert.equal(check(null).status, 'pass', 'an unknown gender is not asked about for a title alone');
  assert.equal(exclusionReasonAr(check('male'), women), 'طالبين بنات بس');
  const items = [{ titleAr: 'عامل نظافة', employerAr: null, placeAr: 'القاهرة', onlyFor: 'male' as const }, { titleAr: 'عاملة بوفيه', employerAr: null, placeAr: 'القاهرة', onlyFor: 'female' as const }, { titleAr: 'عمال نظافة', employerAr: null, placeAr: 'القاهرة' }];
  const text = copy.jobSuggestionsAr(items);
  assert.match(text, /عامل نظافة — القاهرة \(للرجال بس\)\n/u); assert.match(text, /عاملة بوفيه — القاهرة \(للسيدات بس\)\n/u); assert.match(text, /عمال نظافة — القاهرة$/u);
}
// ── Who is asking: only their own unmistakable words ──
for (const said of ['عايزه شغل', 'انا محتاجه شغل قريب', 'عاوزة أي وظيفة', 'انا خريجة تجارة', 'انا ست وعندي ٤٠ سنة', 'محتاجة ضروري شغل', 'عاملة نظافة', 'شغل للسيدات', 'انا كنت مشرفة في مصنع', 'أنا أرملة'])
  assert.equal(saidGender(said), 'female', said);
for (const said of ['أنا راجل', 'انا شاب ٢٥ سنة', 'ذكر', 'خلصت الجيش', 'معفي من التجنيد', 'أديت الخدمة العسكرية']) assert.equal(saidGender(said), 'male', said);
for (const said of ['عايز شغل', 'بدور على شغل', 'انا في القاهرة', 'محتاجة شغل لجوزي', 'عايزة وظيفة لابني', 'عايز عاملة نظافة', 'الشغل ده عايزه', 'محاسبة', 'خياطة', 'نظافة', 'انا صنايعي خياطة', 'مدرسة', ''])
  assert.equal(saidGender(said), null, said);
// ── «لينكدإن»: Sanad tells them to write it, so it has to work ──
for (const said of ['لينكدإن', 'لينكدان', 'لينكد ان', 'LinkedIn', 'linked in', 'اللينكدإن', 'عايز لينكدإن', 'عايز اظبط اللينكدان', 'محتاج اعمل بروفايل لينكدان', 'ممكن تعملولي حساب على لينكدإن', 'تظبيط بروفايلي على LinkedIn', 'بكام اللينكدان', 'سعر بروفايل لينكدإن'])
  assert.equal(routingIntent(said), 'linkedin', said);
assert.equal(routingIntent('بكام'), 'price'); assert.equal(routingIntent('عايز CV ولينكدإن'), 'cv');
for (const said of ['الوظايف دي من لينكدإن؟', 'قدمت على لينكدإن كتير ومحدش رد', 'https://www.linkedin.com/in/someone', 'عندي حساب على لينكدان', 'بدور على شغل على لينكدإن'])
  assert.equal(wantsLinkedin(said), false, said);
// ── The owner's WhatsApp about it ──
{
  const base = { gatewayId: 'gw', handoffId: 'h', brandId: 'b', title: '📄 عميل محتاج LinkedIn', name: 'عميل تجريبي', label: 'عايز يظبط بروفايله على LinkedIn', link: '/dashboard/whatsapp?conversation=gw&channel=gateway' };
  const text = ownerAlertText({ ...base, reason: 'linkedin_request', clientPhone: '201000000000' });
  assert.match(text, /^📄 عميل محتاج LinkedIn\nالعميل: عميل تجريبي\nرقمه: \+201000000000\n/u); assert.match(text, /https:\/\/dash\.cveeez\.net\/dashboard\/whatsapp\?conversation=gw&channel=gateway$/u);
  assert.match(ownerAlertText({ ...base, reason: 'cv_request' }), /رقمه مش ظاهر/u);
  assert.doesNotMatch(ownerAlertText({ ...base, reason: 'payment', clientPhone: '201000000000' }), /رقمه/u);
}
// ── A paying customer gets one copy, today and tomorrow ──
{
  const profile = DEMO_MATCH_PROFILES.find(p => p.track === 'accounting')!;
  const customer: AllocationProfile = { convId: 'c1', scope: 'live', emailAllowed: true, dayRemaining: 5, blockedEmployerRoles: new Set(), profile: { ...profile, id: 'c1' } };
  const said = 'محاسب عام لشركة تجارية كبرى بالقاهرة الجديدة';
  const alloc = (id: string, held: string[] = [], title = said, description?: string): AllocationJob => ({ canonicalEmployerId: `e_${id}`, email: null, kit: { sourcePostingId: `p_${id}` }, needsApproval: false,
    slotsLeft: { live: 3, test: 3 }, heldBy: { live: held, test: [] },
    job: job(id, title, { roleId: 'acc_general', eligibleKit: true, governorate: profile.city.governorate, metro: profile.city.metro, skills: profile.skills, ...(description ? { description } : {}) }) });
  const plan = (jobs: AllocationJob[]) => {
    const refused: string[] = [], caps = Object.fromEntries(jobs.map(j => [`${j.canonicalEmployerId}|${j.job.roleId}`, 3]));
    const given = planAllocations({ profiles: [customer], jobs, backstopLeft: { live: { ...caps }, test: { ...caps } }, nowMs: now, policy: DEFAULT_MATCH_POLICY, onRefusal: (_, reason) => refused.push(reason) });
    return { given: ids(given), refused };
  };
  const today = plan([alloc('first'), alloc('copy'), alloc('different', [], 'محاسب عام لمصنع أغذية بمدينة نصر')]);
  assert.equal(today.given.length, 2, JSON.stringify(today)); assert(today.given.includes('different')); assert.deepEqual(today.refused, ['same_post']);
  assert.deepEqual(plan([alloc('held', ['c1']), alloc('repost')]), { given: [], refused: ['already_held', 'same_post'] });
  // Two unnamed shops with one short title are two chances, unless the text is the same too.
  const shop = 'مطلوب محاسب لمحل أدوات منزلية في مدينة نصر من الساعة العاشرة بمرتب ثابت', plant = 'مصنع بلاستيك بالعاشر يطلب محاسب تكاليف خبرة سنتين مواصلات وتأمينات ووجبة يومية';
  assert.equal(plan([alloc('s1', [], 'محاسب', shop), alloc('s2', [], 'محاسب', plant)]).given.length, 2);
  assert.equal(plan([alloc('s1', [], 'محاسب', shop), alloc('s2', [], 'محاسب', shop + ' للتواصل الآن')]).given.length, 1);
  assert.equal(plan([alloc('s1', [], 'محاسب'), alloc('s2', [], 'محاسب')]).given.length, 2);
}
// ── The conversation itself: what they said reaches the search, and an order reaches the owner at every step ──
async function main() {
  const women: JobSuggestion = { titleAr: 'عاملة نظافة', employerAr: null, placeAr: 'القاهرة', onlyFor: 'female' }, open: JobSuggestion = { titleAr: 'عمال نظافة', employerAr: null, placeAr: 'القاهرة' };
  const asked: JobSearch[] = [];
  const services = { async suggestJobs(query: JobSearch) { asked.push(structuredClone(query)); return query.gender === 'male' ? [open] : [open, women]; }, async offerTerms() { return null; },
    async moderatorActive() { return false; }, async priceTextAr() { return null; }, async paymentInstructionsAr() { return null; }, async paymentMethods() { return null; }, staffAnswers: () => false, async answerQuestion() { return null; } } as unknown as FunnelServices;
  let n = 0;
  const say = (state: FunnelState, text: string) => step(state, { kind: 'inbound', adLead: false, message: { id: `m${++n}`, atMs: now + n * 60_000, text, kind: 'text', file: null } } as never, services);
  const textOf = (r: Awaited<ReturnType<typeof say>>) => r.replies.map(x => x.kind === 'text' ? x.text : '').join('\n');
  const start = () => { const s = initialFunnelState({ nowMs: now - 60_000 }); s.stage = 'job_search'; return s; };

  let r = await say(start(), 'انا محتاجة شغل نظافة في القاهرة');
  assert.equal(asked.at(-1)?.gender, 'female'); assert.equal(r.state.heardGender, 'female');
  r = await say(start(), 'نظافة في القاهرة');
  assert.equal(asked.at(-1)?.gender, undefined); assert.match(textOf(r), /عاملة نظافة — القاهرة \(للسيدات بس\)/u); assert.deepEqual(r.state.jobSearch?.onlyFor, ['female']);
  const before = asked.length;
  const man = await say(r.state, 'أنا راجل'); // the list had a post for women: a new one, without it
  assert.equal(asked.length, before + 1); assert.equal(asked.at(-1)?.gender, 'male'); assert.doesNotMatch(textOf(man), /للسيدات/u); assert.equal(man.state.jobSearch?.onlyFor, undefined);
  const woman = await say(r.state, 'انا ست وعندي ٤٠ سنة'); // that list already fits her
  assert.equal(asked.length, before + 1, 'the same list is not sent twice'); assert.equal(woman.state.heardGender, 'female');

  for (const stage of ['routing', 'job_search', 'consent', 'refused', 'awaiting_cv', 'collecting'] as const) for (const [said, reason] of [['لينكدإن', 'linkedin_request'], ['عايز اعمل CV', 'cv_request']] as const) {
    const s = start(); s.stage = stage; if (['awaiting_cv', 'collecting'].includes(stage)) s.consent = { version: 'consent-v2', atMs: now, inboundId: 'c', reply: '1' };
    const out = await say(s, said); assert.equal(out.handoff?.reason, reason, `${stage}: ${said}`); assert.equal(out.handoff?.stays, undefined);
  }
  // At the offer Sanad goes on, and the owner hears once a day.
  const offer = start(); offer.stage = 'paywall'; offer.consent = { version: 'consent-v2', atMs: now, inboundId: 'c', reply: '1' };
  const first = await say(offer, 'عايز اظبط اللينكدان'); assert.deepEqual([first.handoff?.reason, first.handoff?.stays, first.state.owner], ['linkedin_request', true, 'sanad']); assert.match(textOf(first), /وصّلتها للفريق/u);
  const again = await say(first.state, 'لينكدإن'); assert.equal(again.handoff, null); assert.match(textOf(again), /وصّلتها للفريق/u);
  const cv = await say(offer, 'عايز اعمل CV'); assert.deepEqual([cv.handoff?.reason, cv.handoff?.stays, cv.state.owner], ['cv_request', true, 'sanad']);
  assert.equal((await say(offer, 'CV')).handoff, null, 'a bare «CV» names a file');
  console.log('✓ one ad once, posts for men or women, LinkedIn requests and the owner alert');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
