import './sanad-test-guard';
import { identityCases, revalidationCases } from './sanad-stage5b-supply-cases';
// L2 (emulator) + L3 (fake JSearch): the pool stores postings, merges vacancies from current versions,
// never pays twice for a search, never re-anchors ages, respects leases, budgets, provider quota and the
// run deadline. Each case maps to a review-B1 finding.   cd C:\cvz; npm run test:emu
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collectSeed, collectTelegram, mxForPostings } from '../sanad/jobs/collect';
import { claimSearch, finishSearch, saveSearchPage, searchKey, resolveEmployer, StaleLeaseError, upsertPosting } from '../sanad/jobs/store';
import { buildSupplyReport } from '../sanad/jobs/report';
import { readSanadHolidays, SANAD_HOLIDAYS_DOC } from '../sanad/alloc/config';
import { businessYmd } from '../tz';
import { periodKey } from '../sanad/budget/ledger';
import { jsearchCaps, keyId } from '../sanad/sources/keyring';
import { normalizePosting } from '../sanad/jobs/normalize';
import { telegramMessageToPosting } from '../sanad/sources/telegram';
import type { RawPosting } from '../sanad/sources/types';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-22T10:00:00+02:00'); // Sunday
const MX_OK = { resolveMx: async () => [{ exchange: 'mx.test', priority: 10 }] };

function raw(over: Partial<RawPosting>): RawPosting {
  return {
    source: 'jsearch', sourceJobId: 'r1', observedAtMs: NOW, title: 'General Accountant', employerName: 'Delta Trading',
    employerWebsite: 'https://delta-trading.test', publisher: 'Wuzzuf', locationText: 'القاهرة', ageLabel: 'قبل يومين',
    description: 'General accountant, 2 years of experience. Send your CV to jobs@delta-trading.test',
    postedAtMs: null, applyOptions: [{ publisher: 'Delta', url: 'https://careers.delta-trading.test/1' }], applyLink: 'https://wuzzuf.net/j/1',
    ...over,
  };
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('- skipped: FIRESTORE_EMULATOR_HOST not set (run `npm run test:emu`)');
    return;
  }
  const fixture = JSON.parse(readFileSync(join(process.cwd(), 'src/lib/__tests__/fixtures/sanad/jsearch-search-v2.json'), 'utf8'));
  const j1 = fixture.data.jobs[0];
  const copy = { ...j1, job_id: 'J1-copy-linkedin', job_publisher: 'LinkedIn', job_posted_at: 'قبل ٣ أيام' };
  let searchHits = 0;
  let remaining = 1000;
  let usageDown = false;
  let searchStatus = 200;
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/usage' && usageDown) { res.writeHead(503).end(); return; }
    if (u.pathname === '/usage') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: { quotas: [{ name: 'Requests', remaining }] } }));
      return;
    }
    searchHits++;
    if (searchStatus !== 200) { res.writeHead(searchStatus).end('try later'); return; }
    const q = u.searchParams.get('query') ?? '';
    const jobs = q.startsWith('accountant') ? [...fixture.data.jobs, copy] : fixture.data.jobs;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'OK', data: { jobs } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jsearch`;
  const app = initializeApp({ projectId: 'demo-sanad' }, `sanad-emu-pool-${Date.now()}`);
  const db = getFirestore(app);
  const seed = [{ roleId: 'acc_general', cityId: 'greater_cairo' }, { roleId: 'eng_civil', cityId: 'greater_cairo' }] as const;
  const caps = { total: 50, freePool: 10, anchorDay: 21 };
  const base = { db, apiKey: 'k', baseUrl, seed, caps, mx: MX_OK };

  try {
    // HC1: eligible members supply facts; an unrelated dropped route contributes no requirements.
    const hc = (id: string, description: string, inbox = 'jobs') => upsertPosting(db, normalizePosting(raw({
      sourceJobId: id, employerName: 'HC1 Builders', employerWebsite: 'https://hc1-builders.test',
      title: 'Civil Engineer', description: `${description}. Send CV to ${inbox}@hc1-builders.test`,
      applyOptions: [], applyLink: null,
      postedAtMs: NOW - 3_600_000,
    })), { nowMs: NOW, mx: { 'hc1-builders.test': 'ok' } });
    const hc1 = await hc('hc1-first', 'ذكور فقط. AutoCAD');
    const hc2 = await hc('hc1-second', '3-5 years. Revit');
    const hcDrop = await hc('hc1-fee', 'Registration fee 300 EGP. female. experience 9 years. Tekla', 'unrelated');
    assert(hc1.vacancyId);
    assert.equal(hc1.judged.check.disposition, 'email_needs_approval');
    assert.equal(hc2.judged.check.disposition, 'email_needs_approval');
    assert.equal(hc1.vacancyId, hc2.vacancyId);
    assert.equal(hc1.vacancyId, hcDrop.vacancyId);
    assert.equal(hcDrop.judged.check.disposition, 'drop');
    const hcVacancy = (await db.doc(`sanad_vacancies/${hc1.vacancyId}`).get()).data()!;
    assert.equal(hcVacancy.memberCount, 3);
    assert.equal(hcVacancy.eligibleEmail, true);
    assert.deepEqual([hcVacancy.requirements.gender, hcVacancy.requirements.minYears, hcVacancy.requirements.maxYears], ['male', 3, 5]);
    assert.deepEqual(hcVacancy.requirements.conflicts, []);
    assert.deepEqual(hcVacancy.skills, ['autocad', 'revit']);
    assert.deepEqual(hcVacancy.employerNameKeys, [normalizePosting(raw({ employerName: 'HC1 Builders' })).employerNameKey]);
    assert.deepEqual([hcVacancy.confidential, hcVacancy.nonEgypt, hcVacancy.placeConflict], [false, false, false]);
    const hcPosting = (await db.doc(`sanad_postings/${hc1.postingId}`).get()).data()!;
    assert.equal(hcPosting.requirements.gender, 'male');
    assert.deepEqual(hcPosting.skills, ['autocad']);
    // Remove these fixtures before the existing report/count assertions below.
    await db.doc(`sanad_vacancies/${hc1.vacancyId}`).delete();
    for (const result of [hc1, hc2, hcDrop]) await db.doc(`sanad_postings/${result.postingId}`).delete();
    console.log('✓ HC1: posting facts stored; eligible vacancy union excludes fee members');

    // ── Collection, cross-publisher merge, cache ──
    const run1 = await collectSeed({ ...base, nowMs: NOW });
    assert.equal(run1.fetched, 2);
    assert.equal(run1.requests, 2, 'one page per pair');
    assert.equal(run1.newPostings, 10);
    assert.equal(run1.providerRemaining, 1000);
    const acme = (await db.collection('sanad_vacancies').where('roleId', '==', 'acc_general').where('governorate', '==', 'cairo').get())
      .docs.map((d) => d.data()).find((v) => v.memberCount === 2);
    assert.ok(acme, 'J1 and its LinkedIn copy are one vacancy');
    assert.equal(acme!.eligibleEmail, true);
    const memberDates = Object.values(acme!.members as Record<string, { earliestMs: number }>).map((m) => m.earliestMs);
    assert.equal(acme!.earliestMs, Math.min(...memberDates), 'vacancy date = oldest posting');
    const hits = searchHits;
    const run2 = await collectSeed({ ...base, nowMs: NOW + 3_600_000 });
    assert.deepEqual([run2.cached, run2.requests, searchHits], [2, 0, hits], 'same Cairo day → cached, provider not called');
    console.log('✓ pool: stored once; cross-publisher copy merged; oldest date; same-day cache');

    // ── P6: re-observation is judged on the FIRST observed date ──
    const first = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'p6' })), { nowMs: NOW, mx: { 'delta-trading.test': 'ok' } });
    assert.equal(first.judged.freshness.fresh, true, 'Sunday: «قبل يومين» → Thursday → 24 working hours');
    const tue = NOW + 2 * DAY;
    const again = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'p6', observedAtMs: tue })), { nowMs: tue, mx: { 'delta-trading.test': 'ok' } });
    assert.equal(again.judged.freshness.fresh, false, 'Tuesday: still judged from Thursday (72 working hours), not re-anchored to Saturday');
    assert.ok(again.judged.check.reasons.includes('not_fresh'));
    const older = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'p6' })), { nowMs: NOW, mx: {} });
    assert.equal(older.skipped, 'older_observation', 'an older observation never overwrites a newer one');
    console.log('✓ P6: re-observation never looks younger; older observations ignored');

    // ── P10: a posting edited to ask for money no longer counts as email supply ──
    const p10 = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'p10', title: 'Cost Accountant' })), { nowMs: NOW, mx: { 'delta-trading.test': 'ok' } });
    assert.equal((await db.doc(`sanad_vacancies/${p10.vacancyId}`).get()).data()!.eligibleEmail, true);
    await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'p10', title: 'Cost Accountant', description: 'Cost accountant. Registration fee 300 EGP. CV: jobs@delta-trading.test' })), { nowMs: NOW + 1000, mx: { 'delta-trading.test': 'ok' } });
    const v10 = (await db.doc(`sanad_vacancies/${p10.vacancyId}`).get()).data()!;
    assert.deepEqual([v10.eligible, v10.eligibleEmail, v10.dispositions], [false, false, ['drop']], 'recomputed from the current version');
    console.log('✓ P10: vacancy channels/eligibility come from current posting versions');

    // ── P13: a corrected location moves the posting out of its old vacancy ──
    const p13 = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'p13', title: 'Auditor' })), { nowMs: NOW, mx: {} });
    const moved = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'p13', title: 'Auditor', locationText: 'الجيزة' })), { nowMs: NOW + 1000, mx: {} });
    assert.notEqual(moved.vacancyId, p13.vacancyId);
    const oldV = (await db.doc(`sanad_vacancies/${p13.vacancyId}`).get()).data()!;
    assert.deepEqual([oldV.memberCount, oldV.eligible], [0, false], 'detached from the old vacancy');
    console.log('✓ P13: identity change detaches the posting from its old vacancy');

    // ── P12/G10: a new round after 30 days; junior and senior stay separate ──
    const r1 = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'round-1', title: 'Site Engineer' })), { nowMs: NOW, mx: {} });
    const later = NOW + 31 * DAY;
    const r2 = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'round-2', title: 'Site Engineer', observedAtMs: later })), { nowMs: later, mx: {} });
    assert.ok(r1.vacancyId!.endsWith('_1') && r2.vacancyId!.endsWith('_2'), `${r1.vacancyId} → ${r2.vacancyId}`);
    const sr = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'sr', title: 'Senior Site Engineer' })), { nowMs: NOW, mx: {} });
    assert.notEqual(sr.vacancyId, r1.vacancyId, 'a Senior opening is not the same vacancy as the plain title');
    console.log('✓ P12/G10: recruitment rounds close after 30 days; title seniority separates vacancies');

    // ── P7: a stale lease cannot write postings ──
    const k = 'fence-test';
    const a = await claimSearch(db, k, 'A', NOW, 1);
    const b = await claimSearch(db, k, 'B', NOW + 10);
    await assert.rejects(upsertPosting(db, normalizePosting(raw({ sourceJobId: 'p7', employerName: 'Stale Co', employerWebsite: 'https://stale.test' })), { nowMs: NOW + 20, fence: { key: k, fence: a.fence! } }), StaleLeaseError);
    assert.equal((await db.doc(`sanad_employer_alias/${encodeURIComponent('d:stale.test')}`).get()).exists, false, 'B2-P7: a stale worker writes no employer either');
    assert.equal(await finishSearch(db, k, a.fence!, { state: 'complete', postingIds: [], requests: 1, nowMs: NOW + 20 }), false);
    assert.equal(await finishSearch(db, k, b.fence!, { state: 'complete', postingIds: [], requests: 1, nowMs: NOW + 20 }), true);
    console.log('✓ P7: an expired worker can neither write postings nor finish the search');

    // ── Employers: G2/P8/G9 ──
    const alpha = await resolveEmployer(db, { nameKey: 'alpha', websiteDomains: ['alpha.test'], applyDomain: null }, { curatedKnown: true });
    await resolveEmployer(db, { nameKey: 'beta', websiteDomains: ['beta.test'], applyDomain: null }, { curatedKnown: true });
    const p8 = await resolveEmployer(db, { nameKey: 'beta', websiteDomains: ['alpha.test'], applyDomain: null });
    assert.deepEqual([p8.employerId, p8.ambiguous], [null, true], 'P8: name and website disagree → ambiguous, never merged');
    const agency = await resolveEmployer(db, { nameKey: 'gamma', websiteDomains: [], applyDomain: 'agency.test' });
    const viaAgency = await resolveEmployer(db, { nameKey: 'delta co', websiteDomains: [], applyDomain: 'agency.test' });
    assert.notEqual(agency.employerId, viaAgency.employerId, 'G2: a shared agency inbox never merges two named employers');
    assert.deepEqual((await db.doc(`sanad_employers/${agency.employerId}`).get()).data()!.domains, [], 'an apply domain is never an authority domain');
    const tg1 = await resolveEmployer(db, { nameKey: null, websiteDomains: [], applyDomain: 'nile-build.test' });
    const tg2 = await resolveEmployer(db, { nameKey: null, websiteDomains: [], applyDomain: 'nile-build.test' });
    assert.equal(tg1.employerId, tg2.employerId, 'name-less posts link through their apply domain');
    const prov = await resolveEmployer(db, { nameKey: 'omega', websiteDomains: [], applyDomain: null });
    const uncorroborated = await resolveEmployer(db, { nameKey: null, websiteDomains: ['omega.test'], applyDomain: null });
    assert.deepEqual([uncorroborated.employerId, uncorroborated.provisional, uncorroborated.ambiguous], [null, true, true], 'a website alone supplies no employer authority');
    const site = await resolveEmployer(db, { nameKey: null, websiteDomains: ['omega.test'], applyDomain: null }, { curatedKnown: true });
    const both = await resolveEmployer(db, { nameKey: 'omega', websiteDomains: ['omega.test'], applyDomain: null }, { curatedKnown: true });
    assert.equal(both.employerId, site.employerId);
    assert.equal((await db.doc(`sanad_employers/${prov.employerId}`).get()).data()!.mergedInto, site.employerId, 'G9: provisional name folded in');
    assert.equal((await resolveEmployer(db, { nameKey: 'omega', websiteDomains: [], applyDomain: null })).employerId, site.employerId, 'the name now resolves to the domain employer');
    assert.equal(alpha.ambiguous, false);
    console.log('✓ employers: website provisional unless curatedKnown; agency inbox never merges; conflicts ambiguous; provisional folded');

    // ── B2-P6: a repost under a NEW source id is judged on the vacancy's oldest date ──
    const rp1 = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'rp1', title: 'Architect' })), { nowMs: NOW, mx: { 'delta-trading.test': 'ok' } });
    const rp2 = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'rp2', title: 'Architect', ageLabel: 'قبل ساعة', observedAtMs: tue })), { nowMs: tue, mx: { 'delta-trading.test': 'ok' } });
    assert.equal(rp2.vacancyId, rp1.vacancyId);
    assert.equal(rp2.judged.freshness.fresh, false, 'a fresh-looking repost of a Thursday job is not fresh on Tuesday');
    console.log('✓ B2-P6: reposts inherit the vacancy\'s oldest date');

    // ── Q3: an old round resurfacing does not keep a dead round open ──
    const q = (id: string, at: number) => upsertPosting(db, normalizePosting(raw({ sourceJobId: id, title: 'Electrical Engineer', observedAtMs: at })), { nowMs: at, mx: {} });
    const qa = await q('qa', NOW);
    const qb = await q('qb', NOW + 31 * DAY);
    await q('qa', NOW + 60 * DAY); // A resurfaces; it stays in round 1
    const qc = await q('qc', NOW + 62 * DAY);
    assert.deepEqual([qa.vacancyId!.slice(-2), qb.vacancyId!.slice(-2), qc.vacancyId!.slice(-2)], ['_1', '_2', '_3'], 'round 2 had 31 silent days → C opens round 3');
    console.log('✓ Q3: only the current round\'s sightings keep it open');

    // ── B3-R1: an inbox is not an employer — an agency's mailbox never makes its client the agency ──
    const tgPost = (id: string, description: string, at = NOW) => upsertPosting(db, normalizePosting(raw({ source: 'telegram', sourceJobId: id, employerName: null, employerWebsite: null, title: 'مطلوب محاسب', description, observedAtMs: at, ageLabel: null, postedAtMs: at - 3_600_000 })), { nowMs: at, mx: {} });
    const recruit = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'rc-own', employerName: 'RecruitCo', employerWebsite: 'https://recruitco.test', description: 'Accountant for our own office. CV to hr@recruitco.test' })), { nowMs: NOW, curatedKnown: true, mx: {} });
    const client = await tgPost('ch/beta', 'مطلوب محاسب لشركة بيتا بالقاهرة. السيرة الذاتية على clients@recruitco.test', NOW + 12 * DAY);
    assert.notEqual(client.employerId, recruit.employerId, 'the client is not the agency');
    assert.notEqual(client.vacancyId, recruit.vacancyId);
    assert.equal(client.judged.freshness.fresh, true, 'the client job keeps its own fresh date');
    const other = await tgPost('ch/gamma', 'مطلوب محاسب لشركة جاما بالقاهرة. السيرة الذاتية على clients@recruitco.test', NOW + 12 * DAY);
    assert.equal(other.employerId, client.employerId, 'same inbox');
    assert.notEqual(other.vacancyId, client.vacancyId, 'two clients through one inbox stay two vacancies');
    const repost = await tgPost('ch/beta-2', 'مطلوب محاسب لشركة بيتا بالقاهرة. السيرة الذاتية على clients@recruitco.test', NOW + 13 * DAY);
    assert.equal(repost.vacancyId, client.vacancyId, 'an identical re-post merges');
    assert.deepEqual((await db.doc(`sanad_employers/${recruit.employerId}`).get()).data()!.domains, ['recruitco.test'], 'authority domain only from the website');
    console.log('✓ B3-R1: inbox-keyed posts never join a website employer; one vacancy per distinct text');

    // ── #159: an ad that names nobody belongs to its phone or free-mail inbox; one with neither is shown and never allocated ──
    const at159 = NOW + 12 * DAY;
    const ad = (id: string, text: string) => upsertPosting(db, normalizePosting(telegramMessageToPosting({ channel: id.split('/')[0], id: id.split('/')[1], postedAtMs: at159 - 3_600_000, text }, at159)), { nowMs: at159, mx: {} });
    const driver = await ad('ch/driver', 'مطلوب محاسب بطنطا للتواصل 01012345678'), clerk = await ad('ch/clerk', 'مطلوب محاسب بفرع المنصورة اتصل ٠١٠١٢٣٤٥٦٧٨');
    assert.ok(driver.vacancyId && driver.employerId && !driver.ambiguousIdentity); assert.equal(clerk.employerId, driver.employerId, 'one advertiser');
    assert.notEqual(clerk.vacancyId, driver.vacancyId);
    assert.equal((await ad('ch2/driver', 'مطلوب محاسب بطنطا للتواصل 01012345678')).vacancyId, driver.vacancyId, 'the same ad in a second channel is one job');
    const bare = await ad('ch/bare', 'مطلوب محاسب بطنطا التقديم https://forms.gle/abc');
    assert.ok(bare.vacancyId && bare.ambiguousIdentity, 'visible in the free lists, refused by the allocation');
    const towns = await ad('ch/towns', 'مطلوب محاسب\nأماكن العمل: طنطا – أسيوط\n01112345678');
    const stored159 = await Promise.all([driver, bare, towns].map(async r => (await db.doc(`sanad_vacancies/${r.vacancyId}`).get()).data()!));
    assert.deepEqual(stored159.map(v => [v.governorate, v.governorates ?? null, v.ambiguousIdentity, v.eligible]),
      [['gharbia', null, false, true], ['gharbia', null, true, true], [null, ['gharbia', 'assiut'], false, true]]);
    const aliases = (await db.collection('sanad_employer_alias').get()).docs.map(d => JSON.stringify([d.id, d.data()])).join('');
    assert.ok(!/01012345678|01112345678/.test(aliases), 'no phone number in the identity records');
    console.log('✓ #159: nameless ads become vacancies per phone, inbox or text; several governorates are stored');

    // ── B3-R2: the report keeps an employer's rounds apart even when an old round resurfaces ──
    const rr = (id: string, at: number, label: string) => upsertPosting(db, normalizePosting(raw({ sourceJobId: id, title: 'Sales Engineer', ageLabel: label, observedAtMs: at })), { nowMs: at, mx: {} });
    await rr('ra', NOW, 'قبل يومين');
    const rb = await rr('rb', NOW + 31 * DAY, 'قبل ساعة');
    await rr('ra', NOW + 32 * DAY, 'قبل يومين');
    assert.ok(rb.vacancyId!.endsWith('_2'));
    const r32 = await buildSupplyReport(db, NOW + 32 * DAY);
    assert.ok((r32.byRole.eng_sales?.fresh ?? 0) >= 1, 'round 2 is still fresh supply');
    assert.ok((r32.byRole.eng_sales?.vacancies ?? 0) >= 2, 'rounds 1 and 2 are two units');
    console.log('✓ B3-R2: rounds are never re-merged by the report');

    // ── B4-R2: an absorbed employer's own rounds never fold into each other ──
    const kp = (id: string, at: number, label: string, over: Partial<RawPosting> = {}) =>
      upsertPosting(db, normalizePosting(raw({ sourceJobId: id, employerName: 'Kappa Builders', employerWebsite: null, title: 'Planning Engineer', ageLabel: label, observedAtMs: at, ...over })), { nowMs: at, mx: {}, curatedKnown: true });
    await kp('k1', NOW, 'قبل يومين');
    const k2 = await kp('k2', NOW + 31 * DAY, 'قبل ساعة');
    assert.ok(k2.vacancyId!.endsWith('_2'));
    await kp('kw', NOW + 31 * DAY, 'قبل ساعة', { employerName: null, employerWebsite: 'https://kappa.test', title: 'Auditor' });
    await kp('kx', NOW + 31 * DAY, 'قبل ساعة', { employerWebsite: 'https://kappa.test', title: 'Auditor' }); // folds the provisional Kappa
    const k32 = await buildSupplyReport(db, NOW + 32 * DAY);
    assert.ok((k32.byRole.eng_planning?.fresh ?? 0) >= 1, 'round 2 of the absorbed employer stays fresh'); // «Planning Engineer» has its own role since R-1
    console.log('✓ B4-R2: absorbed records fold only into the canonical employer, never into each other');

    // ── G9 in the report: a provisional employer folded later is not double-counted ──
    const mech = async () => (await buildSupplyReport(db, NOW + 3000)).byRole.eng_mechanical?.vacancies ?? 0;
    await upsertPosting(db, normalizePosting(raw({ sourceJobId: 's1', employerName: 'Sigma Group', employerWebsite: null, title: 'Mechanical Engineer' })), { nowMs: NOW, mx: {} });
    await upsertPosting(db, normalizePosting(raw({ sourceJobId: 's2', employerName: null, employerWebsite: 'https://sigma.test', title: 'Mechanical Engineer' })), { nowMs: NOW, mx: {}, curatedKnown: true });
    const beforeFold = await mech();
    await upsertPosting(db, normalizePosting(raw({ sourceJobId: 's3', employerName: 'Sigma Group', employerWebsite: 'https://sigma.test', title: 'Mechanical Engineer' })), { nowMs: NOW, mx: {}, curatedKnown: true });
    assert.equal(await mech(), beforeFold - 1, 'after the fold, the two Sigma vacancies count once');
    console.log('✓ G9: folded employers\' old vacancies are counted once in the report');

    // ── Report: eligible only, each vacancy once, seats per guarantee ──
    const report = await buildSupplyReport(db, NOW + 2000);
    const ambiguousDocs = (await db.collection('sanad_vacancies').where('ambiguousIdentity', '==', true).get()).size;
    assert.equal(report.ambiguous, ambiguousDocs);
    assert.ok(report.ineligible >= 1, 'dropped-only vacancies are counted apart');
    const accB = report.byTrack.accounting;
    assert.ok(accB.freshAny <= accB.freshEmail + accB.freshKit && accB.freshAny >= Math.max(accB.freshEmail, accB.freshKit), 'email+kit vacancy counted once');
    assert.equal(report.seats.engineering.seats, Math.floor((report.byTrack.engineering?.freshEmail ?? 0) / 3), 'engineers: email jobs only');
    console.log('✓ report: eligible only; dual-channel vacancy once; seats follow each guarantee');

    // ── Provider quota and the run deadline ──
    usageDown = true;
    const unknown = await collectSeed({ ...base, nowMs: NOW + 4 * DAY });
    assert.deepEqual([unknown.requests, unknown.stoppedBy], [0, 'provider_quota_unknown'], 'B2-P9: no provider count → no spending');
    usageDown = false;
    remaining = 1;
    const quota = await collectSeed({ ...base, nowMs: NOW + 5 * DAY });
    assert.deepEqual([quota.requests, quota.stoppedBy], [1, 'provider_quota'], 'the provider\'s remaining quota stops the run');
    const late = await collectSeed({ ...base, nowMs: NOW + 6 * DAY, deadlineMs: 1_000, clock: () => 10_000 });
    assert.deepEqual([late.requests, late.stoppedBy], [0, 'deadline']);
    const capped = await collectSeed({ ...base, nowMs: NOW + 7 * DAY, caps: { total: 0, freePool: 0, anchorDay: 1 }, checkProviderQuota: false });
    assert.equal(capped.stoppedBy, 'budget');
    console.log('✓ limits: provider quota, wall-clock deadline and ledger cap each stop the run');

    // COL-1: identical observations only refresh metadata; decisions still reflect MX and edits.
    const colRaw = raw({ sourceJobId: 'col-unchanged', employerName: 'COL Company', employerWebsite: 'https://col.test',
      description: 'General accountant. Send CV to jobs@col.test', postedAtMs: NOW - 3_600_000 });
    const col1 = await upsertPosting(db, normalizePosting(colRaw), { nowMs: NOW, mx: { 'col.test': 'ok' } });
    const colRef = db.doc(`sanad_postings/${col1.postingId}`);
    const colVRef = db.doc(`sanad_vacancies/${col1.vacancyId}`);
    const colBefore = (await colRef.get()).data()!;
    const colVBefore = (await colVRef.get()).data()!;
    const colEmpBefore = await db.doc(`sanad_employers/${col1.employerId}`).get();
    await upsertPosting(db, normalizePosting({ ...colRaw, observedAtMs: NOW + 1000 }), { nowMs: NOW + 1000, mx: { 'col.test': 'ok' } });
    const colAfter = (await colRef.get()).data()!;
    const colVAfter = (await colVRef.get()).data()!;
    assert.equal(colAfter.lastSeenMs, NOW + 1000);
    assert.deepEqual(colAfter.updatedAt, colBefore.updatedAt, 'unchanged content is not rewritten');
    assert.deepEqual(colVAfter.updatedAt, colVBefore.updatedAt, 'vacancy only refreshes sighting metadata');
    assert.deepEqual((await db.doc(`sanad_employers/${col1.employerId}`).get()).updateTime, colEmpBefore.updateTime, 'unchanged employer is not written');
    assert.equal(colVAfter.members[col1.postingId].lastSeenMs, NOW + 1000);
    assert.equal(colAfter.observedAtMs, NOW);
    assert.equal(colAfter.earliestMs, colBefore.earliestMs);
    await upsertPosting(db, normalizePosting(colRaw), { nowMs: NOW + 2000, mx: { 'col.test': 'fail' } });
    assert.notEqual((await colRef.get()).data()!.disposition, colBefore.disposition, 'changed MX is rejudged');
    await upsertPosting(db, normalizePosting({ ...colRaw, description: colRaw.description + '. Registration fee 300 EGP' }), { nowMs: NOW + 3000, mx: { 'col.test': 'ok' } });
    assert.equal((await colRef.get()).data()!.disposition, 'drop');
    const colMoved = await upsertPosting(db, normalizePosting({ ...colRaw, locationText: 'الجيزة' }), { nowMs: NOW + 4000, mx: { 'col.test': 'ok' } });
    assert.notEqual(colMoved.vacancyId, col1.vacancyId);
    assert.equal((await colRef.get()).data()!.earliestMs, colBefore.earliestMs);
    assert.deepEqual((await colRef.get()).data()!.createdAt, colBefore.createdAt);
    console.log('✓ COL-1: unchanged metadata only; MX, fees and location rejudged; first dates preserved');

    // COL-3: interrupt after the paid page checkpoint; recover without paying again.
    const resumeAt = NOW + 8 * DAY;
    const resumeKey = searchKey(seed[0].roleId, seed[0].cityId, 'today', businessYmd(resumeAt));
    let resumeClock = 0;
    const interrupted = await collectSeed({ ...base, seed: [seed[0]], nowMs: resumeAt, checkProviderQuota: false,
      deadlineMs: 100_000, clock: () => resumeClock,
      mx: { resolveMx: async () => { resumeClock = 95_000; return [{ exchange: 'mx.test', priority: 10 }]; } } });
    assert.equal(interrupted.stoppedBy, 'deadline');
    const checkpoint = (await db.doc(`sanad_searches/${resumeKey}`).get()).data()!;
    assert.equal(checkpoint.state, 'partial');
    assert.ok(checkpoint.pending.length > 0);
    const resumeHits = searchHits;
    const resumed = await collectSeed({ ...base, seed: [seed[0]], nowMs: resumeAt + 1000, checkProviderQuota: false });
    assert.deepEqual([resumed.requests, searchHits], [0, resumeHits]);
    const completed = (await db.doc(`sanad_searches/${resumeKey}`).get()).data()!;
    assert.deepEqual([completed.state, completed.pending.length, completed.requests], ['complete', 0, 1]);
    assert.equal(completed.postingIds.length, checkpoint.pending.length);
    const pageFence = await claimSearch(db, 'col-page-fence', 'a', NOW, 1);
    const replacementFence = await claimSearch(db, 'col-page-fence', 'b', NOW + 10);
    assert.equal(await saveSearchPage(db, 'col-page-fence', pageFence.fence!, [], 1, NOW + 20), false);
    assert.equal(await saveSearchPage(db, 'col-page-fence', replacementFence.fence!, [], 1, NOW + 20), true);
    await assert.rejects(saveSearchPage(db, 'col-page-fence', replacementFence.fence!, Array(101).fill(normalizePosting(colRaw)), 1, NOW + 20), /search_page_too_large/);
    console.log('✓ COL-3: interrupted page resumes without provider hit; page checkpoint fenced and bounded');

    // COL-3/COL-4: two consecutive 429s stop three pairs; all ambiguous attempts remain billed.
    searchStatus = 429;
    const rateAt = NOW + 9 * DAY;
    const rateSeed = [...seed, { roleId: 'acc_general', cityId: 'alexandria' }] as const;
    const budgetRef = db.doc(`sanad_budget/jsearch_${periodKey(rateAt, caps.anchorDay)}`);
    const spentBefore = (await budgetRef.get()).data()?.spent ?? 0;
    const rateHits = searchHits;
    const rate = await collectSeed({ ...base, seed: rateSeed, nowMs: rateAt, checkProviderQuota: false });
    assert.deepEqual([rate.requests, rate.stoppedBy, searchHits - rateHits], [2, 'rate_limited', 2]);
    assert.equal((await budgetRef.get()).data()!.spent, spentBefore + 2, '429 settlement retains full reservation');
    const rateKey = searchKey(seed[0].roleId, seed[0].cityId, 'today', businessYmd(rateAt));
    const retryAfter = (await db.doc(`sanad_searches/${rateKey}`).get()).data()!.retryAfterMs;
    assert.equal(retryAfter, rateAt + 12 * 3_600_000);
    const deferred = await collectSeed({ ...base, seed: [seed[0]], nowMs: rateAt + 1000, checkProviderQuota: false });
    assert.deepEqual([deferred.deferred, deferred.requests, searchHits - rateHits], [1, 0, 2]);
    assert.equal((await claimSearch(db, rateKey, 'retry', retryAfter - 1)).status, 'deferred');
    const retry = await collectSeed({ ...base, seed: [seed[0]], nowMs: retryAfter, checkProviderQuota: false });
    assert.equal(retry.requests, 1, 'backoff expiry allows another paid attempt');
    assert.equal((await claimSearch(db, rateKey, 'retry-again', retryAfter + 1)).status, 'deferred');
    searchStatus = 200;
    console.log('✓ COL-3/COL-4: failed searches defer 12 hours; two rate limits stop run; conservative spend');

    // COLFIX: a free-pool budget denial must not defer the shared pair for a paid run.
    const deniedAt = NOW + 11 * DAY;
    const deniedKey = searchKey(seed[0].roleId, seed[0].cityId, 'today', businessYmd(deniedAt));
    const deniedHits = searchHits;
    const denied = await collectSeed({ ...base, seed: [seed[0]], nowMs: deniedAt, pool: 'free',
      caps: { ...caps, freePool: 0 }, checkProviderQuota: false });
    assert.deepEqual([denied.budgetDenied, denied.requests, searchHits], ['free_pool_cap', 0, deniedHits]);
    const deniedSearch = (await db.doc(`sanad_searches/${deniedKey}`).get()).data()!;
    assert.deepEqual([deniedSearch.state, deniedSearch.requests, deniedSearch.error, deniedSearch.retryAfterMs],
      ['failed', 0, 'budget:free_pool_cap', null]);
    const paidAfterDenial = await collectSeed({ ...base, seed: [seed[0]], nowMs: deniedAt + 1000,
      pool: 'paid', checkProviderQuota: false });
    assert.deepEqual([paidAfterDenial.deferred, paidAfterDenial.requests, paidAfterDenial.fetched, searchHits],
      [0, 1, 1, deniedHits + 1], 'the next run with budget searches the same pair immediately');
    console.log('✓ COLFIX: budget-denied pair has no backoff; next paid run searches immediately');

    // COLL-8: duplicates resolve once, at most four DNS lookups run together, and unknown stays safe.
    const mxRaws = Array.from({ length: 9 }, (_, i) => raw({ sourceJobId: `mx-${i}`, description: `Send CV to jobs@mx-${i % 8}.test` }));
    const mxCache = new Map<string, 'ok' | 'fail' | 'unknown'>();
    let activeMx = 0, peakMx = 0, mxHits = 0;
    const resolver = { resolveMx: async () => {
      mxHits++; activeMx++; peakMx = Math.max(peakMx, activeMx);
      await new Promise<void>((resolve) => setImmediate(resolve));
      activeMx--; return [{ exchange: 'mx.test', priority: 10 }];
    } };
    await mxForPostings(mxRaws, mxCache, resolver);
    await mxForPostings(mxRaws, mxCache, resolver);
    assert.deepEqual([mxHits, peakMx], [8, 4]);
    const unknownMx = await mxForPostings([colRaw], new Map(), { resolveMx: async () => { throw new Error('transient'); } });
    assert.equal(unknownMx['col.test'], 'unknown');
    let deadlineHits = 0;
    const noMx = await mxForPostings(mxRaws, new Map(), { resolveMx: async () => { deadlineHits++; return []; } }, { deadlineMs: 100_000, clock: () => 95_000 });
    assert.deepEqual([deadlineHits, noMx], [0, {}]);
    console.log('✓ COLL-8: distinct domains cached; four DNS workers; errors/deadline remain unknown');

    // COL-1: cursor always admits new messages, rotates edited-message rechecks, and filters old dates.
    const telegramAt = NOW + 10 * DAY;
    let telegramEdited = false;
    const telegramFetch: typeof fetch = async () => new Response(Array.from({ length: 25 }, (_, i) => {
      const id = i + 1;
      const description = `مطلوب محاسب بالقاهرة. ابعت CV على jobs@cursor.test${telegramEdited && id === 25 ? '. Registration fee 300 EGP' : ''}`;
      return `<div data-post="CursorJobs/${id}"><div class="tgme_widget_message_text">${description}</div><time datetime="${new Date(telegramAt - 3_600_000).toISOString()}"></time></div>`;
    }).join('') + `<div data-post="CursorJobs/26"><div class="tgme_widget_message_text">مطلوب محاسب</div><time datetime="${new Date(telegramAt - 11 * DAY).toISOString()}"></time></div>`);
    const telegramDeps = { db, channels: ['CursorJobs'], fetchImpl: telegramFetch, mx: MX_OK };
    const tgFirst = await collectTelegram({ ...telegramDeps, nowMs: telegramAt });
    assert.equal(tgFirst.messages, 25);
    telegramEdited = true;
    const tgRecheck1 = await collectTelegram({ ...telegramDeps, nowMs: telegramAt + 1000 });
    const tgRecheck2 = await collectTelegram({ ...telegramDeps, nowMs: telegramAt + 2000 });
    const tgRecheck3 = await collectTelegram({ ...telegramDeps, nowMs: telegramAt + 3000 });
    assert.deepEqual([tgRecheck1.messages, tgRecheck2.messages, tgRecheck3.messages], [10, 10, 10]);
    const tgEdited = (await db.collection('sanad_postings').where('sourceJobId', '==', 'CursorJobs/25').get()).docs[0].data();
    assert.equal(tgEdited.disposition, 'drop', 'rotation catches edits beyond the first bounded window');
    assert.equal(tgEdited.observedAtMs, telegramAt);
    assert.equal(tgEdited.earliestMs, telegramAt - 3_600_000);
    console.log('✓ COL-1: Telegram cursor bounds rechecks, catches edits and preserves oldest dates');

    // DATE-1: intake and the report use the same owner-configured holiday calendar.
    const holidayRef = db.doc(SANAD_HOLIDAYS_DOC);
    const previousHolidays = await holidayRef.get();
    try {
      await holidayRef.delete();
      const holidayNow = NOW + 2 * DAY; // Tuesday; Thursday 10:00 is 72 working hours old.
      const holidayPosting = normalizePosting(raw({
        sourceJobId: 'date-1-holiday', observedAtMs: holidayNow, postedAtMs: NOW - 3 * DAY,
        employerName: 'Holiday Calendar Co', employerWebsite: 'https://holiday-calendar.test',
        description: 'General accountant in Cairo. Send CV to jobs@holiday-calendar.test',
      }));
      const holidayOpts = { nowMs: holidayNow, mx: { 'holiday-calendar.test': 'ok' as const } };
      const withoutOverride = await upsertPosting(db, holidayPosting, holidayOpts);
      assert.equal(withoutOverride.judged.freshness.fresh, false);
      await holidayRef.set({ dates: ['2026-11-23'] }); // Monday does not age the posting.
      const withOverride = await upsertPosting(db, holidayPosting, holidayOpts);
      assert.deepEqual([withOverride.judged.freshness.fresh, withOverride.judged.freshness.workingHours], [true, 48]);
      const holidays = await readSanadHolidays(db);
      const passedThrough = await upsertPosting(db, holidayPosting, { ...holidayOpts, holidays });
      assert.deepEqual(passedThrough.judged.freshness, withOverride.judged.freshness);
      const overrideReport = await buildSupplyReport(db, holidayNow);
      await holidayRef.delete();
      const defaultReport = await buildSupplyReport(db, holidayNow);
      assert.ok(overrideReport.byRole.acc_general.fresh > defaultReport.byRole.acc_general.fresh,
        'report freshness honors the same holiday as intake');
      console.log('✓ DATE-1: configured holiday affects intake and supply consistently; passed-through calendar agrees');
    } finally {
      if (previousHolidays.exists) await holidayRef.set(previousHolidays.data()!);
      else await holidayRef.delete();
    }

    const emptyTelegram = await collectTelegram({
      db, nowMs: NOW, channels: ['EmptyPreview'],
      fetchImpl: async () => new Response('<div class="changed_markup">no parsed messages</div>'),
    });
    assert.deepEqual(emptyTelegram.diagnostics, ['EmptyPreview: empty_preview (200)']);
    assert.deepEqual([emptyTelegram.messages, emptyTelegram.postings, emptyTelegram.errors.length], [0, 0, 0]);
    console.log('✓ TEL-1: empty preview diagnostic survives in the collection summary');

    const apiKeys = ['synthetic-rotation-first', 'synthetic-rotation-second'];
    const rotationCaps = jsearchCaps({ SANAD_JSEARCH_MONTHLY_CAP: '5000' }, apiKeys);
    const rotationCases = [
      { name: 'skip exhausted', usage: [0, 5], hits: [1], fetched: 1, stopped: null },
      { name: 'skip unknown', usage: [null, 5], hits: [1], fetched: 1, stopped: null },
      { name: 'retry quota', usage: [5, 5], reject: 429, hits: [0, 1], fetched: 1, stopped: null },
      { name: 'retry auth', usage: [5, 5], reject: 401, hits: [0, 1], fetched: 1, stopped: null },
      { name: 'all probes exhausted', usage: [0, 0], hits: [], fetched: 0, stopped: 'provider_quota' },
      { name: 'all probes unknown', usage: [null, null], hits: [], fetched: 0, stopped: 'provider_quota_unknown' },
      { name: 'all reject quota', usage: [5, 5], reject: 429, rejectAll: true, hits: [0, 1], fetched: 0, stopped: 'quota_or_auth' },
      { name: 'provider cap rotates', usage: [5, 5], capped: true, hits: [1], fetched: 1, stopped: null },
      { name: 'probed allowance advances', usage: [1, 5], twoPairs: true, hits: [0, 1], fetched: 2, stopped: null },
      { name: 'unchecked quota rotates', usage: [null, null], unchecked: true, reject: 429, hits: [0, 1], fetched: 1, stopped: null },
    ] as const;
    const rotationLogs: unknown[][] = [];
    const originals = { info: console.info, warn: console.warn, error: console.error };
    console.info = console.warn = console.error = (...args: unknown[]) => { rotationLogs.push(args); };
    try {
      for (const [index, test] of rotationCases.entries()) {
        const at = NOW + (40 + index) * DAY;
        const hits: { index: number; query: string }[] = [], probes: number[] = [];
        const capped = 'capped' in test && test.capped;
        const summary = await collectSeed({ db, nowMs: at, holidays: new Set(), apiKeys,
          seed: 'twoPairs' in test ? seed : [seed[0]], mx: MX_OK,
          checkProviderQuota: !('unchecked' in test && test.unchecked),
          caps: { ...rotationCaps, providerCaps: { ...rotationCaps.providerCaps, ...(capped ? { [keyId(apiKeys[0])]: 0 } : {}) } },
          fetchImpl: async (url, init) => {
            const parsed = new URL(String(url));
            const keyIndex = apiKeys.indexOf(new Headers(init?.headers).get('x-api-key')!);
            assert(keyIndex >= 0);
            if (parsed.pathname === '/usage') {
              probes.push(keyIndex);
              const remaining = test.usage[keyIndex];
              return remaining === null ? new Response('unknown', { status: 503 })
                : Response.json({ data: { quotas: [{ name: 'Requests', remaining }] } });
            }
            hits.push({ index: keyIndex, query: parsed.searchParams.get('query')! });
            if ('reject' in test && (keyIndex === 0 || 'rejectAll' in test)) {
              return new Response('quota exceeded', { status: test.reject });
            }
            return Response.json({ data: { jobs: [j1] } });
          } });
        assert.deepEqual(probes, 'unchecked' in test ? [] : [0, 1], test.name);
        assert.deepEqual(hits.map(h => h.index), test.hits, test.name);
        assert.equal(summary.stoppedBy, test.stopped, test.name);
        assert.equal(summary.fetched, test.fetched, test.name);
        assert.equal(summary.requests, test.hits.length);
        assert.equal(summary.failed, test.stopped === 'quota_or_auth' ? 1 : 0);
        assert.equal(summary.providerRemaining, 'unchecked' in test ? null
          : test.stopped === 'provider_quota_unknown' ? null : test.usage.reduce<number>((sum, n) => sum + (n ?? 0), 0));
        if (summary.fetched && 'reject' in test) assert.equal(hits[0].query, hits[1].query, 'retry the SAME pair');
        const search = (await db.doc(`sanad_searches/${searchKey(seed[0].roleId, seed[0].cityId, 'today', businessYmd(at))}`).get()).data();
        if (summary.fetched) { assert.equal(search?.state, 'complete'); assert.equal(search?.error, null); }
        if (test.stopped === 'quota_or_auth') assert.equal(search?.state, 'failed');
        for (const key of apiKeys) assert(!JSON.stringify(summary).includes(key));
      }
    } finally { Object.assign(console, originals); }
    for (const key of apiKeys) assert(!JSON.stringify(rotationLogs).includes(key));
    // Inspect every persisted field, including reservation subcollections and provider maps.
    async function inspectDocs(collection: FirebaseFirestore.CollectionReference): Promise<void> {
      for (const doc of (await collection.get()).docs) {
        for (const key of apiKeys) assert(!JSON.stringify([doc.ref.path, doc.data()]).includes(key));
        for (const child of await doc.ref.listCollections()) await inspectDocs(child);
      }
    }
    for (const collection of await db.listCollections()) await inspectDocs(collection);
    console.log('✓ JSearch rotates exhausted/unknown/rejected/capped keys, retries the same pair and stores only opaque ids');

    // #146: three searches side by side. A spent key found by all three is left once, so the next key is used and the third stays untouched.
    {
      const laneKeys = ['lane-first', 'lane-second', 'lane-third'], used: number[] = []; let open = 0, most = 0;
      const pairs = (['acc_general', 'eng_civil', 'eng_mechanical', 'eng_electrical'] as const).flatMap(roleId => (['greater_cairo', 'alexandria'] as const).map(cityId => ({ roleId, cityId })));
      const lanes = await collectSeed({ db, nowMs: NOW + 200 * DAY, holidays: new Set(), apiKeys: laneKeys, seed: pairs, lanes: 3, source: 'jsearch_workers', mx: MX_OK, caps: jsearchCaps({}, laneKeys),
        fetchImpl: async (url, init) => {
          if (new URL(String(url)).pathname === '/usage') return Response.json({ data: { quotas: [{ name: 'Requests', remaining: 50 }] } });
          const index = laneKeys.indexOf(new Headers(init?.headers).get('x-api-key')!); used.push(index);
          most = Math.max(most, ++open); await new Promise(r => setTimeout(r, 400)); open--;
          return index === 0 ? new Response('quota exceeded', { status: 429 }) : Response.json({ data: { jobs: [j1] } });
        } });
      assert.deepEqual([lanes.fetched, lanes.cached, lanes.failed, lanes.stoppedBy, lanes.errors], [8, 0, 0, null, []]);
      assert.equal(most, 3, 'three at a time'); assert.ok(used.filter(i => i === 0).length <= 3); assert.equal(used.filter(i => i === 1).length, 8); assert.ok(!used.includes(2), 'the third key is not touched');
      assert.deepEqual(lanes.keys.map(k => k.state), ['exhausted', 'ok', 'unused']);
      assert.equal(new Set((await db.collection('sanad_searches').where('state', '==', 'complete').get()).docs.map(d => d.id).filter(id => id.includes(businessYmd(NOW + 200 * DAY)))).size, 8);
      console.log('✓ JSearch lanes: every search once, a spent key left once');
    }

    await identityCases(db);
    await revalidationCases(db);

    const java = normalizePosting(raw({ sourceJobId: 'stack-java', title: 'Java Developer' }));
    const python = normalizePosting(raw({ sourceJobId: 'stack-python', title: 'Python Developer' }));
    assert.equal(java.roleId, 'tech_backend');
    assert.equal(python.roleId, java.roleId);
    const javaJob = await upsertPosting(db, java, { nowMs: NOW, mx: {} });
    const pythonJob = await upsertPosting(db, python, { nowMs: NOW, mx: {} });
    assert.ok(javaJob.vacancyId && pythonJob.vacancyId);
    assert.equal(javaJob.employerId, pythonJob.employerId);
    assert.notEqual(javaJob.vacancyId, pythonJob.vacancyId, 'Java and Python openings at one employer are separate vacancies');

  } finally {
    server.close();
    await deleteApp(app);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
