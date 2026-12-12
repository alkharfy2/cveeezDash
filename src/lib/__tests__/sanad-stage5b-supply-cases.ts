import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { resolveEmployer, postingDocId, upsertPosting } from '../sanad/jobs/store';
import { normalizePosting } from '../sanad/jobs/normalize';
import { collectTanqeeb } from '../sanad/jobs/collect-tanqeeb';
import { REVALIDATE_CAP, REVALIDATE_INTERVAL_MS, postingRevalidations } from '../sanad/jobs/revalidate';
import { TANQEEB_ORIGIN } from '../sanad/sources/tanqeeb';
import { scopedKey } from '../sanad/alloc/keys';
import { deliverKit } from '../sanad/alloc/ledger';
import { initialFunnelState } from '../sanad/funnel/engine';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { fakeProvider, NO_ANSWER } from '../sanad/llm/fake';

export async function identityCases(db: Firestore) {
  const now = Date.now(), name = 'synthetic provisional employer', domain = 'synthetic-established.test';
  const alias = (key: string) => db.doc(`sanad_employer_alias/${encodeURIComponent(key)}`);
  const provisional = await resolveEmployer(db, { nameKey: name, websiteDomains: [], applyDomain: null });
  const established = await resolveEmployer(db, { nameKey: null, websiteDomains: [domain], applyDomain: null }, { curatedKnown: true });
  for (const scope of ['live', 'test'] as const) for (const [id, label] of [[provisional.employerId!, 'provisional'], [established.employerId!, 'established']])
    await db.doc(`sanad_alloc_employer/${scopedKey(scope, id)}`).set({ roles: { acc_general: [
      { allocId: `synthetic-${label}`, convId: 'synthetic_conversation', state: 'reserved', atMs: now }] }, applied: {} });
  const forged = await resolveEmployer(db, { nameKey: name, websiteDomains: [domain], applyDomain: null });
  assert(forged.ambiguous); assert.equal(forged.employerId, null);
  assert.equal((await alias(`n:${name}`).get()).data()?.employerId, provisional.employerId);
  for (const scope of ['live', 'test']) {
    const ledger = (await db.doc(`sanad_alloc_employer/${scope}__${provisional.employerId}`).get()).data()!;
    assert.equal(ledger.mergedInto, undefined); assert.equal(ledger.roles.acc_general.length, 1);
  }
  // Matching poster-supplied apply pages do not establish independent trust.
  const p = normalizePosting({ source: 'jsearch', sourceJobId: 'synthetic-forged', observedAtMs: now,
    title: 'Accountant', employerName: name, employerWebsite: `https://${domain}`, publisher: null,
    locationText: 'Cairo', description: `Send CV to jobs@${domain}`, ageLabel: null, postedAtMs: now,
    applyOptions: [{ publisher: null, url: `https://${domain}/jobs` }], applyLink: null });
  assert(p.sameDomainJobPage);
  const stored = await upsertPosting(db, p, { nowMs: now, holidays: new Set(), mx: { [domain]: 'ok' } });
  assert(stored.ambiguousIdentity); assert.equal(stored.judged.check.disposition, 'email_needs_approval');
  assert.equal((await db.doc(`sanad_employers/${provisional.employerId}`).get()).data()?.mergedInto, undefined);
  const claim = await resolveEmployer(db, { nameKey: 'synthetic tentative', websiteDomains: ['synthetic-unverified.test'], applyDomain: null });
  assert(claim.provisional); assert(!claim.ambiguous);
  assert.deepEqual((await db.doc(`sanad_employers/${claim.employerId}`).get()).data()?.domains, []);
  assert.equal((await alias('d:synthetic-unverified.test').get()).exists, false);

  // Genuine promotion uses only the existing independent curatedKnown signal.
  const promoted = await resolveEmployer(db, { nameKey: name, websiteDomains: [domain], applyDomain: null }, { curatedKnown: true });
  assert.equal(promoted.employerId, established.employerId); assert(!promoted.provisional);
  assert.equal((await alias(`n:${name}`).get()).data()?.employerId, established.employerId);
  assert.equal((await db.doc(`sanad_employers/${provisional.employerId}`).get()).data()?.mergedInto, established.employerId);
  for (const scope of ['live', 'test']) {
    const merged = (await db.doc(`sanad_alloc_employer/${scope}__${established.employerId}`).get()).data()!;
    assert.equal(merged.roles.acc_general.length, 2, 'promotion retains both ledgers');
  }
  const other = await resolveEmployer(db, { nameKey: 'synthetic established other', websiteDomains: ['synthetic-other.test'], applyDomain: null }, { curatedKnown: true });
  for (const curatedKnown of [false, true]) {
    const conflict = await resolveEmployer(db, { nameKey: 'synthetic established other', websiteDomains: [domain], applyDomain: null }, { curatedKnown });
    assert(conflict.ambiguous); assert.equal(conflict.employerId, null);
    assert.equal((await alias('n:synthetic established other').get()).data()?.employerId, other.employerId);
  }
}

export async function revalidationCases(db: Firestore) {
  const start = Date.parse('2026-12-07T08:00:00Z'), hour = 3_600_000;
  let now = start, clock = start, listing = true, edited = false, parserAvailable = false;
  const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => req.user.includes('Synthetic provider outage') && !parserAvailable ? NO_ANSWER : {
    employer: null, confidential: true, role: 'Accountant', track: 'accounting', city: 'Cairo', applyEmail: null,
    subjectInstruction: null, requestedFields: [], postedDate: null, language: 'en', feeRequest: false,
    requirements: { residency: null, nationality: null, gender: null, militaryServiceRequired: false, minYears: null, maxYears: null, certificates: [] },
    scamSignals: req.user.includes('Synthetic scam indicator') ? ['Synthetic scam indicator'] : [],
  });
  const ids = Array.from({ length: 8 }, (_, n) => String(20000001 + n));
  const detailUrl = (id: string) => `${TANQEEB_ORIGIN}/jobs-in-egypt/all/jobs/0${id}.html`;
  const listingHtml = ids.map((id, n) => `<div data-job-name="Accountant" data-job-id="${id}" data-job-url="${detailUrl(id)}" data-job-company="Synthetic Employer ${n}" data-job-country="EG" data-job-location="Cairo" data-job-date="Today" data-job-closed="0"></div>`).join('');
  const requests: { url: string; at: number }[] = [];
  const deps = () => ({ db, nowMs: now, env: { SANAD_TANQEEB_ENABLED: 'true', SANAD_TANQEEB_MAX_LISTING_PAGES: '1', SANAD_TANQEEB_MAX_DETAILS: '120' },
    readRuntime: async () => ({ enabled: true, killed: false, dryRun: true }), holidays: new Set<string>(), providers: [provider],
    clock: () => clock, deadlineMs: clock + 420_000, sleep: async (ms: number) => { clock += ms; },
    fetchImpl: async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input); requests.push({ url, at: clock });
      if (!/\/jobs\/\d+\.html$/.test(url)) return new Response(listing ? listingHtml : '<div>No current listings</div>');
      const n = ids.findIndex(id => url === detailUrl(id)); assert(n >= 0);
      if (edited && (n === 2 || n === 5)) return new Response('', { status: n === 2 ? 410 : 404 });
      if (edited && n === 0) return new Response('<div class="job-status">This job has expired.</div>');
      const job = { '@type': 'JobPosting', title: 'Accountant', hiringOrganization: { name: `Synthetic Employer ${n}` },
        description: edited && n === 7 ? 'Pay an application fee of 100 EGP.' : edited && n === 3 ? 'Accountant with 4 years of experience.'
          : edited && n === 6 ? 'Synthetic scam indicator.' : edited && n === 4 ? 'Synthetic provider outage.' : 'Accountant with 2 years of experience.',
        datePosted: new Date(start - hour).toISOString(), jobLocation: { address: { addressCountry: 'EG', addressLocality: 'Cairo' } },
        ...(edited && n === 1 ? { validThrough: new Date(start).toISOString() } : {}) };
      return new Response(`<script type="application/ld+json">${JSON.stringify(job)}</script>${edited && n === 0 ? '<div data-job-closed="1"></div>' : ''}`);
    },
  });
  const first = await collectTanqeeb(deps()); assert.equal(first.newPostings, 8);
  for (const [n, id] of ids.entries()) await db.doc(`sanad_postings/${postingDocId('tanqeeb', id)}`).update({ lastSeenMs: start + n,
    ...(n === 0 ? { sourceUrl: null } : {}) }); // pre-pass legacy postings have no detail URL
  const postRef = db.doc(`sanad_postings/${postingDocId('tanqeeb', ids[7])}`), prior = (await postRef.get()).data()!;
  const allocId = 'synthetic_pending_supply', convId = 'synthetic_supply_conversation', applicationId = `${allocId}_v1`;
  await db.doc(`sanad_allocations/${allocId}`).set({ allocId, applicationId, state: 'reserved', scope: 'test',
    convId, sourcePostingId: postRef.id, vacancyId: prior.vacancyId, employerId: prior.employerId, roleId: 'acc_general',
    channel: 'kit', ackDeadlineMs: start + 24 * hour, deliverDeadlineMs: start + 24 * hour, digestDeliveredAtMs: start,
    version: 1, createdAtMs: start, history: [], needsReview: false });
  await db.doc(`sanad_subscriptions/${convId}`).set({ status: 'active', test: true, endsAtMs: start + 48 * hour });
  await db.doc(`sanad_conversations/${convId}`).set({ transport: 'sim', state: { ...initialFunnelState({ nowMs: start }), stage: 'active', owner: 'sanad' } });
  now = start + REVALIDATE_INTERVAL_MS + 100; clock = now;
  const selected = await postingRevalidations(db, 'tanqeeb', now, new Set());
  assert.equal(selected.length, REVALIDATE_CAP); assert.equal(selected[0].id, postRef.id, 'pending transport wins over idle postings');
  listing = false; edited = true; requests.length = 0;
  const second = await collectTanqeeb(deps()); assert.equal(second.details, REVALIDATE_CAP); assert.equal(second.newPostings, 0);
  const details = requests.filter(r => /\/jobs\/\d+\.html$/.test(r.url));
  assert.equal(details[0].url, detailUrl(ids[7]));
  for (let n = 1; n < requests.length; n++) assert(requests[n].at - requests[n - 1].at >= 1500);
  for (const n of [0, 1, 2, 7]) {
    const post = (await db.doc(`sanad_postings/${postingDocId('tanqeeb', ids[n])}`).get()).data()!;
    assert.equal(post.disposition, 'drop'); assert.equal(post.channel, null); assert.equal(post.eligible, false);
    assert.equal((await db.doc(`sanad_vacancies/${post.vacancyId}`).get()).data()?.eligible, false);
    assert.equal(post.earliestMs, start - hour, 'revalidation cannot refresh the publication clock');
  }
  const changed = (await db.doc(`sanad_postings/${postingDocId('tanqeeb', ids[3])}`).get()).data()!;
  assert.match(changed.description, /4 years/); assert.equal(changed.disposition, 'kit');
  assert.deepEqual(await deliverKit(db, applicationId, { deliveryRef: 'synthetic_unattempted_delivery', atMs: now }), { status: 'refused', reason: 'vacancy_changed' });
  assert.equal((await db.doc(`sanad_allocations/${allocId}`).get()).data()?.releaseReason, 'vacancy_changed');
  assert.equal((await postRef.get()).data()?.flags.includes('fee_request'), true);
  assert.equal((await db.doc(`sanad_postings/${postingDocId('tanqeeb', ids[6])}`).get()).data()?.lastSeenMs, start + 6);
  const third = await collectTanqeeb(deps()); assert.equal(third.details, 3, 'untouched eligible postings rotate in next');
  const held = db.doc(`sanad_postings/${postingDocId('tanqeeb', ids[4])}`);
  assert.equal((await held.get()).data()?.disposition, 'hold', 'missing scam verdict withholds the new description');
  assert.equal((await held.get()).data()?.eligible, false, 'the final transport guard sees a held posting as ineligible');
  const scam = (await db.doc(`sanad_postings/${postingDocId('tanqeeb', ids[6])}`).get()).data()!;
  assert.equal(scam.disposition, 'drop'); assert(scam.flags.includes('scam_signals'));
  assert.equal((await collectTanqeeb(deps())).details, 0, 'checked details respect the six-hour interval');
  now += REVALIDATE_INTERVAL_MS + 100; clock = now; parserAvailable = true;
  await collectTanqeeb(deps());
  assert.equal((await held.get()).data()?.disposition, 'kit', 'a genuine later parser verdict releases the retry hold');
  assert.equal((await held.get()).data()?.eligible, true);

  // The pending posting can be outside the bounded oldest-first candidate page.
  const later = now + 100 * 86_400_000, priorityId = postingDocId('tanqeeb', '30000000');
  for (let n = 0; n < 101; n++) await db.doc(`sanad_postings/${postingDocId('tanqeeb', String(30000000 + n))}`).set({
    source: 'tanqeeb', sourceJobId: String(30000000 + n), title: 'Synthetic candidate', description: 'Synthetic candidate',
    disposition: 'kit', earliestMs: later - hour, lastSeenMs: later - REVALIDATE_INTERVAL_MS - n * 1000 });
  for (let n = 0; n < 100; n++) await db.doc(`sanad_postings/${postingDocId('tanqeeb', String(40000000 + n))}`).set({
    source: 'tanqeeb', sourceJobId: String(40000000 + n), title: 'Synthetic closed candidate',
    disposition: 'drop', earliestMs: later - hour, lastSeenMs: later - REVALIDATE_INTERVAL_MS - hour });
  await db.doc('sanad_allocations/synthetic_authorised_supply').set({ state: 'authorised', sourcePostingId: priorityId });
  const bounded = await postingRevalidations(db, 'tanqeeb', later, new Set());
  assert.equal(bounded.length, REVALIDATE_CAP); assert.equal(bounded[0].id, priorityId);
}
