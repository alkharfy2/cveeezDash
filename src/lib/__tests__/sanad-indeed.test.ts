import './sanad-test-guard';
import assert from 'node:assert/strict';
import { fetchIndeed, indeedToPosting, INDEED_API_URL } from '../sanad/sources/indeed';
import { collectIndeed } from '../sanad/jobs/collect-free';
import { normalizePosting } from '../sanad/jobs/normalize';
import { SupplyMemory } from './sanad-supply-memory';

const NOW = Date.parse('2026-12-25T04:50:00Z');
const job = (key: string, over: object = {}) => ({ key, title: 'Accountant', sourceEmployerName: 'Test Trading', dateOnIndeed: NOW - 3_600_000,
  description: { html: '<p>We need an accountant.</p><script>x()</script><p>Work Location: In person</p>' }, location: { countryCode: 'EG', admin1Code: 'C', city: 'القاهرة' },
  employer: { name: 'Test Trading', dossier: { links: { corporateWebsite: null } } }, recruit: { viewJobUrl: `http://eg.indeed.com/job/${key}` }, ...over });
const page = (jobs: unknown[], nextCursor: string | null) => Response.json({ data: { jobSearch: { pageInfo: { nextCursor }, results: jobs.map(one => ({ job: one })) } } });

async function main() {
  const raw = indeedToPosting(job('a1'), NOW)!;
  assert.deepEqual([raw.applyLink, raw.locationText, raw.description.includes('x()'), raw.publisher], ['https://eg.indeed.com/viewjob?jk=a1', 'القاهرة, Cairo, Egypt', false, 'Indeed']);
  assert.deepEqual([normalizePosting(raw).roleId, normalizePosting(raw).place.governorate], ['acc_general', 'cairo']);
  // The company's own page when there is one; the governorate when the town says nothing.
  assert.equal(indeedToPosting(job('a2', { recruit: { viewJobUrl: 'https://careers.example.com/2' } }), NOW)!.applyLink, 'https://careers.example.com/2');
  assert.equal(normalizePosting(indeedToPosting(job('a3', { location: { countryCode: 'EG', admin1Code: 'GH', city: null } }), NOW)!).place.governorate, 'gharbia');
  assert.equal(indeedToPosting(job('a4', { location: { countryCode: 'SA' } }), NOW), null);
  assert.equal(indeedToPosting(job('../a5'), NOW), null); assert.equal(indeedToPosting(null, NOW), null);

  // Page after page by the cursor it gives, and it stops at the first refusal: no second try, no other name.
  const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
  const answers = (...list: (Response | Error)[]) => (async (url: string, init: RequestInit) => {
    sent.push({ url, body: String(init.body), headers: init.headers as Record<string, string> });
    const next = list.shift()!; if (next instanceof Error) throw next; return next;
  }) as unknown as typeof fetch;
  const all = await fetchIndeed('test-key', { nowMs: NOW, gapMs: 0, fetchImpl: answers(page([job('b1'), job('b2')], 'next"1'), page([job('b2'), job('b3')], null)) });
  assert.deepEqual([all.postings.map(p => p.sourceJobId), all.pages, all.error], [['b1', 'b2', 'b3'], 2, null]);
  assert.ok(sent.every(one => one.url === INDEED_API_URL && one.headers['indeed-api-key'] === 'test-key'));
  assert.ok(!sent[0].body.includes('cursor:') && JSON.parse(sent[1].body).query.includes('cursor: "next\\"1"'));
  for (const status of [401, 403, 429]) {
    sent.length = 0;
    const refused = await fetchIndeed('test-key', { nowMs: NOW, gapMs: 0, fetchImpl: answers(page([job('c1')], 'more'), new Response('', { status }), page([job('c2')], null)) });
    assert.deepEqual([refused.postings.length, refused.error, sent.length], [1, `http_${status}`, 2]);
  }
  assert.equal((await fetchIndeed('test-key', { nowMs: NOW, fetchImpl: answers(Response.json({ errors: [{ message: 'x' }] })) })).error, 'shape');
  assert.equal((await fetchIndeed('test-key', { nowMs: NOW, fetchImpl: answers(new Error('slow')) })).error, 'network');
  sent.length = 0;
  const endless = await fetchIndeed('test-key', { nowMs: NOW, gapMs: 0, fetchImpl: answers(...Array.from({ length: 9 }, (_, i) => page([job(`d${i}`)], 'again'))) });
  assert.equal(endless.pages, 6);

  // No key on the server: not one request. With it: the jobs in our fields are stored, side by side, and nothing else.
  const memory = new SupplyMemory(), alertDeps = { runtime: { enabled: false } } as never;
  const deps = { db: memory.db, nowMs: NOW, deadlineMs: Date.now() + 60_000, holidays: new Set<string>(), alertDeps };
  assert.deepEqual(await collectIndeed({ ...deps, env: {}, fetchImpl: () => { throw new Error('not asked'); } }), { skipped: 'no_key' });
  const stored = await collectIndeed({ ...deps, env: { SANAD_INDEED_API_KEY: ' test-key ' }, fetchImpl: answers(page([job('e1'), job('e2', { title: 'Guest Relations Agent' }),
    job('e3', { title: 'Sales Representative', employer: { name: 'Second Company' } })], null)) });
  assert.ok(!('skipped' in stored));
  assert.deepEqual([stored.jobs, stored.noRole, stored.postings, stored.newPostings, stored.pending, stored.errors], [3, 1, 2, 2, 0, []]);
  assert.deepEqual(stored.byDisposition, { kit: 2 });
  assert.equal([...memory.docs.keys()].filter(path => path.startsWith('sanad_vacancies/')).length, 2);
  console.log('✓ Indeed: off without a key, page by page, a refusal ends the run');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
