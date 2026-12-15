// L3 contract: JSearch connector against a local fake server, then B4 normalisation + B6 checks on
// every fixture job. No real service is reachable (L0 guard).
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { fetchJSearch, fetchJSearchUsage, mapJSearchJob } from '../sanad/sources/jsearch';
import { buildJSearchParams } from '../sanad/jobs/roles';
import { judgePosting, normalizePosting, prohibitsEmail } from '../sanad/jobs/normalize';
import { deobfuscateEmails } from '../sanad/jobs/deobfuscate';

const FIXTURE = readFileSync(join(process.cwd(), 'src/lib/__tests__/fixtures/sanad/jsearch-search-v2.json'), 'utf8');
const NOW = Date.parse('2026-11-22T10:00:00+02:00'); // a Sunday

async function main() {
  const probes: string[] = [];
  for (const [apiKey, remaining] of [['rotation-first', 0], ['rotation-second', 5], ['rotation-unknown', null]] as const) {
    const usage = await fetchJSearchUsage({ apiKey, fetchImpl: async (url, init) => {
      assert.equal(new URL(String(url)).pathname, '/usage');
      probes.push(new Headers(init?.headers).get('x-api-key')!);
      return remaining === null ? new Response('private error', { status: 503 })
        : Response.json({ data: { quotas: [{ name: 'Requests', remaining }] } });
    } });
    assert.deepEqual(usage, remaining === null ? null : { remaining, periodEnd: null });
    assert(!JSON.stringify(usage).includes(apiKey));
  }
  assert.deepEqual(probes, ['rotation-first', 'rotation-second', 'rotation-unknown']);
  const seen: { path: string; query: Record<string, string>; key: string | undefined }[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const key = req.headers['x-api-key'] as string | undefined;
    seen.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), key });
    if (key !== 'test-key') { res.writeHead(403).end('{"message":"Invalid API key"}'); return; }
    const q = u.searchParams.get('query') ?? '';
    if (q.startsWith('auditor')) { res.writeHead(429).end('{"message":"Monthly quota exceeded"}'); return; }
    if (q.startsWith('architect')) { res.writeHead(429).end('{"message":"Too many requests"}'); return; }
    if (q.startsWith('cost')) { res.writeHead(200, { 'content-type': 'application/json' }).end('<html>oops'); return; }
    if (q.startsWith('sales')) { res.writeHead(500).end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(FIXTURE);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jsearch`;
  const deps = { apiKey: 'test-key', baseUrl, nowMs: NOW };

  try {
    // ── Contract: path, params from canonical ids only (S10), key in the header ──
    const ok = await fetchJSearch(buildJSearchParams('acc_general', 'greater_cairo', 'today'), deps);
    assert.equal(ok.ok, true);
    assert.equal(ok.pagesRequested, 1);
    assert.equal(ok.postings.length, 9, 'the job with no description is skipped');
    assert.deepEqual(seen[0], {
      path: '/jsearch/search-v2',
      query: { query: 'accountant jobs in Cairo', country: 'eg', date_posted: 'today', num_pages: '1' },
      key: 'test-key',
    });
    assert.ok(!JSON.stringify(ok).includes('test-key'), 'the key never appears in results');
    console.log('✓ contract: GET /search-v2, canonical params, x-api-key header');

    // ── Errors are results, never retries ──
    const err = async (role: Parameters<typeof buildJSearchParams>[0], apiKey = 'test-key') =>
      fetchJSearch(buildJSearchParams(role, 'greater_cairo', 'today'), { ...deps, apiKey });
    const before = seen.length;
    assert.equal((await err('acc_audit')).error, 'quota_exhausted');
    assert.equal((await err('eng_architect')).error, 'rate_limited');
    assert.equal((await err('acc_cost')).error, 'bad_response');
    assert.equal((await err('eng_sales')).error, 'http_error');
    assert.equal((await err('eng_civil', 'wrong')).error, 'unauthorized');
    assert.equal(seen.length - before, 5, 'exactly one request per call — no automatic retry');
    const dead = await fetchJSearch(buildJSearchParams('eng_civil', 'greater_cairo', 'today'), { ...deps, baseUrl: 'http://127.0.0.1:9/jsearch' });
    assert.equal(dead.error, 'network');
    console.log('✓ errors: quota / 429 / bad JSON / 5xx / 403 / network returned once, never retried');

    const warnings: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      const shapeDeps = { ...deps, fetchImpl: async () => new Response(JSON.stringify({
        status: 'PRIVATE_BODY_SENTINEL', unexpected: { text: 'PRIVATE_BODY_SENTINEL' },
      })) };
      const shape = await fetchJSearch(buildJSearchParams('acc_general', 'greater_cairo', 'today'), shapeDeps);
      assert.equal(shape.error, 'bad_response');
      assert.equal(shape.diagnostic?.category, 'unexpected_shape');
      assert.deepEqual(shape.diagnostic?.keys, ['status', 'unexpected']);
      await fetchJSearch(buildJSearchParams('acc_general', 'greater_cairo', 'today'), shapeDeps);
      assert.equal(warnings.length, 1, 'the same shape is logged once');
      const logs = JSON.stringify(warnings);
      assert.ok(logs.includes('unexpected_shape') && logs.includes('unexpected'));
      assert.ok(!logs.includes('PRIVATE_BODY_SENTINEL'), 'provider values never reach logs');
      for (const [jobs, category] of [[[], 'empty_jobs'], [[{ job_id: 'PRIVATE_BODY_SENTINEL' }], 'unmappable_jobs']] as const) {
        const empty = await fetchJSearch(buildJSearchParams('acc_general', 'greater_cairo', 'today'), {
          ...deps, fetchImpl: async () => new Response(JSON.stringify({ data: { jobs } })),
        });
        assert.equal(empty.ok, true);
        assert.deepEqual(empty.postings, []);
        assert.equal(empty.diagnostic?.category, category);
        assert.equal(empty.diagnostic?.items, jobs.length);
      }
      assert.ok(!JSON.stringify(warnings).includes('PRIVATE_BODY_SENTINEL'));
      console.log('✓ shape diagnostics: category and keys only; deduplicated logs; zero-item counts; no body values');
    } finally {
      console.warn = originalWarn;
    }

    // ── B4 + B6 on every fixture job ──
    const mx = { 'acme-eg.test': 'ok', 'mep-builders.test': 'ok', 'obfus-co.test': 'ok', 'volt.test': 'ok', 'gmail.com': 'ok', 'cash-jobs.test': 'ok' } as const;
    const judged = Object.fromEntries(ok.postings.map((p) => {
      const j = judgePosting(normalizePosting(p), { nowMs: NOW, mx });
      return [p.sourceJobId, j];
    }));
    const d = (id: string) => [judged[id].check.disposition, judged[id].check.channel];
    assert.deepEqual(d('J1-email-auto'), ['email_needs_approval', 'email'], 'CHK-3: MX-valid domain + matching poster-supplied website and careers page still need customer approval');
    assert.equal(judged['J1-email-auto'].posting.sameDomainJobPage, true);
    assert.deepEqual(judged['J1-email-auto'].check.reasons, ['no_recruitment_authority']);
    assert.equal(judgePosting(judged['J1-email-auto'].posting, { nowMs: NOW, mx, curatedKnown: true }).check.disposition,
      'email_auto', 'CHK-3: independent curated trust still permits automatic email when every other check passes');
    assert.equal(judged['J1-email-auto'].posting.recipient.applyEmail, 'careers@acme-eg.test');
    assert.equal(judged['J1-email-auto'].posting.roleId, 'acc_general');
    assert.equal(judged['J1-email-auto'].posting.seniority, 'junior_1_3');
    assert.deepEqual([judged['J1-email-auto'].posting.place.governorate, judged['J1-email-auto'].posting.place.metro], ['cairo', 'greater_cairo']);
    assert.equal(judged['J1-email-auto'].freshness.fresh, true);
    assert.equal(judged['J1-email-auto'].posting.applyUrl, 'https://careers.acme-eg.test/jobs/101', "employer's own page preferred");

    assert.deepEqual(d('J2-publisher-footer'), ['kit', 'site'], "a job board's helpdesk is never the inbox");
    assert.ok(judged['J2-publisher-footer'].check.reasons.includes('publisher_address'));
    assert.equal(judged['J2-publisher-footer'].posting.employerDomain, null, 'a LinkedIn company page is not an employer domain');
    assert.equal(judged['J2-publisher-footer'].posting.place.governorate, 'giza');

    assert.deepEqual(d('J3-generic-no-authority'), ['email_needs_approval', 'email']);
    assert.deepEqual(judged['J3-generic-no-authority'].check.reasons, ['generic_address', 'no_recruitment_authority']);
    assert.deepEqual(d('J4-two-emails'), ['kit', 'site'], 'two addresses → never a picked recipient');
    assert.deepEqual(d('J5-fee'), ['drop', null], '«بدون خبرة، لازم تدفع رسوم ملف» is dropped');
    assert.deepEqual(d('J6-free-mail'), ['email_needs_approval', 'email']);
    assert.ok(judged['J6-free-mail'].check.reasons.includes('free_mail'));
    assert.deepEqual(d('J8-obfuscated'), ['email_needs_approval', 'email'], 'a de-obfuscated address is never autopilot');
    assert.ok(judged['J8-obfuscated'].check.reasons.includes('deobfuscated'));
    assert.equal(judged['J8-obfuscated'].posting.recipient.applyEmail, 'hr@obfus-co.test');
    assert.deepEqual(judged['J8-obfuscated'].posting.deobfuscated, ['bracket_at', 'bracket_dot']);
    // Without an MX verdict, nothing is autopilot (review P4).
    assert.equal(judgePosting(normalizePosting(ok.postings[0]), { nowMs: NOW, curatedKnown: true }).check.disposition, 'email_needs_approval');
    assert.deepEqual(d('J9-stale'), ['email_needs_approval', 'email']);
    assert.deepEqual(judged['J9-stale'].check.reasons, ['not_fresh', 'no_recruitment_authority'], '«قبل ٦ أيام» on a Sunday is > 72 working hours and poster metadata is not independent trust');
    assert.equal(judged['J10-riyadh'].posting.place.nonEgypt, true);
    console.log('✓ fixture jobs: curated trust required for auto; kit / needs-approval / drop exactly as the B6 table says');

    // ── De-obfuscation never turns prose into an address (reviews G1, P1) ──
    for (const prose of ['Follow us @ 01001234567 or visit us', 'Interviews daily 9am @ acme.com', 'Visit us @ acme.com', 'send to hr @ acme.com please', 'look at our site dot com']) {
      assert.equal(deobfuscateEmails(prose).text, prose, prose);
    }
    assert.equal(deobfuscateEmails('hr(at)acme(dot)com').text, 'hr@acme.com');
    assert.equal(deobfuscateEmails('hr [at] acme.com').text, 'hr@acme.com');

    // ── End-to-end on hostile posts (reviews P1–P3) ──
    const post = (description: string) => judgePosting(normalizePosting({
      ...ok.postings[0], sourceJobId: 'x', description,
    }), { nowMs: NOW, mx });
    assert.equal(post('Accountant wanted. Apply through our careers page. Visit us @ acme-eg.test').check.channel, 'site', 'P1: no invented us@');
    for (const warning of ['Do not send your CV to', "Don't email", 'Dont send', 'do not sned',
      'ماتبعتش السي في', 'متبعتش', 'لا ترسل', 'ممنوع الإرسال', 'التقديم من الموقع فقط', 'Apply through our website only']) {
      const blocked = post(warning + ' careers@acme-eg.test');
      assert.equal(blocked.check.channel, 'site', warning);
      assert(blocked.check.reasons.includes('not_apply_address'));
    }
    assert.equal(post('Send CV to careers@acme-eg.test. Apply through our website only').check.channel, 'site');
    // A candidate qualifier is not a channel prohibition.
    assert.equal(prohibitsEmail('Please do not apply if you have less than 3 years. Send your CV to careers@acme-eg.test'), false);
    assert.equal(prohibitsEmail('لا تتقدم لو خبرتك أقل من 3 سنين، ابعت السي في على careers@acme-eg.test'), false);
    assert.equal(prohibitsEmail('Do not apply via email. Use the portal.'), true);
    const pressPost = post('Applications through our careers page only. Media enquiries: newsroom@acme-eg.test');
    assert.deepEqual([pressPost.check.channel, pressPost.check.reasons.includes('not_apply_address')], ['site', true], 'P2: an enquiries address is not an inbox');
    assert.equal(post('Candidates must pay EGP 300 before the interview. Send your CV to careers@acme-eg.test.').check.disposition, 'drop', 'P3');
    // Review B2: a generic verb never overrides a negative label; salary is not a fee.
    const press2 = post('Apply on our site. Media enquiries: send requests to newsroom@acme-eg.test');
    assert.ok(press2.check.reasons.includes('not_apply_address'), 'P2: "send" does not override «enquiries»');
    const salaryPost = post('We pay EGP 15000 per month. Send your CV to careers@acme-eg.test.');
    assert.equal(salaryPost.check.disposition, 'email_needs_approval', 'Q1: salary is not a fee; independent domain trust is still required');
    assert.ok(!salaryPost.check.reasons.includes('fee_request'), 'Q1: salary is not a fee');
    const mixed = post('For inquiries and CV submission email careers@acme-eg.test');
    assert.ok(mixed.check.reasons.includes('no_apply_context'), 'mixed label → the customer decides');
    assert.equal(mapJSearchJob({ job_id: 'x', job_title: 't', job_description: 'd', job_posted_at_timestamp: 1_700_000_000 }, NOW)?.postedAtMs, 1_700_000_000_000);
    console.log('✓ de-obfuscation: fixed transforms only, and only into a valid mailbox');
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
