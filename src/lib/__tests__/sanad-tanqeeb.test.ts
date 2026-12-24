import './sanad-test-guard';
import { SupplyMemory } from './sanad-supply-memory';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { TANQEEB_ORIGIN, TANQEEB_ROLE_SLUGS, isAllowedTanqeebUrl, parseTanqeebDate,
  parseTanqeebDetail, parseTanqeebListing, tanqeebListingUrls, tanqeebToRawPosting } from '../sanad/sources/tanqeeb';
import { collectTanqeeb, TANQEEB_USER_AGENT, type TanqeebCollectDeps } from '../sanad/jobs/collect-tanqeeb';
import { judgePosting, normalizePosting } from '../sanad/jobs/normalize';
import { aggregateMembers, closePosting, postingDocId, type VacancyMember } from '../sanad/jobs/store';
import { MAX_POST_CHARS } from '../sanad/jobs/parse';
import { SANAD_ROLE_IDS, SANAD_ROLES, WORKER_TRACKS } from '../sanad/jobs/roles';
import { businessStartOfDayMsForYmd } from '../tz';
import { saveTanqeebRunReport, TANQEEB_RUN_BUDGET_MS } from '../sanad/jobs/run-tanqeeb';
import { sanadLog } from '../sanad/redact';

const fixture = (name: string) => readFileSync(join(process.cwd(), 'src/lib/__tests__/fixtures/sanad/tanqeeb', name), 'utf8');
const en = fixture('listing-en-accountant.html');
const ar = fixture('listing-ar-accountant.html');
const detailEn = fixture('detail-en.html');
const detailAr = fixture('detail-ar.html');
const NOW = Date.parse('2026-12-05T10:00:00Z'); // Saturday noon in Cairo.
const env = { SANAD_ENABLED: 'true', SANAD_TANQEEB_ENABLED: 'true' };
const runtime = async () => ({ enabled: true, killed: false, dryRun: true });
type Ref = { path: string };

/** Same transaction fake as the Apify suite, plus real posting-id batched existence reads. */
function fakeDb() {
  const memory = new SupplyMemory();
  const saved = memory.docs;
  const batches: string[][] = [];
  const snapshot = (ref: Ref) => ({ id: ref.path.split('/').at(-1)!, exists: saved.has(ref.path), data: () => saved.get(ref.path) });
  const tx = {
    get: async (ref: Ref) => snapshot(ref),
    set: (ref: Ref, value: Record<string, unknown>) => { saved.set(ref.path, value); },
    update: (ref: Ref, value: Record<string, unknown>) => { saved.set(ref.path, { ...saved.get(ref.path), ...value }); },
  };
  const db = {
    collection: (path: string) => memory.collection(path),
    doc: (path: string) => ({ path, set: async (value: Record<string, unknown>) => { saved.set(path, value); } }),
    getAll: async (...args: (Ref | { fieldMask: string[] })[]) => {
      if ('fieldMask' in args.at(-1)!) { const mask = args.pop(); assert.deepEqual(mask, { fieldMask: ['sourceJobId'] }); }
      const refs = args as Ref[];
      assert(refs.length > 0 && refs.length <= 250);
      assert(refs.every(ref => ref.path.startsWith('sanad_postings/tanqeeb__')));
      batches.push(refs.map(ref => ref.path));
      return refs.map(snapshot);
    },
    runTransaction: async <T,>(fn: (transaction: typeof tx) => Promise<T>) => fn(tx),
  } as unknown as Firestore;
  return { db, saved, batches };
}
function scenario(extra: Partial<TanqeebCollectDeps> = {}) {
  const storage = fakeDb();
  let time = NOW;
  const waits: number[] = [], requests: { url: string; at: number }[] = [];
  const deps: TanqeebCollectDeps = {
    db: storage.db, nowMs: NOW, env: { ...env, SANAD_TANQEEB_MAX_LISTING_PAGES: '2', SANAD_TANQEEB_MAX_DETAILS: '2' },
    holidays: new Set(), readRuntime: runtime, clock: () => time, deadlineMs: NOW + 420_000,
    sleep: async ms => { waits.push(ms); time += ms; },
    mx: { resolveMx: async () => [{ exchange: 'mx.synthetic.test', priority: 10 }], now: () => new Date(NOW) },
    fetchImpl: async (input, init) => {
      const url = String(input);
      assert(isAllowedTanqeebUrl(url)); assert.equal(init?.redirect, 'error'); assert(init?.signal);
      assert.equal(new Headers(init?.headers).get('user-agent'), TANQEEB_USER_AGENT);
      requests.push({ url, at: time });
      return new Response(/\/jobs\/\d+\.html$/.test(url) ? detailEn : en);
    },
    ...extra,
  };
  return { ...storage, deps, waits, requests, advance: (ms: number) => { time += ms; } };
}

async function main() {
  assert(TANQEEB_RUN_BUDGET_MS <= 420_000);
  assert.deepEqual(Object.keys(TANQEEB_ROLE_SLUGS), SANAD_ROLE_IDS.filter(id => id !== 'scm_worker' && !WORKER_TRACKS.has(SANAD_ROLES[id].track)));
  const urls = tanqeebListingUrls();
  assert(urls.length <= 40); assert.equal(new Set(urls).size, urls.length);
  assert(decodeURIComponent(urls[0]).includes('/ar/s/وظائف/محاسبين'));
  for (const url of [...urls, `${TANQEEB_ORIGIN}/s/jobs/محاسب`, `${TANQEEB_ORIGIN}/jobs-in-egypt/all/jobs/021430081.html`,
    `${TANQEEB_ORIGIN}/ar/jobs-in-egypt/all/jobs/021503165.html`,
    `${TANQEEB_ORIGIN}/jobs-in-middle-east/all/jobs/021500719.html`,
    `${TANQEEB_ORIGIN}/ar/jobs-in-middle-east/all/jobs/021500719.html`,
    `${TANQEEB_ORIGIN}/jobs-in-saudi-arabia/riyadh/accounting/jobs/021500719.html`,
    `${TANQEEB_ORIGIN}/ar/jobs-in-مصر/القاهرة/jobs/021500719.html`,
    `${TANQEEB_ORIGIN}/jobs-in-egypt/jobs/021500719.html`,
  ]) assert(isAllowedTanqeebUrl(url), url);
  for (const url of [
    `${TANQEEB_ORIGIN}/s/jobs/accountant?keywords=accountant`, `${TANQEEB_ORIGIN}/s/jobs/accountant?job_id=12`,
    `${TANQEEB_ORIGIN}/s/jobs/accountant?countries=eg`, `${TANQEEB_ORIGIN}/s/jobs/accountant?page=2`,
    `${TANQEEB_ORIGIN}/s/jobs/accountant?`, `${TANQEEB_ORIGIN}/s/jobs/accountant#x`,
    `${TANQEEB_ORIGIN}/local-ad/1`, `${TANQEEB_ORIGIN}/ar/local-ad/1`, `${TANQEEB_ORIGIN}/applications/apply/1`,
    `${TANQEEB_ORIGIN}/jobs-in-middle-east/local-ad/jobs/021500719.html`,
    `${TANQEEB_ORIGIN}/ar/jobs-in-middle-east/all/local-ad/x/jobs/021500719.html`,
    `${TANQEEB_ORIGIN}/jobs-in-middle-east/users/profile_completion_flash_message/jobs/021500719.html`,
    `${TANQEEB_ORIGIN}/liststates_json/`,
    'https://other.test/s/jobs/accountant', 'http://egypt.tanqeeb.com/s/jobs/accountant',
    'https://egypt.tanqeeb.com.evil.test/s/jobs/accountant', 'https://u:p@egypt.tanqeeb.com/s/jobs/accountant',
    'https://egypt.tanqeeb.com:444/s/jobs/accountant', `${TANQEEB_ORIGIN}/s/jobs/foo%2fbar`, 'invalid',
  ]) assert.equal(isAllowedTanqeebUrl(url), false, url);
  const regionalDetail = `${TANQEEB_ORIGIN}/ar/jobs-in-middle-east/all/jobs/021500719.html`;
  for (const query of ['?keywords=x', '?countries=eg', '?job_id=1', '?page=2', '?', '#x']) {
    assert.equal(isAllowedTanqeebUrl(regionalDetail + query), false);
  }

  const cards = parseTanqeebListing(en, 'en').cards;
  assert.equal(cards.length, 5); assert.equal(cards[0].id, '21496360');
  assert.equal(cards[0].source, 'Tanqeeb.com'); assert.equal(cards[0].contactEmail, 'hr1@example-company1.com');
  assert.equal(cards[1].contactEmail, 'applicant2@gmail.com'); assert.equal(cards[3].source, 'Forasna');
  assert.equal(cards[4].source, 'LinkedIn'); assert.equal(cards[0].dateText, 'Yesterday');
  assert.equal(cards[4].id, '21500719'); assert.equal(cards[4].country, 'Egypt');
  assert.equal(cards[4].url, `${TANQEEB_ORIGIN}/jobs-in-middle-east/all/jobs/021500719.html`);
  assert(cards[0].company); assert(cards[0].locationText?.includes('Cairo')); assert(cards[0].applyUrl?.startsWith(TANQEEB_ORIGIN));
  const escaped = en.replace(/"/g, '\\"').replace(/\//g, '\\/');
  assert.deepEqual(parseTanqeebListing(en + `<script>${escaped}</script>`, 'en').cards, cards);
  assert.equal(parseTanqeebListing(en.replace(/data-job-closed="0"/g, 'data-job-closed="1"'), 'en').cards.length, 0);
  assert.equal(parseTanqeebListing(en + en.replace(/data-job-closed="0"/g, 'data-job-closed="1"'), 'en').cards.length, 0);
  assert(parseTanqeebListing(en.replace(/data-job-confidential="0"/g, 'data-job-confidential="1"'), 'en').cards.every(c => c.confidential));
  const arabic = parseTanqeebListing(ar, 'ar').cards;
  assert.equal(arabic.length, 2); assert.equal(arabic[0].id, '21503165');
  assert.equal(arabic[0].title, 'مدير تطوير الأعمال'); assert.equal(arabic[0].company, 'ITGoals');
  assert(arabic[0].locationText?.includes('القاهرة')); assert.equal(arabic[0].source, 'وظف.كوم');
  assert.match(arabic[0].dateText!, /^منذ \d+ ساعة$/); assert.equal(arabic[0].contactEmail, null);
  const civil = parseTanqeebListing(fixture('listing-en-civil-engineer.html'), 'en').cards;
  assert.equal(civil.length, 3);
  assert.equal(civil[1].id, '21470121'); assert.equal(civil[1].source, 'mourjan');
  assert.equal(civil[1].url, `${TANQEEB_ORIGIN}/jobs-in-middle-east/all/jobs/021470121.html`);

  // Stage 2 #7: closure beats an open copy across listing pages and invalidates cached supply.
  const closing = scenario();
  await collectTanqeeb(closing.deps);
  const stored = [...closing.saved.entries()].filter(([path]) => path.startsWith('sanad_postings/'));
  assert.equal(stored.length, 2);
  const untouched = `sanad_postings/${postingDocId('tanqeeb', '999999')}`;
  closing.saved.set(untouched, { source: 'tanqeeb', sourceJobId: '999999', disposition: 'kit' });
  const otherSource = `sanad_postings/${postingDocId('wuzzuf', cards[0].id)}`;
  closing.saved.set(otherSource, { source: 'wuzzuf', sourceJobId: cards[0].id, disposition: 'kit' });
  const size = closing.saved.size;
  const closedHtml = en.replace(/data-job-closed="0"/g, 'data-job-closed="1"');
  assert.deepEqual(parseTanqeebListing(closedHtml, 'en').closedIds, cards.map(card => card.id));
  let page = 0;
  closing.deps.env = { ...env, SANAD_TANQEEB_MAX_LISTING_PAGES: '2', SANAD_TANQEEB_MAX_DETAILS: '0' };
  closing.deps.fetchImpl = async () => new Response(++page === 1 ? closedHtml : en);
  closing.deps.nowMs = NOW + 1000;
  const closedRun = await collectTanqeeb(closing.deps);
  assert.equal(closedRun.cards, 0); assert.equal(closedRun.details, 0); assert.deepEqual(closedRun.errors, []);
  let checkedVacancies = 0;
  for (const [path, prior] of stored) {
    const post = closing.saved.get(path)!;
    assert.equal(post.disposition, 'drop'); assert.equal(post.channel, null); assert.equal(post.closedAtMs, NOW + 1000);
    if (!prior.vacancyId) continue;
    checkedVacancies++;
    const vacancy = closing.saved.get(`sanad_vacancies/${prior.vacancyId}`)!;
    assert.equal(vacancy.eligible, false); assert.equal(vacancy.eligibleEmail, false); assert.equal(vacancy.eligibleKit, false);
  }
  assert(checkedVacancies > 0, 'at least one closed posting had a vacancy to invalidate');
  assert.equal(closing.saved.size, size, 'missing closed ids create no stored postings');
  assert.equal(closing.saved.get(untouched)!.disposition, 'kit'); assert.equal(closing.saved.get(otherSource)!.disposition, 'kit');

  const multi = fakeDb(), closedId = postingDocId('tanqeeb', '123');
  const member: VacancyMember = { disposition: 'kit', channel: 'site', earliestMs: NOW - 1000, lastSeenMs: NOW,
    ambiguous: false, requirements: null, skills: [], employerNameKey: 'acme' };
  multi.saved.set(`sanad_postings/${closedId}`, { source: 'tanqeeb', sourceJobId: '123', vacancyId: 'multi', lastSeenMs: NOW });
  const members = { [closedId]: member, other: member };
  multi.saved.set('sanad_vacancies/multi', { members, ...aggregateMembers(members) });
  await closePosting(multi.db, 'tanqeeb', '123', NOW + 1);
  assert.equal(multi.saved.get('sanad_vacancies/multi')!.eligible, true, 'another live source keeps the vacancy open');
  assert.equal(multi.saved.get('sanad_vacancies/multi')!.eligibleKit, true);
  const afterClosure = structuredClone(multi.saved.get(`sanad_postings/${closedId}`));
  await closePosting(multi.db, 'tanqeeb', '123', NOW);
  assert.deepEqual(multi.saved.get(`sanad_postings/${closedId}`), afterClosure, 'older closure cannot overwrite newer evidence');

  const date = (text: string, now = NOW) => {
    const parsed = parseTanqeebDate(text, now); assert('postedAtMs' in parsed); return parsed.postedAtMs;
  };
  assert.equal(date('12 hours ago'), NOW - 12 * 3_600_000);
  assert.equal(date('منذ 3 ساعة'), NOW - 3 * 3_600_000);
  assert.equal(date('منذ ٣ يوم'), NOW - 3 * 86_400_000);
  assert.equal(date('Yesterday'), businessStartOfDayMsForYmd('2026-12-04'));
  assert.equal(date('Tuesday'), businessStartOfDayMsForYmd('2026-12-01'));
  assert.equal(date('Saturday'), businessStartOfDayMsForYmd('2026-12-05'));
  assert.equal(date('27 November 2026'), Date.parse('2026-11-26T22:00:00Z'));
  assert.equal(date('27 نوفمبر 2026'), date('27 November 2026'));
  assert.equal(date('2026-07-01'), Date.parse('2026-06-30T21:00:00Z')); // Cairo DST.
  const cairoSunday = Date.parse('2026-12-05T22:30:00Z');
  assert.equal(date('Sunday', cairoSunday), Date.parse('2026-12-05T22:00:00Z'));
  assert.equal(date('Yesterday', cairoSunday), Date.parse('2026-12-04T22:00:00Z'));
  assert.deepEqual(parseTanqeebDate('unknown', NOW), { ageLabel: 'unknown' });
  assert.deepEqual(parseTanqeebDate('31 November 2026', NOW), { ageLabel: '31 November 2026' });
  assert.deepEqual(parseTanqeebDate('30+ days ago', NOW), { ageLabel: '30+ days ago' });

  assert(parseTanqeebDetail('<div data-job-closed="1"></div>').closed);
  assert.equal(parseTanqeebDetail('<div id="jobDescriptionBody">This job has expired.</div>').closed, false);
  const d = parseTanqeebDetail(detailEn), da = parseTanqeebDetail(detailAr);
  assert.equal(d.title, 'Financial Accountant'); assert.equal(d.company, 'RecruitiX');
  assert.equal(d.country, 'EG'); assert.equal(da.country, 'EG');
  assert.equal(d.postDateMs, Date.parse('2026-11-18T23:18:24+00:00')); assert(d.locationText?.includes('Giza'));
  assert.equal(d.publisher, 'Wuzzuf .com'); assert(d.applyUrl?.includes('/jobs/view/21430081/'));
  assert.equal(da.title, 'مدير تطوير الأعمال'); assert.equal(da.company, 'ITGoals');
  assert.equal(da.postDateMs, Date.parse('2026-12-04T19:30:34+00:00'));
  assert.match(da.description, /المسؤوليات الأساسية/);
  for (const detail of [d, da]) {
    assert(detail.description.length > 500);
    assert(!/Similar Jobs|وظائف مشابهة|Site navigation|تسجيل الدخول/.test(detail.description));
    assert(!/<(?:div|p|li)\b/.test(detail.description));
  }
  const noSchema = parseTanqeebDetail(detailEn.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ''));
  assert.equal(noSchema.title, d.title); assert.equal(noSchema.description, d.description);
  assert.equal(noSchema.postDateMs, date('18 November 2026'));
  const raw = tanqeebToRawPosting(cards[0], d, NOW);
  assert(raw);
  // Review round 2, S2#11: the known deadline survives ingestion and normalisation.
  assert.equal(tanqeebToRawPosting(cards[0], { ...d, validThroughMs: NOW + 86_400_000 }, NOW)!.validThroughMs, NOW + 86_400_000);
  assert.equal(normalizePosting(tanqeebToRawPosting(cards[0], { ...d, validThroughMs: NOW + 86_400_000 }, NOW)!).validThroughMs, NOW + 86_400_000);
  assert.equal(tanqeebToRawPosting(cards[0], { ...d, validThroughMs: null }, NOW)!.validThroughMs, null);
  assert.equal(raw.source, 'tanqeeb'); assert.equal(raw.sourceJobId, cards[0].id);
  assert.equal(raw.publisher, 'Tanqeeb.com'); assert.equal(raw.contactEmail, cards[0].contactEmail);
  assert.equal(raw.applyLink, cards[0].applyUrl);
  assert.equal(tanqeebToRawPosting({ ...cards[0], confidential: true }, d, NOW)!.employerName, null);
  assert.equal(tanqeebToRawPosting({ ...cards[0], applyUrl: 'javascript:alert(1)' }, { ...d, applyUrl: null }, NOW)!.applyLink, cards[0].url);
  assert.equal(tanqeebToRawPosting(cards[0], { ...d, description: 'a'.repeat(MAX_POST_CHARS + 10) }, NOW)!.description.length, MAX_POST_CHARS + 10);
  assert.equal(tanqeebToRawPosting(cards[3], { ...d, postDateMs: null }, NOW)!.postedAtMs, NOW - 12 * 3_600_000);
  assert(tanqeebToRawPosting(cards[4], d, NOW)); // The regional URL still describes an Egypt job.
  assert(tanqeebToRawPosting(civil[1], d, NOW));
  const noCountryCard = { ...cards[4], country: null, locationText: null };
  const noCountryDetail = { ...d, country: null, locationText: null };
  for (const country of ['Egypt', 'EG', 'EGY', 'مصر']) {
    assert(tanqeebToRawPosting({ ...noCountryCard, country }, noCountryDetail, NOW));
    assert(tanqeebToRawPosting(noCountryCard, { ...noCountryDetail, country }, NOW));
  }
  for (const locationText of ['Egypt', 'Remote, Egypt', 'مصر', 'Cairo', 'القاهرة', 'Alexandria', '6th of October', 'المنصورة']) {
    assert(tanqeebToRawPosting({ ...noCountryCard, locationText }, noCountryDetail, NOW), locationText);
    assert(tanqeebToRawPosting(noCountryCard, { ...noCountryDetail, locationText }, NOW), locationText);
  }
  for (const locationText of [null, 'Remote', 'unknown', 'Riyadh, Saudi Arabia', 'دبي، الإمارات']) {
    assert.equal(tanqeebToRawPosting({ ...noCountryCard, locationText }, noCountryDetail, NOW), null);
    assert.equal(tanqeebToRawPosting(noCountryCard, { ...noCountryDetail, locationText }, NOW), null);
  }
  for (const country of ['SA', 'Saudi Arabia', 'US', 'unknown']) {
    // A known Egyptian city or the other template's Egypt country cannot override an explicit country.
    assert.equal(tanqeebToRawPosting({ ...cards[4], country }, d, NOW), null);
    assert.equal(tanqeebToRawPosting(cards[4], { ...d, country }, NOW), null);
  }
  assert.equal(tanqeebToRawPosting(cards[4], { ...d, locationText: 'Riyadh, Saudi Arabia' }, NOW), null);
  assert.equal(tanqeebToRawPosting({ ...noCountryCard, locationText: 'Cairo / Dubai' }, noCountryDetail, NOW), null);

  const contactRaw = { ...raw, description: 'An accountant vacancy in Cairo.', postedAtMs: NOW - 3_600_000 };
  const judge = (contactEmail: string) => {
    const p = normalizePosting({ ...contactRaw, contactEmail });
    return { p, check: judgePosting(p, { nowMs: NOW, holidays: new Set(), mx: { [contactEmail.split('@')[1]]: 'ok' } }).check };
  };
  const corporate = judge('hr@synthetic-company.test');
  assert.equal(corporate.p.recipient.applyEmail, 'hr@synthetic-company.test');
  assert.equal(corporate.p.applyContext, 'none'); assert.equal(corporate.check.disposition, 'email_needs_approval');
  assert(corporate.check.reasons.includes('no_apply_context')); assert(corporate.check.reasons.includes('no_recruitment_authority'));
  const gmail = judge('synthetic.applicant@gmail.com');
  assert.equal(gmail.p.recipient.applyEmail, 'synthetic.applicant@gmail.com');
  assert.equal(gmail.check.disposition, 'email_needs_approval'); assert(gmail.check.reasons.includes('free_mail'));
  const publisher = judge('hr@tanqeeb.com');
  assert.equal(publisher.check.disposition, 'kit'); assert(publisher.check.reasons.includes('publisher_address'));
  const repeated = normalizePosting({ ...contactRaw, contactEmail: 'hr@synthetic.test', description: 'Send CV to hr@synthetic.test' });
  assert.equal(repeated.recipient.applyEmail, 'hr@synthetic.test'); assert.equal(repeated.applyContext, 'positive');
  const multiple = normalizePosting({ ...contactRaw, contactEmail: 'hr@synthetic.test', description: 'Send CV to other@synthetic.test' });
  assert.equal(multiple.recipient.applyEmail, null); assert(multiple.flags.includes('multiple_emails'));
  const substring = normalizePosting({ ...contactRaw, contactEmail: 'hr@synthetic.test', description: 'Send CV to otherhr@synthetic.test' });
  assert.equal(substring.recipient.applyEmail, null); assert(substring.flags.includes('multiple_emails'));
  const negative = normalizePosting({ ...contactRaw, contactEmail: 'hr@synthetic.test', description: 'Support enquiries: hr@synthetic.test' });
  assert.equal(negative.applyContext, 'negative');
  for (const source of ['wuzzuf', 'bayt'] as const) assert.equal(normalizePosting({ ...contactRaw, source }).recipient.applyEmail, null);

  for (const disabled of [{}, { SANAD_TANQEEB_ENABLED: 'false' }, { SANAD_TANQEEB_ENABLED: 'TRUE' }]) {
    const s = scenario({ env: disabled, readRuntime: async () => assert.fail('disabled source must not read runtime'),
      fetchImpl: async () => assert.fail('disabled source must not fetch') });
    assert.equal((await collectTanqeeb(s.deps)).listingPages, 0); assert.equal(s.batches.length, 0);
  }
  const killed = scenario({ readRuntime: async () => ({ enabled: false, killed: true, dryRun: true }) });
  assert.equal((await collectTanqeeb(killed.deps)).listingPages, 0);
  for (const config of [{ SANAD_TANQEEB_MAX_DETAILS: '121' }, { SANAD_TANQEEB_MAX_LISTING_PAGES: '41' },
    { SANAD_TANQEEB_DELAY_MS: '-1' }, { SANAD_TANQEEB_MAX_DETAILS: 'NaN' }]) {
    const s = scenario({ env: { ...env, ...config } });
    assert.deepEqual((await collectTanqeeb(s.deps)).errors, ['invalid_config']); assert.equal(s.requests.length, 0);
  }
  const capped = scenario();
  const summary = await collectTanqeeb(capped.deps);
  assert.equal(summary.listingPages, 2); assert.equal(summary.cards, 5); assert.equal(summary.freshCards, 4);
  assert.equal(summary.details, 2); assert.equal(summary.postings, 2); assert.equal(summary.newPostings, 2);
  assert.equal(summary.nonEgypt, 0);
  assert.deepEqual(summary.errors, []); assert.equal(capped.batches.length, 1); assert.equal(capped.batches[0].length, 4);
  assert.equal(capped.requests.length, 4); assert.equal(capped.waits.length, 3);
  assert(capped.waits.every(ms => ms === 1500));
  for (let i = 1; i < capped.requests.length; i++) assert(capped.requests[i].at - capped.requests[i - 1].at >= 1500);
  assert(capped.requests[2].url.endsWith('/021502639.html')); // newest relative date first.
  assert.equal(summary.withContactEmail, 1); assert.deepEqual(summary.bySource, { Forasna: 1, 'Tanqeeb.com': 1 });
  assert(!JSON.stringify(summary).includes('@')); assert(!JSON.stringify(summary).includes(d.description));
  const again = await collectTanqeeb(capped.deps);
  assert.equal(again.alreadyStored, 2); assert.equal(again.newPostings, 2); // two other fresh cards remain.
  assert.equal(again.nonEgypt, 0);
  assert(capped.requests.some(request => request.url === cards[4].url)); // Actually fetch the regional detail URL.

  const skipped = scenario();
  for (const card of cards.filter(c => c.id !== cards[2].id)) {
    skipped.saved.set(`sanad_postings/${postingDocId('tanqeeb', card.id)}`, { sourceJobId: card.id });
  }
  const skip = await collectTanqeeb(skipped.deps);
  assert.equal(skip.alreadyStored, 4); assert.equal(skip.details, 0); assert.equal(skipped.requests.length, 2);
  assert.equal(skipped.batches.length, 1);
  const allListings = scenario({ env: { ...env, SANAD_TANQEEB_MAX_DETAILS: '0' } });
  assert.equal((await collectTanqeeb(allListings.deps)).listingPages, urls.length);
  assert.equal(new Set(allListings.requests.map(r => r.url)).size, urls.length);
  const customDelay = scenario({ env: { ...env, SANAD_TANQEEB_MAX_LISTING_PAGES: '2', SANAD_TANQEEB_MAX_DETAILS: '0', SANAD_TANQEEB_DELAY_MS: '2300' } });
  await collectTanqeeb(customDelay.deps); assert.deepEqual(customDelay.waits, [2300]);
  const unknownDate = scenario({ env: { ...env, SANAD_TANQEEB_MAX_LISTING_PAGES: '1', SANAD_TANQEEB_MAX_DETAILS: '0' },
    fetchImpl: async () => new Response(en.replace(/data-job-date="[^"]*"/g, 'data-job-date="unknown"')) });
  assert.equal((await collectTanqeeb(unknownDate.deps)).freshCards, 5);

  const foreignDetail = detailEn.replace('"addressCountry": "EG"', '"addressCountry": "SA"')
    .replace('"addressLocality": "Giza"', '"addressLocality": "Riyadh"');
  assert.notEqual(foreignDetail, detailEn);
  const nonEgypt = scenario({ fetchImpl: async input => new Response(/\/jobs\/\d+\.html$/.test(String(input)) ? foreignDetail : en) });
  const nonEgyptSummary = await collectTanqeeb(nonEgypt.deps);
  assert.equal(nonEgyptSummary.details, 2); assert.equal(nonEgyptSummary.nonEgypt, 2);
  assert.equal(nonEgyptSummary.postings, 0); assert.equal(nonEgyptSummary.newPostings, 0);
  assert.equal(nonEgyptSummary.withContactEmail, 0); assert.deepEqual(nonEgyptSummary.bySource, {});
  assert.deepEqual(nonEgyptSummary.errors, []); assert.equal(nonEgypt.saved.size, 0);

  for (const [status, error] of [[403, 'blocked'], [429, 'rate_limited']] as const) {
    let calls = 0;
    const s = scenario({ fetchImpl: async () => { calls++; return new Response('PRIVATE_SENTINEL hr@example.test', { status }); } });
    const result = await collectTanqeeb(s.deps);
    assert.deepEqual(result.errors, [error]); assert.equal(calls, 1); assert.equal(result.details, 0);
    assert(!JSON.stringify(result).includes('SENTINEL')); assert.equal(s.batches.length, 0);
  }
  const deadline = scenario({ deadlineMs: NOW + 29_000 });
  assert.deepEqual((await collectTanqeeb(deadline.deps)).errors, ['deadline']); assert.equal(deadline.requests.length, 0);
  const midDeadline = scenario({ deadlineMs: NOW + 31_000 });
  const mid = await collectTanqeeb(midDeadline.deps);
  assert.equal(mid.listingPages, 1); assert(mid.errors.includes('deadline')); assert.equal(mid.details, 0);
  let live = true;
  const runtimeKill = scenario({ readRuntime: async () => ({ enabled: live, killed: !live, dryRun: true }),
    sleep: async () => { live = false; } });
  const kill = await collectTanqeeb(runtimeKill.deps);
  assert.equal(kill.listingPages, 1); assert(kill.errors.includes('runtime_disabled'));

  let calls = 0;
  const failures = scenario({ fetchImpl: async () => {
    calls++; if (calls === 1) throw new Error('PRIVATE_SENTINEL hr@example.test');
    if (calls === 3) return new Response('PRIVATE_SENTINEL', { status: 500 });
    return new Response(calls === 2 ? en : detailEn);
  } });
  const failed = await collectTanqeeb(failures.deps);
  assert.equal(failed.listingPages, 2); assert.equal(failed.details, 2); assert.equal(failed.postings, 1);
  assert.deepEqual(failed.errors, ['listing:network', 'detail:http_500']); assert(!JSON.stringify(failed).includes('SENTINEL'));
  let detailCalls = 0;
  const blockedDetail = scenario({ fetchImpl: async input => {
    if (!/\/jobs\/\d+\.html$/.test(String(input))) return new Response(en);
    detailCalls++; return new Response('', { status: 403 });
  } });
  assert((await collectTanqeeb(blockedDetail.deps)).errors.includes('blocked')); assert.equal(detailCalls, 1);
  let collectedDetails = 0;
  const partialBlocked = scenario({ fetchImpl: async input => {
    if (!/\/jobs\/\d+\.html$/.test(String(input))) return new Response(en);
    return ++collectedDetails === 1 ? new Response(detailEn) : new Response('', { status: 429 });
  } });
  const partial = await collectTanqeeb(partialBlocked.deps);
  assert(partial.errors.includes('rate_limited')); assert.equal(partial.postings, 1); assert.equal(collectedDetails, 2);
  const timeout = scenario({ timeoutMs: 1, env: { ...env, SANAD_TANQEEB_MAX_LISTING_PAGES: '1' },
    fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('PRIVATE_SENTINEL')));
    }) });
  assert.deepEqual((await collectTanqeeb(timeout.deps)).errors, ['listing:timeout']);
  const brokenDb = scenario();
  brokenDb.deps.db = { doc: (path: string) => ({ path }), getAll: async () => { throw new Error('PRIVATE_SENTINEL'); } } as unknown as Firestore;
  const lookupFailure = await collectTanqeeb(brokenDb.deps);
  assert.deepEqual(lookupFailure.errors, ['revalidation:lookup_failed', 'listing:stored_lookup_failed']); assert.equal(lookupFailure.details, 0);

  const reports = fakeDb();
  await saveTanqeebRunReport(reports.db, { ok: true, skipped: 'disabled' }, NOW);
  assert.equal(reports.saved.size, 0);
  await saveTanqeebRunReport(reports.db, { ok: true, ms: 100, summary }, NOW);
  const report = reports.saved.get('sanad_config/tanqeeb_last_run')!;
  assert.equal(report.dataClass, 'public'); assert.equal(report.atMs, NOW); assert.deepEqual(report.summary, summary);
}

main().catch(error => {
  sanadLog.error('test:tanqeeb', 'fixture suite failed', error);
  process.exitCode = 1;
});
