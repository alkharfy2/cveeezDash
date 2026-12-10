import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { LINKEDIN_HEADERS, buildLinkedInSearchUrl, buildLinkedInPostingUrl, isAllowedLinkedInUrl, parseLinkedInSearch,
  parseLinkedInPosting, linkedInPostedAtMs, linkedInToRawPosting } from '../sanad/sources/linkedin';
import { INDEED_API_URL, INDEED_HEADERS, buildIndeedRequest, fetchIndeed,
  indeedToRawPosting, parseIndeedResults } from '../sanad/sources/indeed';
import { collectBoards, type BoardsCollectDeps } from '../sanad/jobs/collect-boards';
import { BOARD_ROLE_QUERIES, SANAD_ROLES } from '../sanad/jobs/roles';
import { postingDocId } from '../sanad/jobs/store';
import { MAX_POST_CHARS } from '../sanad/jobs/parse';
import { judgePosting, normalizePosting } from '../sanad/jobs/normalize';
import { BOARDS_RUN_BUDGET_MS, saveBoardsRunReport } from '../sanad/jobs/run-boards';
import { businessStartOfDayMsForYmd } from '../tz';
import { sanadLog } from '../sanad/redact';

const fixture = (name: string) => readFileSync(join(process.cwd(), 'src/lib/__tests__/fixtures/sanad/boards', name), 'utf8');
const search = fixture('linkedin-search.html'), posting = fixture('linkedin-posting.html');
const indeed = fixture('indeed.json');
const response = JSON.parse(indeed);
const jobs = response.data.jobSearch.results.map((r: { job: unknown }) => r.job);
const NOW = Date.parse('2026-12-05T10:00:00Z');
const env = { SANAD_ENABLED: 'true', SANAD_LINKEDIN_ENABLED: 'true', SANAD_INDEED_ENABLED: 'true', SANAD_LINKEDIN_MAX_DETAILS: '2' };
const runtime = async () => ({ enabled: true, killed: false, dryRun: true });
type Ref = { path: string };

/** The Tanqeeb transaction fake, with source-keyed batched existence reads. */
function fakeDb() {
  const saved = new Map<string, Record<string, unknown>>();
  const batches: string[][] = [];
  const snapshot = (ref: Ref) => ({ exists: saved.has(ref.path), data: () => saved.get(ref.path) });
  const tx = {
    get: async (ref: Ref) => snapshot(ref),
    set: (ref: Ref, value: Record<string, unknown>) => { saved.set(ref.path, value); },
    update: (ref: Ref, value: Record<string, unknown>) => { saved.set(ref.path, { ...saved.get(ref.path), ...value }); },
  };
  const db = {
    doc: (path: string) => ({ path, set: async (value: Record<string, unknown>) => { saved.set(path, value); } }),
    getAll: async (...args: (Ref | { fieldMask: string[] })[]) => {
      assert.deepEqual(args.pop(), { fieldMask: ['sourceJobId'] });
      const refs = args as Ref[];
      assert(refs.length > 0 && refs.length <= 250);
      assert(refs.every(ref => /^sanad_postings\/(linkedin|indeed)__/.test(ref.path)));
      batches.push(refs.map(ref => ref.path));
      return refs.map(snapshot);
    },
    runTransaction: async <T,>(fn: (transaction: typeof tx) => Promise<T>) => fn(tx),
  } as unknown as Firestore;
  return { db, saved, batches };
}
function scenario(extra: Partial<BoardsCollectDeps> = {}) {
  const storage = fakeDb();
  let time = NOW;
  const waits: number[] = [], requests: { url: string; at: number }[] = [];
  const deps: BoardsCollectDeps = {
    db: storage.db, nowMs: NOW, env, readRuntime: runtime, holidays: new Set(),
    deadlineMs: NOW + 420_000, clock: () => time, random: () => 0.5,
    sleep: async ms => { waits.push(ms); time += ms; },
    mx: { resolveMx: async () => [{ exchange: 'mx.synthetic.test', priority: 10 }], now: () => new Date(NOW) },
    fetchImpl: async (input, init) => {
      const url = String(input);
      assert.equal(init?.redirect, 'error'); assert(init?.signal);
      requests.push({ url, at: time });
      if (url === INDEED_API_URL) {
        assert.equal(init?.method, 'POST'); assert.equal(new Headers(init.headers).get('indeed-co'), 'EG');
        assert.match(JSON.parse(String(init.body)).query, /start: "72h"/);
        return new Response(indeed);
      }
      assert(isAllowedLinkedInUrl(url));
      assert.equal(new Headers(init?.headers).get('user-agent'), LINKEDIN_HEADERS['user-agent']);
      return new Response(url.includes('/jobPosting/') ? posting : search);
    },
    ...extra,
  };
  return { ...storage, deps, waits, requests, advance: (ms: number) => { time += ms; } };
}

async function main() {
  assert(BOARDS_RUN_BUDGET_MS <= 420_000);
  assert.equal(BOARD_ROLE_QUERIES.length, 14);
  assert.deepEqual(BOARD_ROLE_QUERIES.slice(-2), ['agricultural engineer', 'telecommunications engineer']);
  for (const id of ['eng_interior', 'eng_automation', 'eng_industrial'] as const) {
    assert(!BOARD_ROLE_QUERIES.includes(SANAD_ROLES[id].queryEn));
  }
  assert.equal(new Set(BOARD_ROLE_QUERIES).size, BOARD_ROLE_QUERIES.length);
  assert.equal(BOARD_ROLE_QUERIES[0], 'accountant');
  assert(BOARD_ROLE_QUERIES.includes('civil engineer'));
  assert(BOARD_ROLE_QUERIES.every(q => Object.values(SANAD_ROLES).some(r => r.queryEn === q)));
  const urls = BOARD_ROLE_QUERIES.map(buildLinkedInSearchUrl);
  for (const url of [...urls, buildLinkedInPostingUrl('4496913791')]) assert(isAllowedLinkedInUrl(url), url);
  for (const url of [
    urls[0].replace('https:', 'http:'), urls[0].replace('www.linkedin.com', 'eg.linkedin.com'),
    urls[0].replace('www.linkedin.com', 'www.linkedin.com.evil.test'), urls[0].replace('www.', 'u:p@www.'),
    urls[0].replace('start=0', 'start=10'), urls[0].replace('Egypt', 'Dubai'),
    urls[0].replace('r259200', 'r86400'), urls[0].replace('accountant', 'untrusted'),
    urls[0] + '&foo=bar', urls[0] + '&start=0', urls[0] + '#',
    buildLinkedInPostingUrl('1') + '?', buildLinkedInPostingUrl('1') + '#x',
    buildLinkedInPostingUrl('1').replace('/1', '/x'), 'https://www.linkedin.com/jobs/view/1',
    'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/%31', 'invalid',
  ]) assert.equal(isAllowedLinkedInUrl(url), false, url);
  assert.throws(() => buildLinkedInSearchUrl('private candidate data'));
  assert.throws(() => buildLinkedInPostingUrl('../1'));

  const cards = parseLinkedInSearch(search), detail = parseLinkedInPosting(posting);
  assert.equal(cards.length, 3); assert.deepEqual(parseLinkedInSearch(search + search), cards);
  assert.equal(cards[0].id, '4496913791'); assert.equal(cards[0].title, 'Senior Accountant');
  assert.equal(cards[0].company, 'BasharSoft'); assert.equal(cards[0].locationText, 'Cairo, Cairo, Egypt');
  assert.equal(cards[0].postedDate, '2026-12-02'); assert.equal(cards[0].url, 'https://www.linkedin.com/jobs/view/4496913791');
  assert.equal(linkedInPostedAtMs(cards[0].postedDate), businessStartOfDayMsForYmd('2026-12-02'));
  assert.equal(linkedInPostedAtMs('2026-12-02'), Date.parse('2026-12-01T22:00:00Z'));
  assert.equal(linkedInPostedAtMs('2026-07-02'), Date.parse('2026-07-01T21:00:00Z'));
  for (const date of [null, 'unknown', '2026-02-30', '2026-12-02T12:00:00Z']) assert.equal(linkedInPostedAtMs(date), null);
  assert.match(detail.description, /Job Responsibilities/); assert(detail.description.length > 2000);
  assert(!/Page chrome|Similar jobs|Show more|Show less|Seniority level|Industries|<div/.test(detail.description));
  assert.equal(detail.seniority, 'Not Applicable'); assert.equal(detail.employmentType, 'Full-time');
  assert.deepEqual(parseLinkedInPosting('<div>unrelated page</div>'), { description: '', seniority: null, employmentType: null });
  const longDescription = 'duties '.repeat(2000) + 'Application fee: EGP 300.';
  for (const longRaw of [linkedInToRawPosting(cards[0], { ...detail, description: longDescription }, NOW),
    indeedToRawPosting({ ...jobs[0], description: { html: `<p>${longDescription}</p>` } }, NOW)!]) {
    assert(longRaw.description.length > MAX_POST_CHARS);
    const normalized = normalizePosting(longRaw);
    assert(normalized.flags.includes('truncated')); assert(normalized.flags.includes('fee_request'));
    assert.equal(judgePosting(normalized, { nowMs: NOW }).check.disposition, 'drop');
  }
  const raw = linkedInToRawPosting(cards[0], detail, NOW);
  assert.equal(raw.source, 'linkedin'); assert.equal(raw.publisher, 'LinkedIn'); assert.equal(raw.applyLink, cards[0].url);
  assert.equal(raw.description, detail.description); assert.equal(raw.postedAtMs, linkedInPostedAtMs(cards[0].postedDate));

  const mapped = parseIndeedResults(response, NOW);
  assert.equal(mapped.length, 3); assert.equal(mapped[0].source, 'indeed'); assert.equal(mapped[0].publisher, 'Indeed');
  assert.equal(mapped[0].postedAtMs, 1796214882423);
  assert.equal(mapped[0].applyLink, 'https://eg.indeed.com/viewjob?jk=5930a3a43691018d');
  assert.equal(mapped[1].applyLink, 'https://www.afuturewithus.com/job/Cairo-Accountant-I2P/1462861533/');
  assert.equal(mapped[2].applyLink, 'https://apply.workable.com/j/B97A14EFE1');
  assert.equal(mapped[1].employerWebsite, 'http://www.al-futtaim.com');
  assert(mapped[0].description.includes('Preparing accounting entries.')); assert(!/<\/?(?:div|p|li)\b/.test(mapped[0].description));
  for (const countryCode of ['SA', 'US', '', null]) {
    assert.equal(indeedToRawPosting({ ...jobs[0], location: { countryCode, city: 'Cairo' } }, NOW), null);
  }
  for (const viewJobUrl of [null, 'javascript:alert(1)', 'https://eg.indeed.com/job/foo']) {
    assert.equal(indeedToRawPosting({ ...jobs[0], recruit: { viewJobUrl } }, NOW)!.applyLink, mapped[0].applyLink);
  }
  assert.equal(indeedToRawPosting({ ...jobs[0], recruit: { viewJobUrl: 'https://indeed.com.evil.test/job' } }, NOW)!.applyLink, 'https://indeed.com.evil.test/job');
  assert.equal(indeedToRawPosting({ ...jobs[0], dateOnIndeed: 'yesterday' }, NOW)!.postedAtMs, null);
  assert.throws(() => parseIndeedResults({ errors: [{ message: 'PRIVATE_SENTINEL' }] }, NOW));

  const req = buildIndeedRequest('accountant');
  assert.equal(req.url, INDEED_API_URL); assert.deepEqual(req.headers, INDEED_HEADERS);
  assert.equal(req.headers['indeed-co'], 'EG'); assert.equal(req.headers['indeed-locale'], 'en-EG');
  assert(req.headers['indeed-api-key']); assert(req.headers['indeed-app-info']);
  assert.match(req.requestJson.query, /what: "accountant"/);
  assert.match(req.requestJson.query, /location: \{where: "Egypt", radius: 50, radiusUnit: MILES\}/);
  assert.match(req.requestJson.query, /filters: \[\{ date: \{ field: "dateOnIndeed", start: "72h" \} \}\]/);
  assert.match(req.requestJson.query, /limit: 100/); assert(!/cursor:/.test(req.requestJson.query));
  assert.match(buildIndeedRequest('civil engineer', 3).requestJson.query, /limit: 3/);
  for (const limit of [0, 101, NaN, 1.5]) assert.throws(() => buildIndeedRequest('accountant', limit));
  assert.throws(() => buildIndeedRequest('untrusted'));
  let helperCalls = 0;
  await fetchIndeed('accountant', { fetchImpl: async (url, init) => {
    helperCalls++; assert.equal(url, req.url); assert.equal(init?.method, 'POST'); assert.equal(init.redirect, 'error');
    assert.deepEqual(JSON.parse(String(init.body)), req.requestJson); return new Response(indeed);
  } });
  assert.equal(helperCalls, 1);

  // Description email handling still goes through the existing recipient rules.
  for (const source of ['linkedin', 'indeed'] as const) {
    const normalized = normalizePosting({ ...raw, source, description: 'Send your CV to hr@synthetic-company.test' });
    assert.equal(normalized.recipient.applyEmail, 'hr@synthetic-company.test');
    const publisher = normalizePosting({ ...raw, source, description: `Send your CV to hr@${source}.com` });
    const checked = judgePosting(publisher, { nowMs: NOW, holidays: new Set(), mx: { [`${source}.com`]: 'ok' } });
    assert.equal(checked.check.disposition, 'kit'); assert(checked.check.reasons.includes('publisher_address'));
  }

  for (const disabled of [{}, { SANAD_LINKEDIN_ENABLED: 'false', SANAD_INDEED_ENABLED: 'false' },
    { SANAD_LINKEDIN_ENABLED: 'TRUE', SANAD_INDEED_ENABLED: 'TRUE' }]) {
    const s = scenario({ env: disabled, readRuntime: async () => assert.fail('disabled switches must not read runtime'),
      fetchImpl: async () => assert.fail('disabled switches must not fetch') });
    const summary = await collectBoards(s.deps);
    assert.equal(summary.linkedin.queries + summary.indeed.queries, 0); assert.equal(s.batches.length, 0);
  }
  const killed = scenario({ readRuntime: async () => ({ enabled: false, killed: true, dryRun: true }) });
  assert.equal((await collectBoards(killed.deps)).linkedin.queries, 0); assert.equal(killed.requests.length, 0);
  const capped = scenario();
  const summary = await collectBoards(capped.deps);
  assert.equal(summary.linkedin.queries, BOARD_ROLE_QUERIES.length); assert.equal(summary.indeed.queries, BOARD_ROLE_QUERIES.length);
  assert.equal(summary.linkedin.cards, 3); assert.equal(summary.linkedin.fresh, 3);
  assert.equal(summary.linkedin.details, 2); assert.equal(summary.linkedin.postings, 2); assert.equal(summary.linkedin.newPostings, 2);
  assert.equal(summary.indeed.cards, 3); assert.equal(summary.indeed.fresh, 3);
  assert.equal(summary.indeed.details, 0); assert.equal(summary.indeed.postings, 3); assert.equal(summary.indeed.newPostings, 3);
  assert.deepEqual(summary.linkedin.errors, []); assert.deepEqual(summary.indeed.errors, []);
  assert.equal(capped.batches.length, 2); assert(capped.batches.every(b => b.length === 3));
  const liRequests = capped.requests.filter(r => r.url.includes('linkedin.com'));
  const inRequests = capped.requests.filter(r => r.url === INDEED_API_URL);
  assert.equal(liRequests.length, BOARD_ROLE_QUERIES.length + 2); assert.equal(inRequests.length, BOARD_ROLE_QUERIES.length);
  for (let i = 1; i < liRequests.length; i++) assert.equal(liRequests[i].at - liRequests[i - 1].at, 5000);
  for (let i = 1; i < inRequests.length; i++) assert.equal(inRequests[i].at - inRequests[i - 1].at, 2000);
  assert(liRequests[BOARD_ROLE_QUERIES.length].url.endsWith('/4498143763')); // newest first, stable tie.
  assert(!JSON.stringify(summary).includes('@')); assert(!JSON.stringify(summary).includes(detail.description));
  const again = await collectBoards(capped.deps);
  assert.equal(again.linkedin.alreadyStored, 2); assert.equal(again.linkedin.details, 1);
  assert.equal(again.indeed.alreadyStored, 3); assert.equal(again.indeed.newPostings, 0);

  // The default detail cap applies even when all twelve searches return more fresh ids.
  const firstLi = search.match(/<li\b[^>]*>[\s\S]*?<\/li>/)![0];
  const manyCards = Array.from({ length: 35 }, (_, i) => firstLi.replaceAll('4496913791', String(5500000000 + i))).join('');
  const defaultCap = scenario({ env: { SANAD_LINKEDIN_ENABLED: 'true' }, fetchImpl: async url =>
    new Response(String(url).includes('/jobPosting/') ? posting : manyCards) });
  const defaultSummary = await collectBoards(defaultCap.deps);
  assert.equal(defaultSummary.linkedin.fresh, 35); assert.equal(defaultSummary.linkedin.details, 30);
  assert.equal(defaultSummary.linkedin.newPostings, 30); assert.equal(defaultSummary.indeed.queries, 0);

  const stored = scenario();
  for (const card of cards) stored.saved.set(`sanad_postings/${postingDocId('linkedin', card.id)}`, { sourceJobId: card.id });
  for (const raw of mapped) stored.saved.set(`sanad_postings/${postingDocId('indeed', raw.sourceJobId)}`, { sourceJobId: raw.sourceJobId });
  const skipped = await collectBoards(stored.deps);
  assert.equal(skipped.linkedin.alreadyStored, 3); assert.equal(skipped.linkedin.details, 0);
  assert.equal(skipped.indeed.alreadyStored, 3); assert.equal(skipped.indeed.postings, 0);
  assert.equal(stored.requests.length, 2 * BOARD_ROLE_QUERIES.length);

  // Every blocked LinkedIn status ends that part immediately; Indeed still runs.
  for (const status of [429, 999, 403]) {
    let liCalls = 0, inCalls = 0;
    const s = scenario({ fetchImpl: async url => {
      if (String(url) === INDEED_API_URL) { inCalls++; return new Response(indeed); }
      liCalls++;
      // The WHATWG Response constructor rejects nonstandard status 999, but LinkedIn can return it.
      return status === 999 ? { status: 999, ok: false } as Response
        : new Response('PRIVATE_SENTINEL hr@example.test', { status });
    } });
    const result = await collectBoards(s.deps);
    assert.deepEqual(result.linkedin.errors, [`linkedin:${status === 429 ? 'rate_limited' : 'blocked'}`]);
    assert.equal(liCalls, 1); assert.equal(inCalls, BOARD_ROLE_QUERIES.length);
    assert.equal(result.indeed.newPostings, 3); assert(!JSON.stringify(result).includes('SENTINEL'));
  }
  for (const status of [403, 429]) {
    let calls = 0;
    const s = scenario({ env: { SANAD_INDEED_ENABLED: 'true' }, fetchImpl: async () => { calls++; return new Response('', { status }); } });
    const result = await collectBoards(s.deps);
    assert.equal(calls, 1); assert.deepEqual(result.indeed.errors, [`indeed:${status === 429 ? 'rate_limited' : 'blocked'}`]);
  }
  let indeedCalls = 0;
  const indeedPartial = scenario({ env: { SANAD_INDEED_ENABLED: 'true' }, fetchImpl: async () =>
    ++indeedCalls === 1 ? new Response(indeed) : new Response('', { status: 403 }) });
  const indeedPartialSummary = await collectBoards(indeedPartial.deps);
  assert.equal(indeedCalls, 2); assert.equal(indeedPartialSummary.indeed.newPostings, 3);
  assert.deepEqual(indeedPartialSummary.indeed.errors, ['indeed:blocked']);
  let detailCalls = 0;
  const partial = scenario({ fetchImpl: async url => {
    if (String(url) === INDEED_API_URL) return new Response(indeed);
    if (!String(url).includes('/jobPosting/')) return new Response(search);
    return ++detailCalls === 1 ? new Response(posting) : new Response('', { status: 429 });
  } });
  const partialSummary = await collectBoards(partial.deps);
  assert.equal(partialSummary.linkedin.postings, 1); assert.equal(partialSummary.linkedin.details, 2);
  assert.equal(partialSummary.indeed.postings, 3); assert.deepEqual(partialSummary.linkedin.errors, ['linkedin:rate_limited']);
  const noDetails = scenario({ fetchImpl: async url => new Response(String(url) === INDEED_API_URL ? indeed
    : String(url).includes('/jobPosting/') ? 'no description block' : search) });
  const missing = await collectBoards(noDetails.deps);
  assert.equal(missing.linkedin.postings, 0); assert.equal(missing.linkedin.details, 2);
  assert(missing.linkedin.errors.includes('linkedin:detail:empty_or_changed_template'));

  const stale = scenario({ fetchImpl: async url => new Response(String(url) === INDEED_API_URL
    ? JSON.stringify({ data: { jobSearch: { results: jobs.map((job: object) => ({ job: { ...job, dateOnIndeed: NOW - 11 * 86_400_000 } })) } } })
    : search.replace(/datetime="[^"]+"/g, 'datetime="2026-11-01"')) });
  const staleSummary = await collectBoards(stale.deps);
  assert.equal(staleSummary.linkedin.fresh, 0); assert.equal(staleSummary.indeed.fresh, 0); assert.equal(stale.batches.length, 0);
  const noDates = scenario({ env: { SANAD_LINKEDIN_ENABLED: 'true' },
    fetchImpl: async () => new Response(search.replace(/datetime="[^"]+"/g, 'datetime="unknown"')) });
  assert.equal((await collectBoards(noDates.deps)).linkedin.details, 0);

  const deadline = scenario({ deadlineMs: NOW + 29_000 });
  const expired = await collectBoards(deadline.deps);
  assert.deepEqual(expired.linkedin.errors, ['linkedin:deadline']); assert.deepEqual(expired.indeed.errors, ['indeed:deadline']);
  assert.equal(deadline.requests.length, 0);
  const midDeadline = scenario({ deadlineMs: NOW + 31_000 });
  const mid = await collectBoards(midDeadline.deps);
  assert.equal(mid.linkedin.queries, 1); assert.equal(mid.linkedin.details, 0);
  assert(mid.linkedin.errors.includes('linkedin:deadline')); assert.equal(mid.indeed.queries, 1);
  assert(mid.indeed.errors.includes('indeed:deadline'));
  let live = true;
  const kill = scenario({ readRuntime: async () => ({ enabled: live, killed: !live, dryRun: true }), sleep: async () => { live = false; } });
  const killSummary = await collectBoards(kill.deps);
  assert.equal(killSummary.linkedin.queries, 1); assert.equal(killSummary.indeed.queries, 0);
  assert(killSummary.linkedin.errors.includes('linkedin:runtime_disabled'));
  // Exercise the inclusive jitter endpoints without real sleeps.
  let randomCalls = 0;
  const jitter = scenario({ env: { SANAD_LINKEDIN_ENABLED: 'true', SANAD_LINKEDIN_MAX_DETAILS: '0' },
    random: () => randomCalls++ % 2 ? 1 : 0 });
  await collectBoards(jitter.deps);
  assert.equal(jitter.waits.length, BOARD_ROLE_QUERIES.length - 1);
  assert.deepEqual(jitter.waits.slice(0, 4), [3000, 7000, 3000, 7000]);

  const brokenDb = scenario();
  brokenDb.deps.db = { doc: (path: string) => ({ path }), getAll: async () => { throw new Error('PRIVATE_SENTINEL'); } } as unknown as Firestore;
  const failedLookup = await collectBoards(brokenDb.deps);
  assert.equal(failedLookup.linkedin.details, 0); assert.equal(failedLookup.indeed.postings, 0);
  assert.deepEqual(failedLookup.linkedin.errors, ['linkedin:stored_lookup_failed']);
  assert.deepEqual(failedLookup.indeed.errors, ['indeed:stored_lookup_failed']);
  const timeout = scenario({ timeoutMs: 1, env: { SANAD_LINKEDIN_ENABLED: 'true' }, fetchImpl: async (_url, init) =>
    new Promise((_resolve, reject) => { init!.signal!.addEventListener('abort', () => reject(new Error('PRIVATE_SENTINEL'))); }) });
  const timedOut = await collectBoards(timeout.deps);
  assert(timedOut.linkedin.errors.every(e => e === 'linkedin:query:timeout'));
  const invalid = scenario({ env: { ...env, SANAD_LINKEDIN_MAX_DETAILS: '-1' } });
  assert((await collectBoards(invalid.deps)).linkedin.errors.includes('linkedin:invalid_config')); assert.equal(invalid.requests.length, 0);

  const reports = fakeDb();
  await saveBoardsRunReport(reports.db, { ok: true, skipped: 'disabled' }, NOW); assert.equal(reports.saved.size, 0);
  await saveBoardsRunReport(reports.db, { ok: true, ms: 100, summary }, NOW);
  const report = reports.saved.get('sanad_config/boards_last_run')!;
  assert.equal(report.dataClass, 'public'); assert.equal(report.atMs, NOW); assert.deepEqual(report.summary, summary);
}

main().catch(error => {
  sanadLog.error('test:boards', 'fixture suite failed', error);
  process.exitCode = 1;
});
