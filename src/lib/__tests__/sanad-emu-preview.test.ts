import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { buildFreePreview, shownJobs, suggestJobs } from '../sanad/funnel/preview';
import { jobTextHash, SANAD_JOB_BRIEFS_COLLECTION } from '../sanad/cv/job-brief';
import { previewMessageAr } from '../sanad/funnel/copy';
import { containsContact } from '../sanad/funnel/scrub';
import { normalizePosting } from '../sanad/jobs/normalize';
import { COL, upsertPosting } from '../sanad/jobs/store';
import { loadRecentMatchJobs } from '../sanad/match/pool';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { rankJobsForProfile } from '../sanad/match/rank';
import { DEMO_MATCH_PROFILES } from '../sanad/match/fixtures';
import type { SanadMatchProfile } from '../sanad/match/types';
import type { JobRequirements } from '../sanad/jobs/vocab';
import { periodKey } from '../sanad/budget/ledger';
import { sanadLog } from '../sanad/redact';

const NOW = Date.parse('2026-11-22T10:00:00+02:00');
const requirements: JobRequirements = {
  version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
  minYears: 1, maxYears: 4, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [],
};
const profile: SanadMatchProfile = DEMO_MATCH_PROFILES.find((p) => p.id === 'demo_cost_acc_2y')!;

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', 'Skipped preview: FIRESTORE_EMULATOR_HOST not set');
    return;
  }
  let searchHits = 0;
  let usageHits = 0;
  let quota = 100;
  let usageDown = false;
  const queries: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/usage') {
      usageHits++;
      if (usageDown) { res.writeHead(503).end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        data: { quotas: [{ name: 'Requests', remaining: quota }] },
      }));
      return;
    }
    assert.equal(url.pathname, '/jsearch/search-v2');
    const query = url.searchParams.get('query')!;
    queries.push(query);
    searchHits++;
    assert.equal(url.searchParams.get('country'), 'eg');
    assert.equal(url.searchParams.get('date_posted'), 'today');
    assert.equal(url.searchParams.get('num_pages'), '1');
    const cost = query.startsWith('cost accountant');
    // No email → no DNS lookup. All provider activity stays on this loopback server.
    const jobs = [0, 1].map((i) => ({
      job_id: `fake-${cost ? 'cost' : 'general'}-${i}`, job_title: cost ? 'Cost Accountant' : 'General Accountant',
      job_description: 'Accountant with 1-4 years experience. Excel. Apply on our website.',
      employer_name: `Synthetic ${cost ? 'Cost' : 'General'} ${i}`, employer_website: null,
      job_location: 'الجيزة', job_posted_at_timestamp: (NOW - 1000) / 1000,
      job_apply_link: `https://careers.synthetic.test/${cost ? 'cost' : 'general'}/${i}`, apply_options: [],
    }));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'OK', data: { jobs } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jsearch`;
  const projectId = `demo-sanad-preview-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId }, projectId);
  const db = getFirestore(app);
  const deps = { db, nowMs: NOW, pool: 'free' as const };
  const search = { apiKeys: ['synthetic'], baseUrl, caps: { total: 100, freePool: 20, anchorDay: 21 } };
  const vacancy = (over: Record<string, unknown> = {}) => ({
    title: 'محاسب تكاليف', roleId: 'acc_cost', governorate: 'giza', metro: 'greater_cairo',
    seniority: 'junior_1_3', earliestMs: NOW - 3_600_000, lastSeenMs: NOW,
    eligible: true, eligibleEmail: true, eligibleKit: false, ambiguousIdentity: false,
    employerId: 'synthetic', employerNameKeys: ['synthetic employer'], requirements, skills: ['excel'],
    nonEgypt: false, placeConflict: false, ...over,
  });
  async function seedThree(site: boolean) {
    const batch = db.batch();
    for (let i = 0; i < 3; i++) {
      const postingId = `posting_${i}`;
      batch.set(db.doc(`${COL.vacancies}/vacancy_${i}`), vacancy({
        earliestMs: NOW - (i + 1) * 3_600_000,
        title: i === 0 ? 'مطلوب محاسب تكاليف واتساب 01012345678' : 'محاسب تكاليف',
        employerNameKeys: i === 2 ? [] : [`synthetic employer ${i}`], employerId: `synthetic_${i}`,
        members: { [postingId]: { disposition: site && i === 1 ? 'kit' : 'email_auto' } },
      }));
      batch.set(db.doc(`${COL.postings}/${postingId}`), {
        channel: site && i === 1 ? 'site' : 'email', disposition: site && i === 1 ? 'kit' : 'email_auto',
        applyUrl: site && i === 1 ? 'https://careers.synthetic.test/apply' : null,
        applyEmail: `HR${i}@synthetic.test`, employerName: 'شركة تجريبية hr@synthetic.test',
        confidential: i === 2, description: 'must never be projected: extra@synthetic.test 01012345678',
      });
    }
    await batch.commit();
  }
  async function clearVacancies() {
    const docs = await db.collection(COL.vacancies).get();
    if (docs.empty) return;
    const batch = db.batch();
    docs.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
  }
  const ledgerRef = db.doc(`sanad_budget/jsearch_${periodKey(NOW, 21)}`);
  try {
    await seedThree(true);
    const before = await loadRecentMatchJobs(db, NOW);
    const expected = rankJobsForProfile(profile, before.jobs, { nowMs: NOW, policy: DEFAULT_MATCH_POLICY, mode: 'preview' });
    const first = await buildFreePreview({ ...deps, search }, profile);
    assert.equal(first.status, 'shown');
    assert.deepEqual(first.items.map((i) => i.vacancyId), expected.slice(0, 3).map((r) => r.vacancyId));
    assert.deepEqual(first.items.map((i) => i.rank), [1, 2, 3]);
    assert.equal(first.items.filter((i) => i.contact).length, 1);
    assert.equal(first.items[0].contact, null, 'higher-ranked email loses to a site'); assert.equal(first.suited, 3);
    // An answer about these jobs may use the post's own words, never a way to apply; no post, no details.
    await db.doc(`${COL.postings}/posting_0`).update({ description: 'المرتب 8000 جنيه، من 9 لـ5. ابعت على hr@synthetic.test أو 01012345678 ' + 'تفاصيل '.repeat(400) });
    const said = await shownJobs(db, 'conv', ['vacancy_0', 'vacancy_1', 'gone']); assert.equal(said.length, 2);
    assert.doesNotMatch((await shownJobs(db, 'conv', ['vacancy_2']))[0], /the post says/u, 'a confidential employer may be named in the text');
    assert.match(said[0], / — the post says: .*8000 جنيه، من 9/u); assert.ok(said.every(line => !containsContact(line)), said.join('\n')); assert.ok(said[0].length < 900, String(said[0].length));
    await db.doc(`${COL.postings}/posting_0`).update({ description: 'must never be projected: extra@synthetic.test 01012345678' });
    assert.deepEqual(first.items[1].contact, { kind: 'url', value: 'https://careers.synthetic.test/apply' });
    assert.equal(first.items[0].titleAr, 'مطلوب محاسب تكاليف');
    assert.equal(first.items[0].employerAr, 'شركة تجريبية');
    assert.equal(first.items[2].employerAr, null);
    assert.deepEqual([searchHits, usageHits], [0, 0], 'enough cached matches → no provider calls at all');
    assert.equal((await ledgerRef.get()).exists, false, 'cache preview never reserves a budget');
    for (const item of first.items) {
      const { contact: _contact, ...display } = item;
      assert.equal(containsContact(JSON.stringify(display)), false);
      assert.deepEqual(Object.keys(item).sort(), ['rank', 'vacancyId', 'titleAr', 'roleAr', 'employerAr', 'placeAr', 'fresh', 'channel', 'reasonsAr', 'contact'].sort());
    }

    await db.doc(`${COL.vacancies}/vacancy_0`).update({ title: 'عنوان '.repeat(1000) });
    await db.doc(`${COL.postings}/posting_0`).update({ employerName: 'شركة '.repeat(1000) });
    const bounded = (await buildFreePreview(deps, profile)).items.find(item => item.vacancyId === 'vacancy_0')!;
    assert(bounded.titleAr.length <= 140); assert(bounded.employerAr!.length <= 100);
    await db.doc(`${COL.vacancies}/vacancy_0`).update({ 'members.unsafe': { disposition: 'drop' } });
    await db.doc(`${COL.postings}/unsafe`).set({ disposition: 'drop', flags: ['fee_request'], applyEmail: 'hr0@synthetic.test' });
    const conflict = await buildFreePreview(deps, profile);
    assert(!conflict.items.some(item => item.vacancyId === 'vacancy_0'), 'legacy same-route fee evidence blocks preview');
    await db.doc(`${COL.postings}/unsafe`).update({ applyEmail: 'unrelated@synthetic.test' });
    assert((await buildFreePreview(deps, profile)).items.some(item => item.vacancyId === 'vacancy_0'));
    // Review round 2, S2#13: another customer's preparation found a scam in the CURRENT text → hidden; a verdict on
    // older text (the posting changed since) is not evidence.
    const posting0 = (await db.doc(`${COL.postings}/posting_0`).get()).data()!;
    await db.doc(`${SANAD_JOB_BRIEFS_COLLECTION}/posting_0`).set({ textHash: jobTextHash(posting0.description), flags: ['scam_signals'] });
    assert(!(await buildFreePreview(deps, profile)).items.some(item => item.vacancyId === 'vacancy_0'), 'brief scam verdict blocks preview');
    await db.doc(`${SANAD_JOB_BRIEFS_COLLECTION}/posting_0`).update({ textHash: 'older-text' });
    assert((await buildFreePreview(deps, profile)).items.some(item => item.vacancyId === 'vacancy_0'), 'a stale verdict is not evidence');
    await db.doc(`${SANAD_JOB_BRIEFS_COLLECTION}/posting_0`).delete();

    // Real vacancy ids are hex hashes: 7 digits in a row inside the id must not read as a phone number.
    await clearVacancies();
    const hexId = 'ab1234567890cdef1234567890ab_1';
    await db.doc(`${COL.vacancies}/${hexId}`).set(vacancy({
      title: 'محاسب تكاليف أول', members: { posting_hex: { disposition: 'email_auto' } },
    }));
    await db.doc(`${COL.postings}/posting_hex`).set({
      channel: 'email', disposition: 'email_auto', applyEmail: 'hr@synthetic.test', employerName: 'شركة تجريبية', confidential: false,
    });
    const hex = await buildFreePreview(deps, profile);
    assert.equal(hex.items[0].vacancyId, hexId);
    assert.equal(hex.items[0].titleAr, 'محاسب تكاليف أول', 'the id never wipes the display fields');
    assert.equal(hex.items[0].employerAr, 'شركة تجريبية');
    await clearVacancies();

    // Only posts of another governorate: shown, and none of them is a reason to sell the search.
    for (const [governorate, metro, suited] of [['aswan', null, 0], ['giza', 'greater_cairo', 1]] as const) {
      await clearVacancies(); await db.doc(`${COL.vacancies}/far`).set(vacancy({ governorate, metro, members: { posting_hex: { disposition: 'email_auto' } } }));
      const far = await buildFreePreview(deps, profile); assert.equal(far.suited, suited, governorate + ': ' + JSON.stringify(far.items));
    }
    await clearVacancies();

    await seedThree(false);
    const emails = await buildFreePreview(deps, profile);
    const json = JSON.stringify(emails);
    assert.equal((json.match(/@/g) ?? []).length, 1);
    assert.equal(/https?:|www\.|\d{7,}/i.test(json), false);
    assert.deepEqual(emails.items[0].contact, { kind: 'email', value: 'HR0@synthetic.test' }, 'stored mailbox stays verbatim');
    assert.equal(emails.cacheOnly, true);

    // Ineligible members, missing postings, invalid site URLs and >10th members cannot supply proof.
    const invalidMembers = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`bounded_${String(i).padStart(2, '0')}`, { disposition: 'kit' }]));
    await clearVacancies();
    await db.doc(`${COL.vacancies}/bounded`).set(vacancy({ members: { ...invalidMembers, ignored: { disposition: 'drop' } } }));
    await db.doc(`${COL.postings}/bounded_00`).set({ channel: 'site', applyUrl: 'javascript:bad' });
    await db.doc(`${COL.postings}/bounded_10`).set({ channel: 'site', applyUrl: 'https://excluded.test/apply' });
    await db.doc(`${COL.postings}/ignored`).set({ channel: 'site', applyUrl: 'https://dropped.test/apply' });
    const noProof = await buildFreePreview(deps, profile);
    assert.equal(noProof.items[0].contact, null);
    assert.equal(noProof.items[0].employerAr, null);

    // The newest documents are selected before the stable vacancy-id traversal.
    await db.doc(`${COL.vacancies}/newest_z`).set(vacancy({ lastSeenMs: NOW + 1, members: {} }));
    assert.deepEqual((await loadRecentMatchJobs(db, NOW, { limit: 1 })).jobs.map((j) => j.vacancyId), ['newest_z']);
    await db.doc(`${COL.vacancies}/newest_z`).delete();
    const requestsBefore = searchHits;
    const denied = await buildFreePreview({ ...deps, search: { ...search, caps: { ...search.caps, freePool: 0 } } }, profile);
    assert.deepEqual([searchHits, denied.cacheOnly, denied.searchedPairs], [requestsBefore, true, 0]);

    const toppedUp = await buildFreePreview({ ...deps, search }, profile);
    assert.equal(toppedUp.items.length, 3);
    assert.equal(toppedUp.searchedPairs, profile.roleIds.length);
    assert.equal(toppedUp.cacheOnly, false);
    assert.deepEqual(queries, ['cost accountant jobs in Cairo', 'accountant jobs in Cairo']);
    assert.equal((await ledgerRef.get()).data()!.freeUsed, searchHits - requestsBefore);
    assert.ok(toppedUp.items.some((i) => i.titleAr === 'Cost Accountant'), 'new provider vacancies enter the ranked preview');
    const newPostings = await db.collection(COL.postings).where('source', '==', 'jsearch').get();
    assert.equal(newPostings.size, 4);
    assert.ok(newPostings.docs.every((d) => typeof d.data().description === 'string'));

    // Force top-up again but keep today's search cache: no requests or free-pool spend twice.
    await clearVacancies();
    await db.doc(`${COL.vacancies}/cached_one`).set(vacancy({ members: {} }));
    const spent = (await ledgerRef.get()).data()!.freeUsed;
    const cached = await buildFreePreview({ ...deps, search }, profile);
    assert.equal(cached.searchedPairs, 0);
    assert.equal(searchHits, requestsBefore + profile.roleIds.length);
    assert.equal((await ledgerRef.get()).data()!.freeUsed, spent);

    usageDown = true;
    assert.equal((await buildFreePreview({ ...deps, search }, profile)).cacheOnly, true);
    usageDown = false;
    quota = 0;
    assert.equal((await buildFreePreview({ ...deps, search }, profile)).cacheOnly, true);
    quota = 100;

    // #76: no exact match in Alexandria → the nearest open job of the same track is still shown, marked near.
    const empty = await buildFreePreview(deps, { ...profile, city: { governorate: 'alexandria', metro: 'alexandria' } });
    assert.deepEqual([empty.status, empty.cacheOnly, empty.items.map(i => [i.vacancyId, i.near])], ['shown', true, [['cached_one', true]]]);
    assert(previewMessageAr(empty).includes('في محافظة تانية، لو يناسبك الانتقال'));
    const engineer = await buildFreePreview(deps, { ...profile, track: 'engineering', roleIds: ['eng_civil'] });
    assert.deepEqual([engineer.status, engineer.items], ['none', []], 'another track is never used to fill the preview');

    // Campaign 2026-12-22: a customer with no English sees the posts that do not ask for it first; English never hides one.
    await clearVacancies(); await seedThree(false);
    await db.doc(`${COL.vacancies}/vacancy_0`).update({ title: 'Cost Accountant (English Speaker)', earliestMs: NOW - 60_000 });
    const order = async (skills: SanadMatchProfile['skills']) => (await buildFreePreview(deps, { ...profile, skills })).items.map(i => i.vacancyId);
    assert.equal((await order(['excel', 'lang_english']))[0], 'vacancy_0', 'the freshest post leads for someone who speaks English');
    const arabic = await order(['excel']);
    assert.deepEqual([arabic.length, arabic[2]], [3, 'vacancy_0'], 'English-speaking posts come last without English');
    await db.doc(`${COL.vacancies}/vacancy_2`).update({ title: 'Cost Accountant - Remote' });
    const home = await buildFreePreview({ ...deps, remoteOnly: true }, { ...profile, skills: ['excel'] });
    assert.deepEqual([home.items[0].vacancyId, home.items.map(i => !!i.remote)], ['vacancy_2', [true, false, false]], 'work from home comes first for someone who asked for it');
    // Home only and no English: the remote post in English still leads, so the list never says there is none.
    await db.doc(`${COL.vacancies}/vacancy_2`).update({ title: 'Cost Accountant - Remote (English Speaker)' });
    const homeEnglish = await buildFreePreview({ ...deps, remoteOnly: true }, { ...profile, skills: ['excel'] });
    assert.deepEqual([homeEnglish.items[0].vacancyId, homeEnglish.items[0].asksEnglish], ['vacancy_2', true]);
    // Codex review 24: six exact on-site posts must not hide the one near post that is from home.
    const stay = (await db.doc(`${COL.vacancies}/vacancy_0`).get()).data()!;
    for (let i = 3; i < 9; i++) await db.doc(`${COL.vacancies}/vacancy_${i}`).set({ ...stay, title: `Cost Accountant ${'ABCDEFGHI'[i]}` });
    await db.doc(`${COL.vacancies}/vacancy_2`).update({ roleId: 'acc_tax', title: 'Tax Accountant - Remote' });
    const nearHome = await buildFreePreview({ ...deps, remoteOnly: true }, { ...profile, skills: ['excel'] });
    assert.deepEqual([nearHome.items[0].vacancyId, nearHome.items[0].remote, nearHome.items[0].near], ['vacancy_2', true, true]);
    // Campaign 2026-12-23: the only exact posts asked for English and she left. Near posts without English come before them, the contact
    // still comes from an exact post, and «German speaker» never takes the place of either.
    await clearVacancies(); await seedThree(true);
    const set = (id: string, over: Record<string, unknown>) => db.doc(`${COL.vacancies}/${id}`).update(over);
    await set('vacancy_0', { title: 'Cost Accountant (English Speaker)' }); await set('vacancy_1', { title: 'Cost Accountant B1+/B2' });
    await set('vacancy_2', { roleId: 'acc_tax', title: 'محاسب ضرائب' });
    const noEnglish = { ...profile, skills: ['excel'] } as SanadMatchProfile, list = async (who: SanadMatchProfile) => (await buildFreePreview(deps, who)).items;
    const brief = (items: Awaited<ReturnType<typeof list>>) => items.map(i => [i.vacancyId, !!i.near, !!i.asksEnglish, i.contact?.value ?? null]);
    const url = 'https://careers.synthetic.test/apply';
    assert.deepEqual(brief(await list(noEnglish)), [['vacancy_2', true, false, null], ['vacancy_0', false, true, null], ['vacancy_1', false, true, url]]);
    assert.deepEqual(brief(await list({ ...profile, skills: ['excel', 'lang_english'] })), [['vacancy_0', false, false, null], ['vacancy_1', false, false, url], ['vacancy_2', true, false, null]], 'with English nothing changed');
    // An exact post without English leads the near ones.
    await set('vacancy_1', { title: 'محاسب تكاليف' });
    assert.deepEqual(brief(await list(noEnglish)), [['vacancy_1', false, false, url], ['vacancy_2', true, false, null], ['vacancy_0', false, true, null]]);
    // A post hidden by its safety evidence is replaced by the next one, and so is the one whose contact would have been shown.
    await db.doc(`${COL.vacancies}/spare`).set(vacancy({ roleId: 'acc_tax', title: 'أخصائي ضرائب', governorate: 'alexandria', metro: 'alexandria', members: { posting_spare: { disposition: 'kit' } } }));
    await db.doc(`${COL.postings}/posting_spare`).set({ channel: 'site', disposition: 'kit', applyUrl: 'https://near.synthetic.test/apply', employerName: 'شركة تجريبية', confidential: false });
    assert.deepEqual((await list(noEnglish)).map(i => i.vacancyId), ['vacancy_1', 'vacancy_2', 'spare'], 'enough without English: none is shown');
    await set('vacancy_1', { 'members.unsafe': { disposition: 'drop' } });
    await db.doc(`${COL.postings}/unsafe`).set({ disposition: 'drop', flags: ['fee_request'], applyUrl: url });
    const spared = await buildFreePreview(deps, noEnglish);
    assert.deepEqual([brief(spared.items), spared.items.map(i => i.rank)], [[['vacancy_2', true, false, null], ['spare', true, false, null], ['vacancy_0', false, true, 'HR0@synthetic.test']], [1, 2, 3]]);
    assert(!JSON.stringify(spared.items).includes('near.synthetic.test'), 'a near post never shows its contact');
    // Another foreign language is worse than English for somebody with neither.
    await clearVacancies();
    const service = { ...profile, track: 'customer_service', roleIds: ['cs_agent'], skills: [] } as SanadMatchProfile;
    for (const [id, title, over] of [['cs_english', 'Customer Service (English Speaker)', {}], ['cs_german', 'German Customer Service Agent', { roleId: 'cs_multilingual' }], ['cs_far', 'Customer Service Agent', { governorate: 'alexandria', metro: 'alexandria' }]] as const) {
      await db.doc(`${COL.vacancies}/${id}`).set(vacancy({ title, roleId: 'cs_agent', skills: [], members: {}, ...over }));
    }
    const cs = await list(service);
    assert.deepEqual(cs.map(i => [i.vacancyId, !!i.near, !!i.elsewhere]), [['cs_far', true, true], ['cs_english', false, false], ['cs_german', true, false]]);
    await clearVacancies(); await seedThree(false); await set('vacancy_0', { title: 'Cost Accountant (English Speaker)', earliestMs: NOW - 60_000 }); await set('vacancy_2', { title: 'Cost Accountant - Remote' });
    // «مدير مبيعات» in Cairo met «ملقيتش» while posts of the same field were open; another engineer's work never stands in.
    const greaterCairo = { governorate: 'cairo', metro: 'greater_cairo' } as const;
    assert.equal((await suggestJobs(db, 'nobody', NOW, { field: { track: 'accounting', roleId: 'acc_chief' }, place: greaterCairo })).length, 3);
    assert.equal((await suggestJobs(db, 'nobody', NOW, { field: { track: 'engineering', roleId: 'eng_civil' }, place: greaterCairo })).length, 0);
    // #165: a field with nothing in Cairo is offered from the nearest governorate, and said so.
    for (const [id, title, governorate] of [['mill_far', 'عامل نسيج', 'aswan'], ['mill_near', 'مساعد نساج', 'sharqia']] as const) {
      await db.doc(`${COL.vacancies}/${id}`).set(vacancy({ title, roleId: 'trd_weaving', track: 'trades', skills: [], members: {}, governorate, metro: null }));
    }
    const mills = await suggestJobs(db, 'nobody', NOW, { field: { track: 'trades', roleId: 'trd_weaving' }, place: greaterCairo });
    assert.deepEqual(mills.map(i => [i.titleAr, i.elsewhere, i.farther]), [['مساعد نساج', true, true], ['عامل نسيج', true, true]]);
    assert.deepEqual(await suggestJobs(db, 'nobody', NOW, { field: { track: 'trades', roleId: 'trd_weaving' }, place: greaterCairo, remoteOnly: true }), []);
    // Campaign 2026-12-22: «Junior» led the list for people with decades of work. Last from five years, gone from eight, also when they search again after the card.
    await db.doc(`${COL.vacancies}/vacancy_1`).update({ title: 'Junior Cost Accountant', earliestMs: NOW - 30_000 });
    const search5 = async (years: number | null) => (await suggestJobs(db, 'nobody', NOW, { field: { track: 'accounting', roleId: 'acc_chief' }, place: greaterCairo }, years === null ? null : { ...profile, years })).map(i => i.titleAr.includes('Junior'));
    assert.deepEqual([await search5(null), await search5(6), await search5(12)], [[true, false, false], [false, false, true], [false, false]]);
    assert.equal((await buildFreePreview(deps, { ...profile, years: 6, skills: ['excel', 'lang_english'] })).items.at(-1)?.vacancyId, 'vacancy_1');
    await clearVacancies();

    const description = 'ن'.repeat(12_001);
    const stored = await upsertPosting(db, normalizePosting({
      source: 'jsearch', sourceJobId: 'description-test', observedAtMs: NOW, title: 'Cost Accountant',
      description, employerName: 'Public Synthetic Co', employerWebsite: null, publisher: null,
      locationText: 'الجيزة', postedAtMs: NOW - 1000, ageLabel: null,
      applyLink: 'https://synthetic.test/apply', applyOptions: [],
    }), { nowMs: NOW });
    assert.equal((await db.doc(`${COL.postings}/${stored.postingId}`).get()).data()!.description, description.slice(0, 12_000));
    const storedVacancy = (await db.doc(`${COL.vacancies}/${stored.vacancyId}`).get()).data()!;
    assert.equal('description' in storedVacancy.members[stored.postingId], false);
    {
      // Campaign 2026-12-25: one post under three ids filled the three places, and a list for a woman had a post for men.
      for (const doc of (await db.collection(COL.vacancies).get()).docs) await doc.ref.delete();
      const put = async (id: string, over: Record<string, unknown>) => {
        await db.doc(`${COL.postings}/p_${id}`).set({ vacancyId: `d_${id}`, disposition: 'kit', applyUrl: `https://careers.synthetic.test/d/${id}`, lastSeenMs: NOW, title: String(over.title), description: 'نص الإعلان', ambiguousIdentity: false, employerId: 'synthetic' });
        await db.doc(`${COL.vacancies}/d_${id}`).set(vacancy({ eligibleEmail: false, eligibleKit: true, members: { [`p_${id}`]: { disposition: 'kit' } }, ...over }));
      };
      const said = '📢 شغل محاسب تكاليف في شركة تجريبية كبيرة بالجيزة';
      for (const n of [1, 2, 3]) await put(`same${n}`, { title: said, employerNameKeys: [], employerId: `e${n}`, earliestMs: NOW - n * 1000 });
      await put('men', { title: 'محاسب تكاليف مصنع', employerNameKeys: ['men co'], employerId: 'men', earliestMs: NOW - 5000, requirements: { ...requirements, gender: 'male' } });
      await put('open', { title: 'محاسب تكاليف أول', employerNameKeys: ['open co'], employerId: 'open', earliestMs: NOW - 9000 });
      const query = { field: { track: 'accounting' as const, roleId: 'acc_cost' as const }, place: { governorate: 'giza' as const, metro: 'greater_cairo' as const } };
      const titles = (items: { titleAr: string; onlyFor?: string }[]) => items.map(i => i.titleAr + (i.onlyFor ? `/${i.onlyFor}` : ''));
      const list = await suggestJobs(db, 'nobody', NOW, query);
      assert.equal(list.length, 3, JSON.stringify(list)); assert.equal(new Set(titles(list)).size, 3); assert.equal(titles(list)[2], 'محاسب تكاليف مصنع/male');
      assert.equal((await suggestJobs(db, 'nobody', NOW, { ...query, gender: 'female' })).length, 2);
      assert.deepEqual(titles(await suggestJobs(db, 'nobody', NOW, { ...query, gender: 'male' })).filter(t => t.includes('مصنع')), ['محاسب تكاليف مصنع']);
      // #182: the ad's own age and degree. Without a guide (the classic chat) nothing changes.
      await db.doc(`${COL.postings}/p_open`).update({ description: 'السن لا يزيد عن 30 سنة\nالمؤهل: بكالوريوس' });
      for (const [guide, shown] of [[{ age: 42 }, false], [{ degree: 2 }, false], [{ age: 25, degree: 4 }, true], [{}, true]] as const)
        assert.equal(titles(await suggestJobs(db, 'nobody', NOW, query, null, guide)).includes('محاسب تكاليف أول'), shown, JSON.stringify(guide));
      assert.deepEqual(await suggestJobs(db, 'nobody', NOW, query, null, { age: 15 }), [], 'no ad here says it takes somebody of 15');
      assert.ok(titles(await suggestJobs(db, 'nobody', NOW, query)).includes('محاسب تكاليف أول'));
      for (const [gender, count] of [[null, 3], ['female', 2], ['male', 3]] as const) {
        const { result } = { result: await buildFreePreview(deps, { ...profile, gender }) };
        assert.equal(result.items.length, count, `${gender}: ${JSON.stringify(titles(result.items))}`); assert.equal(new Set(result.items.map(i => i.titleAr)).size, count);
        if (gender === null) assert.match(previewMessageAr(result), /\(للرجال بس\)/u); else assert.doesNotMatch(previewMessageAr(result), /بس\)/u);
      }
    }
    sanadLog.info('test', 'Preview projection, proof selection, budgets, cache reuse and public descriptions passed');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    await deleteApp(app);
  }
}

main().catch((error) => {
  sanadLog.error('test', 'Preview emulator suite failed', error);
  process.exitCode = 1;
});
