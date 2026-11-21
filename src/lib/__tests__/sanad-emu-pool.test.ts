// L2 (emulator) + L3 (fake JSearch): the pool stores postings, merges vacancies from current versions,
// never pays twice for a search, never re-anchors ages, respects leases, budgets, provider quota and the
// run deadline. Each case maps to a review-B1 finding.   cd C:\cvz; npm run test:emu
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collectSeed } from '../sanad/jobs/collect';
import { claimSearch, finishSearch, resolveEmployer, StaleLeaseError, upsertPosting } from '../sanad/jobs/store';
import { buildSupplyReport } from '../sanad/jobs/report';
import { normalizePosting } from '../sanad/jobs/normalize';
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
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/usage' && usageDown) { res.writeHead(503).end(); return; }
    if (u.pathname === '/usage') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: { quotas: [{ name: 'Requests', remaining }] } }));
      return;
    }
    searchHits++;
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
    const alpha = await resolveEmployer(db, { nameKey: 'alpha', websiteDomains: ['alpha.test'], applyDomain: null });
    await resolveEmployer(db, { nameKey: 'beta', websiteDomains: ['beta.test'], applyDomain: null });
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
    const site = await resolveEmployer(db, { nameKey: null, websiteDomains: ['omega.test'], applyDomain: null });
    const both = await resolveEmployer(db, { nameKey: 'omega', websiteDomains: ['omega.test'], applyDomain: null });
    assert.equal(both.employerId, site.employerId);
    assert.equal((await db.doc(`sanad_employers/${prov.employerId}`).get()).data()!.mergedInto, site.employerId, 'G9: provisional name folded in');
    assert.equal((await resolveEmployer(db, { nameKey: 'omega', websiteDomains: [], applyDomain: null })).employerId, site.employerId, 'the name now resolves to the domain employer');
    assert.equal(alpha.ambiguous, false);
    console.log('✓ employers: website = authority; agency inbox never merges; conflicts ambiguous; provisional folded');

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

    // ── Q2: Telegram (apply domain only) and JSearch (website) copies are one company and one vacancy ──
    const tg = await upsertPosting(db, normalizePosting(raw({ source: 'telegram', sourceJobId: 'ch/1', employerName: null, employerWebsite: null, title: 'مهندس مدني', description: 'مطلوب مهندس مدني. ارسال السيرة الذاتية على careers@reconcile.test' })), { nowMs: NOW, mx: {} });
    const js = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'rc', employerName: 'Reconcile Co', employerWebsite: 'https://reconcile.test', title: 'Civil Engineer', description: 'Civil engineer. CV to careers@reconcile.test' })), { nowMs: NOW, mx: {} });
    assert.deepEqual([js.employerId, js.vacancyId], [tg.employerId, tg.vacancyId], 'Telegram first, JSearch second');
    const js2 = await upsertPosting(db, normalizePosting(raw({ sourceJobId: 'rv', employerName: 'Reverse Co', employerWebsite: 'https://reverse.test', title: 'Civil Engineer', description: 'CV to jobs@reverse.test' })), { nowMs: NOW, mx: {} });
    const tgRev = await upsertPosting(db, normalizePosting(raw({ source: 'telegram', sourceJobId: 'ch/2', employerName: null, employerWebsite: null, title: 'مهندس مدني', description: 'مطلوب مهندس مدني. السيرة على jobs@reverse.test' })), { nowMs: NOW, mx: {} });
    assert.equal(tgRev.employerId, js2.employerId, 'JSearch first, Telegram second');
    assert.deepEqual((await db.doc(`sanad_employers/${tg.employerId}`).get()).data()!.domains, ['reconcile.test'], 'authority domain only from the website');
    console.log('✓ Q2: cross-source copies reconcile through the shared domain');

    // ── G9 in the report: a provisional employer folded later is not double-counted ──
    const mech = async () => (await buildSupplyReport(db, NOW + 3000)).byRole.eng_mechanical?.vacancies ?? 0;
    await upsertPosting(db, normalizePosting(raw({ sourceJobId: 's1', employerName: 'Sigma Group', employerWebsite: null, title: 'Mechanical Engineer' })), { nowMs: NOW, mx: {} });
    await upsertPosting(db, normalizePosting(raw({ sourceJobId: 's2', employerName: null, employerWebsite: 'https://sigma.test', title: 'Mechanical Engineer' })), { nowMs: NOW, mx: {} });
    const beforeFold = await mech();
    await upsertPosting(db, normalizePosting(raw({ sourceJobId: 's3', employerName: 'Sigma Group', employerWebsite: 'https://sigma.test', title: 'Mechanical Engineer' })), { nowMs: NOW, mx: {} });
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
  } finally {
    server.close();
    await deleteApp(app);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
