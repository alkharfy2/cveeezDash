import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { APIFY_SITES, apifyCost, baytItemToPosting, runApifyActor, wuzzufItemToPosting } from '../sanad/sources/apify';
import { apifyCaps, apifyConfigured, apifyRetryPlan, baytStartUrls, collectApify, WUZZUF_QUERY_ROLE_IDS, wuzzufQueryOrder, type ApifyCollectDeps } from '../sanad/jobs/collect-apify';
import { judgePosting, normalizePosting } from '../sanad/jobs/normalize';
import { MAX_POST_CHARS } from '../sanad/jobs/parse';
import { EMPTY_LEDGER, evaluateReserve, evaluateSettle, type BudgetCaps } from '../sanad/budget/ledger';
import { SANAD_ROLE_IDS, SANAD_ROLES } from '../sanad/jobs/roles';
import { sanadLog } from '../sanad/redact';
import { keyId } from '../sanad/sources/keyring';
import { APIFY_NOW as NOW, WUZZUF_ITEM as W, BAYT_ITEM as B } from './fixtures/sanad/apify';
/** One Bayt run plus one Wuzzuf run per query role. */
const RUNS = WUZZUF_QUERY_ROLE_IDS.length + 1;

const env = { SANAD_ENABLED: 'true', SANAD_APIFY_ENABLED: 'true', SANAD_APIFY_TOKEN: 'fake-apify-secret' };
const runtime = async () => ({ enabled: true, killed: false, dryRun: true });
const db = {} as Firestore;
const baseUrl = 'http://127.0.0.1:9999';

const runResponse = (status = 'SUCCEEDED', extra: Record<string, unknown> = {}) =>
  Response.json({ data: { id: 'run1', status, defaultDatasetId: 'dataset1', ...extra } });

/** Keep collection scenarios focused on actor inputs/items, while exercising all three async endpoints. */
function asyncActor(itemsForStart: typeof fetch): typeof fetch {
  let nextId = 0;
  const datasets = new Map<string, Response>();
  const limits = new Map<string, number>();
  return async (url, init) => {
    const parsed = new URL(String(url));
    assert(!parsed.searchParams.has('token')); assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${env.SANAD_APIFY_TOKEN}`);
    if (parsed.pathname.endsWith('/runs')) {
      assert.equal(init?.method, 'POST');
      const id = `r${++nextId}`;
      const items = await itemsForStart(url, init);
      datasets.set(id, items);
      limits.set(id, JSON.parse(init!.body as string).maxResults);
      return runResponse('RUNNING', { id, defaultDatasetId: id });
    }
    assert.equal(init?.method ?? 'GET', 'GET');
    if (parsed.pathname.startsWith('/v2/actor-runs/')) {
      const id = parsed.pathname.split('/').pop()!;
      assert(datasets.has(id));
      return runResponse('SUCCEEDED', { id, defaultDatasetId: id });
    }
    assert(parsed.pathname.startsWith('/v2/datasets/'));
    assert.equal(parsed.searchParams.get('clean'), 'true'); assert.equal(parsed.searchParams.get('format'), 'json');
    const id = parsed.pathname.split('/')[3];
    assert.equal(parsed.searchParams.get('limit'), String(limits.get(id)));
    return datasets.get(id)!;
  };
}

/** Exercise the real pure ledger rules, with a local in-memory persistence seam. */
function fakeBudget() {
  let state = { ...EMPTY_LEDGER };
  const reservations = new Map<string, { amount: number; settled: boolean }>();
  const amounts: number[] = [], actuals: (number | null)[] = [];
  const budget: NonNullable<ApifyCollectDeps['budget']> = {
    reserve: async (_db, req) => {
      assert.equal(req.api, 'apify'); assert.equal(req.pool, 'paid');
      assert.equal(req.caps!.freePool, 0); assert.equal(req.caps!.anchorDay, 28);
      assert(!reservations.has(req.attemptId));
      const decision = evaluateReserve(state, req.amount, req.pool, req.caps!);
      if (decision.next) {
        state = decision.next; reservations.set(req.attemptId, { amount: req.amount, settled: false }); amounts.push(req.amount);
      }
      return { ...decision, period: '2026-11-28' };
    },
    settle: async (_db, req) => {
      const r = reservations.get(req.attemptId)!;
      assert(r && !r.settled); r.settled = true;
      state = evaluateSettle(state, r.amount, 'paid', req.actual); actuals.push(req.actual);
      return true;
    },
  };
  return { budget, amounts, actuals, state: () => state };
}

async function main() {
  // Stage 2 #4: source text beyond the model bound must reach deterministic safety checks.
  for (const mapper of [wuzzufItemToPosting, baytItemToPosting]) {
    for (const tail of ['', 'Application fee: EGP 300.']) {
      const raw = mapper({ ...W, description: 'duties '.repeat(2000) + tail }, NOW)!;
      assert(raw.description.length > MAX_POST_CHARS);
      const normalized = normalizePosting(raw);
      assert.equal(normalized.description.length, MAX_POST_CHARS); assert(normalized.flags.includes('truncated'));
      assert.equal(normalized.flags.includes('fee_request'), Boolean(tail));
      assert.equal(judgePosting(normalized, { nowMs: NOW }).check.disposition, tail ? 'drop' : 'hold');
    }
    assert.equal(mapper({ ...W, description: 'x'.repeat(MAX_POST_CHARS * 5) }, NOW)!.description.length, MAX_POST_CHARS * 4);
  }
  // Stage 2 #2: salvaging a dataset never refunds an unconfirmed running actor.
  for (const abortStatus of ['throw', 500, 200] as const) {
    const ledger = fakeBudget(), logs: unknown[][] = [], warn = sanadLog.warn;
    sanadLog.warn = (...args) => { logs.push(args); };
    try {
      const result = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), baseUrl,
        readRuntime: runtime, caps: { total: 1_000_000, freePool: 0, anchorDay: 28 }, budget: ledger.budget,
        fetchImpl: async url => {
          const path = new URL(String(url)).pathname;
          if (path.includes('wuzzuf')) return runResponse('SUCCEEDED', { defaultDatasetId: 'empty' });
          if (path === '/v2/datasets/empty/items') return Response.json([]);
          if (path.endsWith('/runs')) return runResponse('RUNNING', { usageTotalUsd: 0.1 });
          if (path.endsWith('/abort')) {
            if (abortStatus === 'throw') throw new Error('synthetic abort failure');
            return new Response(null, { status: abortStatus });
          }
          if (path.startsWith('/v2/actor-runs/')) return new Response(null, { status: 500 });
          return Response.json([null]);
        } });
      const baytBill = abortStatus === 200 ? apifyCost('bayt', 1) : apifyCost('bayt', 250);
      assert.equal(result.spentMicroUsd, baytBill + WUZZUF_QUERY_ROLE_IDS.length * apifyCost('wuzzuf', 0));
      assert.equal(ledger.state().spent, result.spentMicroUsd); assert.equal(ledger.state().reserved, 0);
      assert.equal(logs.length, abortStatus === 200 ? 0 : 1);
      if (logs.length) assert.deepEqual(logs[0], ['collect-apify', 'billing_unconfirmed', { runId: 'run1', site: 'bayt' }]);
    } finally { sanadLog.warn = warn; }
  }
  const w = wuzzufItemToPosting(W, NOW)!;
  const b = baytItemToPosting(B, NOW)!;
  assert.equal(w.source, 'wuzzuf'); assert.equal(b.source, 'bayt');
  assert.equal(w.sourceJobId, W.jobId); assert.equal(w.employerName, null);
  assert.equal(b.employerName, B.company); assert.equal(w.publisher, 'wuzzuf');
  assert.equal(w.locationText, W.location); assert.equal(w.postedAtMs, Date.parse(W.postedAt));
  assert.deepEqual(w.applyOptions, []); assert.deepEqual(b.applyOptions, []);
  assert.equal(w.applyLink, W.applyUrl); assert.equal(b.applyLink, B.applyUrl);
  assert.equal(wuzzufItemToPosting({ ...W, company: undefined, title: ' ', titleArabic: 'محاسب' }, NOW)!.title, 'محاسب');
  assert.equal(baytItemToPosting({ ...B, title: '', titleArabic: 'مهندس مدني', company: undefined }, NOW)!.employerName, null);
  assert.equal(wuzzufItemToPosting({ ...W, applyUrl: '' }, NOW)!.applyLink, W.canonicalUrl);
  assert.equal(wuzzufItemToPosting({ ...W, applyUrl: '', canonicalUrl: '', url: B.url }, NOW)!.applyLink, B.url);
  assert.equal(baytItemToPosting({ ...B, applyUrl: undefined }, NOW)!.applyLink, B.url);
  assert.equal(baytItemToPosting({ ...B, location: 'Egypt', city: 'Alexandria', postedAt: 'invalid' }, NOW)!.locationText, 'Egypt, Alexandria');
  assert.equal(baytItemToPosting({ ...B, postedAt: 'invalid' }, NOW)!.postedAtMs, null);
  assert.equal(wuzzufItemToPosting({ ...W, description: 'x'.repeat(MAX_POST_CHARS + 10) }, NOW)!.description.length, MAX_POST_CHARS + 10);
  for (const [mapper, fixture] of [[wuzzufItemToPosting, W], [baytItemToPosting, B]] as const) {
    assert.equal(mapper({ ...fixture, locationCountry: 'Saudi Arabia' }, NOW), null);
    assert.equal(mapper({ ...fixture, locationCountry: undefined, location: 'Riyadh, Saudi Arabia' }, NOW), null);
    assert.equal(mapper({ ...fixture, locationCountry: undefined, location: 'Remote' }, NOW), null);
    assert.equal(mapper({ ...fixture, jobId: null }, NOW), null);
    assert.equal(mapper(null, NOW), null);
    assert.equal(mapper({ ...fixture, title: '', titleArabic: '' }, NOW), null);
  }
  for (const posting of [w, b, { ...w, description: 'Send your CV to hr@synthetic-company.test' },
    { ...b, description: 'Send CV to hr [at] synthetic-company [dot] test' }]) {
    const p = normalizePosting(posting);
    assert.equal(p.recipient.applyEmail, null);
    assert.deepEqual(p.recipient.candidates, []);
    assert.equal(judgePosting(p, { nowMs: NOW, holidays: new Set() }).check.disposition, 'kit');
  }
  console.log('✓ Wuzzuf/Bayt mapping, missing company, Arabic title, Egypt filter, bounds, links, KIT-only judge');

  let requests = 0;
  const success = await runApifyActor(APIFY_SITES.wuzzuf.actor, { query: 'accountant', country: 'EG' }, {
    token: env.SANAD_APIFY_TOKEN, baseUrl, fetchImpl: async (url, init) => {
      requests++;
      assert(!String(url).includes(env.SANAD_APIFY_TOKEN));
      const parsed = new URL(String(url));
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${env.SANAD_APIFY_TOKEN}`);
      assert(init?.signal);
      if (requests === 1) {
        assert.equal(parsed.pathname, '/v2/acts/blackfalcondata~wuzzuf-scraper/runs');
        assert.equal(parsed.searchParams.get('timeout'), '120');
        assert.equal(parsed.searchParams.get('waitForFinish'), '60');
        assert.equal(init?.method, 'POST');
        assert.deepEqual(JSON.parse(init!.body as string), { query: 'accountant', country: 'EG' });
        return runResponse(); // Immediate success must skip polling.
      }
      assert.equal(parsed.pathname, '/v2/datasets/dataset1/items');
      assert.equal(parsed.searchParams.get('limit'), null);
      assert.equal(init?.method ?? 'GET', 'GET');
      return Response.json([W]);
    },
  });
  assert.equal(success.ok, true); assert.deepEqual(success.items, [W]); assert.equal(requests, 2);
  assert.equal(success.runStatus, 'SUCCEEDED');
  // A refused run start (bad token, no credit, plan limit) creates no run: the caller may rotate to another token.
  for (const [status, error] of [[401, 'token_rejected'], [402, 'token_rejected'], [403, 'token_rejected'], [429, 'rate_limited'], [500, 'http_error']] as const) {
    const r = await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl,
      fetchImpl: async () => new Response('SECRET_ITEM_SENTINEL', { status }) });
    assert.equal(r.error, error); assert.equal(r.status, status); assert.equal(r.started, false);
    assert(!JSON.stringify(r).includes('SENTINEL'));
  }
  // Once a run exists, an auth failure on its dataset keeps the old mapping and reports the run as started.
  for (const status of [401, 403]) {
    let calls = 0;
    const r = await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl,
      fetchImpl: async () => ++calls === 1 ? runResponse() : new Response('SECRET_ITEM_SENTINEL', { status }) });
    assert.equal(r.error, 'unauthorized'); assert.equal(r.started, true); assert.equal(calls, 2);
  }
  assert.equal((await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl,
    fetchImpl: async () => Response.json({ not: 'an array' }) })).error, 'bad_response');
  assert.equal((await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl,
    fetchImpl: async () => { throw new Error(env.SANAD_APIFY_TOKEN); } })).error, 'network');
  assert.equal((await runApifyActor('../bad', {}, { token: 'fake', baseUrl })).error, 'invalid_request');
  assert.equal((await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: '', baseUrl })).error, 'invalid_request');
  assert.equal((await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl, timeoutMs: 1,
    fetchImpl: async (_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('abort')))) })).error, 'timeout');
  for (const extra of [{ id: '../x' }, { defaultDatasetId: '../x' }, { status: 'UNKNOWN' }]) {
    let calls = 0;
    const invalid = await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl,
      fetchImpl: async () => { calls++; return runResponse('SUCCEEDED', extra); } });
    assert.equal(invalid.error, 'bad_response'); assert.equal(calls, 1);
  }
  for (const maxItems of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const invalid = await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl, maxItems,
      fetchImpl: async () => assert.fail('invalid item limit must not fetch') });
    assert.equal(invalid.error, 'invalid_request');
  }
  for (const payload of [null, {}, 'not an array']) {
    let calls = 0;
    const invalid = await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl,
      fetchImpl: async () => ++calls === 1 ? runResponse() : Response.json(payload) });
    assert.equal(invalid.error, 'bad_response'); assert.equal(calls, 2);
  }
  // Review round 2, S2#18: a malformed poll of a running actor goes through abort/reconciliation; the zero bill of
  // the creation response is never settled, and a failed abort leaves billing unconfirmed.
  for (const abortOk of [true, false]) {
    const paths: string[] = [];
    const lost = await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl,
      fetchImpl: async (url) => {
        const path = new URL(String(url)).pathname; paths.push(path);
        if (paths.length === 1) return runResponse('RUNNING', { usageTotalUsd: 0 });
        if (path.endsWith('/abort')) return new Response(null, { status: abortOk ? 200 : 500 });
        if (path.includes('/datasets/')) return Response.json([]);
        return new Response('not json', { status: 200 });
      } });
    assert(paths.some(p => p.endsWith('/abort')), 'malformed poll reaches the abort path');
    assert.equal(lost.chargedMicroUsd, undefined, 'the creation-time zero bill is not the charge');
    assert.equal(lost.billingUnconfirmed === true, !abortOk);
  }
  for (const usageTotalUsd of [0, 0.0012345, -1, '0.248', null, undefined]) {
    let calls = 0;
    const charged = await runApifyActor(APIFY_SITES.bayt.actor, {}, { token: 'fake', baseUrl,
      fetchImpl: async () => {
        calls++;
        if (calls === 1) return runResponse('RUNNING', { usageTotalUsd: 0.248 });
        if (calls === 2) return runResponse('SUCCEEDED', { usageTotalUsd });
        return Response.json([]);
      } });
    assert.equal(charged.ok, true); assert.equal(calls, 3);
    assert.equal(charged.chargedMicroUsd, typeof usageTotalUsd === 'number' && usageTotalUsd >= 0
      ? Math.round(usageTotalUsd * 1_000_000) : undefined, 'only the last run object supplies the charge');
  }
  const abortCalls: string[] = [];
  let pollSignal: AbortSignal | null | undefined;
  const salvaged = await runApifyActor(APIFY_SITES.bayt.actor, {}, {
    token: 'fake', baseUrl, timeoutMs: 200, maxItems: 250, fetchImpl: async (url, init) => {
      const parsed = new URL(String(url)); abortCalls.push(parsed.pathname);
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fake');
      if (parsed.pathname.endsWith('/runs')) return runResponse('RUNNING', { usageTotalUsd: 0.1 });
      if (parsed.pathname === '/v2/actor-runs/run1') {
        assert.equal(parsed.searchParams.get('waitForFinish'), '1'); pollSignal = init?.signal;
        return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('abort'))));
      }
      assert.notEqual(init?.signal, pollSignal); assert.equal(init?.signal?.aborted, false);
      if (parsed.pathname.endsWith('/abort')) {
        assert.equal(init?.method, 'POST'); throw new Error('abort failed');
      }
      assert.equal(parsed.pathname, '/v2/datasets/dataset1/items');
      assert.equal(parsed.searchParams.get('limit'), '250');
      return Response.json([B]);
    },
  });
  assert.equal(salvaged.ok, true); assert.deepEqual(salvaged.items, [B]);
  // A failed abort leaves billing unconfirmed, even when paid items can be salvaged.
  assert.equal(salvaged.billingUnconfirmed, true); assert.equal(salvaged.runId, 'run1');
  assert.equal(salvaged.runStatus, 'RUNNING'); assert.equal(salvaged.chargedMicroUsd, undefined);
  assert.deepEqual(abortCalls, ['/v2/acts/blackfalcondata~bayt-scraper/runs', '/v2/actor-runs/run1',
    '/v2/actor-runs/run1/abort', '/v2/datasets/dataset1/items']);
  console.log('✓ Bearer-only async transport, immediate success, sanitized HTTP/network/shape errors, timeout and invalid request');

  assert.deepEqual(apifyCaps({}), { total: 4_500_000, freePool: 0, anchorDay: 28, providerCaps: {} });
  assert.deepEqual(apifyCaps({ SANAD_APIFY_TOKENS: 'a, b', SANAD_APIFY_TOKEN: 'c' }), { total: 13_500_000, freePool: 0, anchorDay: 28,
    providerCaps: { [keyId('a')]: 4_500_000, [keyId('b')]: 4_500_000, [keyId('c')]: 4_500_000 } });
  assert.equal(apifyConfigured({ SANAD_APIFY_ENABLED: 'true', SANAD_APIFY_TOKENS: ' , ' }), false);
  assert.equal(apifyConfigured({ SANAD_APIFY_ENABLED: 'true', SANAD_APIFY_TOKENS: 'a' }), true);
  assert.equal(apifyCaps({ SANAD_APIFY_MONTHLY_CAP_USD: '0.03456' }).total, 34_560);
  for (const cap of ['0', '-1', 'NaN', 'Infinity', 'garbage']) assert.equal(apifyCaps({ SANAD_APIFY_MONTHLY_CAP_USD: cap }).total, 0);
  assert.equal(apifyCost('wuzzuf', 40), 45_000); assert.equal(apifyCost('bayt', 40), 40_100);
  assert.equal(apifyCost('wuzzuf', 2), 7_000); assert.equal(apifyCost('bayt', 2), 2_480);
  const caps: BudgetCaps = { total: 1_000_000, freePool: 0, anchorDay: 28 };
  // Production incident: the cap aborts Bayt, but all 250 paid items must still reach storage.
  const paid = fakeBudget();
  const saved = new Map<string, Record<string, unknown>>();
  const tx = {
    get: async (ref: { path: string }) => ({ exists: saved.has(ref.path), data: () => saved.get(ref.path) }),
    set: (ref: { path: string }, value: Record<string, unknown>) => { saved.set(ref.path, value); },
  };
  const storageDb = { doc: (path: string) => ({ path }),
    runTransaction: async <T,>(work: (transaction: typeof tx) => Promise<T>) => work(tx),
  } as unknown as Firestore;
  const paidItems = Array.from({ length: 250 }, (_, index) => ({ ...B, jobId: `paid${index}`, company: undefined }));
  const incidentCalls: string[] = [];
  const incident = await collectApify({ db: storageDb, env, nowMs: NOW, holidays: new Set(), baseUrl,
    readRuntime: runtime,
    budget: paid.budget, caps, fetchImpl: async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.pathname.includes('wuzzuf')) return runResponse('SUCCEEDED', { defaultDatasetId: 'empty', usageTotalUsd: 0.005 });
      if (parsed.pathname === '/v2/datasets/empty/items') return Response.json([]);
      incidentCalls.push(parsed.pathname);
      if (parsed.pathname.endsWith('/runs')) {
        assert.equal(JSON.parse(init!.body as string).maxResults, 250);
        assert.equal(parsed.searchParams.get('maxTotalChargeUsd'), '0.248000');
        return runResponse('RUNNING', { usageTotalUsd: 0.0005 });
      }
      if (parsed.pathname.startsWith('/v2/actor-runs/')) return runResponse('ABORTED', { usageTotalUsd: 0.248 });
      assert.equal(parsed.pathname, '/v2/datasets/dataset1/items');
      assert.equal(parsed.searchParams.get('limit'), '250');
      return Response.json(paidItems);
    } });
  assert.equal(incident.runs, WUZZUF_QUERY_ROLE_IDS.length + 1); assert.equal(incident.items, 250); assert.equal(incident.postings, 250);
  assert.equal(incident.newPostings, 250); assert.equal([...saved.keys()].filter(path => path.startsWith('sanad_postings/')).length, 250);
  // #159: 250 copies of one nameless ad are one vacancy people can see, not 250 and not none.
  assert.equal([...saved.keys()].filter(path => path.startsWith('sanad_vacancies/')).length, 1);
  assert.equal(incident.spentMicroUsd, 248_000 + WUZZUF_QUERY_ROLE_IDS.length * 5_000);
  assert.deepEqual(paid.actuals.filter(actual => actual !== 5_000), [248_000]);
  assert.equal(incident.perQuery[0].error, undefined); assert.deepEqual(incident.errors, []);
  assert.equal(incidentCalls.length, 3);

  for (const status of ['FAILED', 'ABORTED', 'TIMED-OUT']) {
    const emptyLedger = fakeBudget();
    const empty = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), baseUrl, caps,
      readRuntime: runtime,
      budget: emptyLedger.budget, fetchImpl: async url => String(url).includes('/datasets/')
        ? Response.json([]) : runResponse(String(url).includes('wuzzuf') ? 'SUCCEEDED' : status, { usageTotalUsd: 0 }) });
    assert.deepEqual(empty.errors, [`bayt:run_${status.toLowerCase()}`]);
    assert.equal(empty.perQuery[0].error, `run_${status.toLowerCase()}`);
    // A reported $0 never undercuts the start event the kept items imply.
    assert.equal(empty.spentMicroUsd, apifyCost('bayt', 0) + WUZZUF_QUERY_ROLE_IDS.length * apifyCost('wuzzuf', 0));
    assert.deepEqual([...emptyLedger.actuals].sort((a, b) => (a ?? 0) - (b ?? 0)), [apifyCost('bayt', 0), ...Array(WUZZUF_QUERY_ROLE_IDS.length).fill(apifyCost('wuzzuf', 0))]);
  }
  for (const status of ['FAILED', 'TIMED-OUT']) {
    const outage = fakeBudget();
    const starts: string[] = [];
    const result = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), baseUrl, caps, readRuntime: runtime,
      budget: { ...outage.budget, reserve: async (db, req) => {
        const reservation = outage.budget.reserve(db, req);
        // Hold later reservations until the first three Wuzzuf runs have finished.
        if (outage.amounts.length > 4) await new Promise(resolve => setTimeout(resolve, 1));
        return reservation;
      } },
      fetchImpl: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path.startsWith('/v2/datasets/')) return Response.json(path.includes('/bayt/') ? [null] : []);
        const query = JSON.parse(init!.body as string).query;
        starts.push(query ?? 'bayt');
        return query ? runResponse(status) : runResponse('SUCCEEDED', { defaultDatasetId: 'bayt' });
      } });
    const firstThree = wuzzufQueryOrder(NOW).slice(0, 3);
    assert.deepEqual(starts, ['bayt', ...firstThree.map(id => SANAD_ROLES[id].queryEn)]);
    assert.deepEqual(result.perQuery.map(q => q.site === 'bayt' ? q.site : q.roleId), ['bayt', ...firstThree]);
    assert.equal(result.perQuery[0].items, 1);
    assert.equal(result.errors.filter(e => e === 'wuzzuf:site_down').length, 1);
    assert.equal(result.errors.filter(e => e.endsWith(`:run_${status.toLowerCase()}`)).length, 3);
    assert.equal(outage.state().reserved, 0);
  }
  for (const status of ['FAILED', 'ABORTED']) {
    let starts = 0;
    const result = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), baseUrl, caps,
      readRuntime: runtime, budget: fakeBudget().budget, fetchImpl: async url => {
        const path = new URL(String(url)).pathname;
        if (path.startsWith('/v2/datasets/')) return Response.json(path.includes('/first/') ? [null] : []);
        if (path.includes('bayt')) return runResponse();
        if (++starts === 1 && status === 'FAILED') return runResponse('SUCCEEDED', { defaultDatasetId: 'first' });
        return runResponse(status);
      } });
    assert.equal(starts, WUZZUF_QUERY_ROLE_IDS.length);
    assert.equal(result.items, status === 'FAILED' ? 1 : 0);
    assert(!result.errors.includes('wuzzuf:site_down'));
    assert.equal(result.errors.filter(e => e.endsWith(`:run_${status.toLowerCase()}`)).length, starts - result.items);
  }
  for (const bayt of [false, true]) {
    const wuzzuf = ['eng_civil', 'acc_audit'] as const;
    const starts: string[] = [];
    const result = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), baseUrl, caps, plan: { wuzzuf, bayt },
      readRuntime: runtime, budget: fakeBudget().budget, fetchImpl: asyncActor(async (_url, init) => {
        starts.push(JSON.parse(init!.body as string).query ?? 'bayt');
        return Response.json([]);
      }) });
    assert.deepEqual(starts, [...(bayt ? ['bayt'] : []), ...wuzzuf.map(id => SANAD_ROLES[id].queryEn)]);
    assert.deepEqual(result.errors, []);
  }
  console.log('✓ Wuzzuf outage breaker, earlier items, deadline aborts and restricted query plans');

  const ledger = fakeBudget();
  let active = 0, maxActive = 0;
  const inputs: Array<{ site: string; input: Record<string, unknown>; url: string }> = [];
  const s = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), baseUrl, readRuntime: runtime,
    budget: ledger.budget, caps, clock: () => NOW, deadlineMs: NOW + 240_000,
    fetchImpl: asyncActor(async (url, init) => {
      active++; maxActive = Math.max(maxActive, active);
      const input = JSON.parse(init!.body as string);
      const site = String(url).includes('wuzzuf') ? 'wuzzuf' : 'bayt'; inputs.push({ site, input, url: String(url) });
      await new Promise(resolve => setTimeout(resolve, 1)); active--;
      // Charged but unmappable items exercise real item settlement without needing Firestore writes.
      return Response.json([null, { location: 'Saudi Arabia' }]);
    }),
  });
  assert.equal(s.runs, WUZZUF_QUERY_ROLE_IDS.length + 1); assert.equal(s.items, (WUZZUF_QUERY_ROLE_IDS.length + 1) * 2); assert.equal(s.postings, 0);
  assert.equal(s.spentMicroUsd, WUZZUF_QUERY_ROLE_IDS.length * 7_000 + 2_480);
  assert.equal(s.spentMicroUsd, ledger.state().spent); assert.equal(ledger.state().reserved, 0);
  assert.equal(maxActive, 3); assert.equal(s.perQuery.length, RUNS); assert.deepEqual(s.errors, []);
  assert.deepEqual(ledger.amounts, [248_000, ...Array(WUZZUF_QUERY_ROLE_IDS.length).fill(35_000)]); // Bayt first
  // Apify's own per-run ceiling equals the reserved worst case.
  for (const c of inputs) assert.equal(new URL(c.url).searchParams.get('maxTotalChargeUsd'), ((c.site === 'bayt' ? 248_000 : 35_000) / 1_000_000).toFixed(6));
  assert.equal(inputs[0].site, 'bayt');
  assert.equal(apifyCost('wuzzuf', 30), 35_000); assert.equal(apifyCost('bayt', 250), 248_000);
  assert.deepEqual(WUZZUF_QUERY_ROLE_IDS, ['acc_general', 'acc_audit', 'acc_financial_analyst', 'eng_civil',
    'eng_mechanical', 'eng_electrical', 'eng_architect', 'eng_qs', 'eng_qaqc', 'eng_hse', 'eng_agri', 'eng_telecom', 'eng_interior', 'eng_automation', 'eng_industrial',
    // Dec 17: one query per busiest role of the newer tracks, after the original fifteen.
    'sales_rep', 'cs_agent', 'cs_telesales', 'sales_real_estate', 'sales_medical_rep', 'tech_software', 'tech_data', 'mkt_digital',
    'hr_specialist', 'adm_office', 'scm_procurement', 'scm_warehouse']);
  const wuzzufCalls = inputs.filter(i => i.site === 'wuzzuf');
  assert.deepEqual(wuzzufCalls.map(c => c.input.query), wuzzufQueryOrder(NOW).map(id => SANAD_ROLES[id].queryEn));
  // The original fifteen always run first, in order; the newer tracks' queries rotate by UTC day and together
  // are always the whole list.
  const newerCount = WUZZUF_QUERY_ROLE_IDS.length - 15;
  for (const day of [0, 1, 2, newerCount - 1, newerCount]) {
    const order = wuzzufQueryOrder(NOW + day * 86_400_000);
    assert.deepEqual(order.slice(0, 15), WUZZUF_QUERY_ROLE_IDS.slice(0, 15));
    assert.deepEqual([...order].sort(), [...WUZZUF_QUERY_ROLE_IDS].sort());
  }
  assert.notEqual(wuzzufQueryOrder(NOW)[15], wuzzufQueryOrder(NOW + 86_400_000)[15], 'the first newer query changes daily');
  assert.deepEqual(wuzzufQueryOrder(NOW), wuzzufQueryOrder(NOW + newerCount * 86_400_000), 'the rotation cycles');
  for (const [index, roleId] of wuzzufQueryOrder(NOW).entries()) {
    assert.deepEqual(wuzzufCalls[index].input, { query: SANAD_ROLES[roleId].queryEn, country: 'EG',
      maxResults: 30, includeDetails: false });
    assert.deepEqual(s.perQuery.find(q => q.site === 'wuzzuf' && q.roleId === roleId), {
      site: 'wuzzuf', roleId, query: SANAD_ROLES[roleId].queryEn, items: 2, newPostings: 0,
    });
  }
  const baytCalls = inputs.filter(i => i.site === 'bayt');
  assert.equal(baytCalls.length, 1);
  // Every engineering and accounting role first, then one broad search per newer track (Dec 17).
  const baytRoles = [...SANAD_ROLE_IDS.filter(id => ['engineering', 'accounting'].includes(SANAD_ROLES[id].track)),
    'sales_rep', 'cs_agent', 'tech_software', 'tech_data', 'mkt_digital', 'hr_specialist', 'adm_office', 'scm_procurement'] as const;
  const expectedUrls = baytRoles.map(id => ({
    url: `https://www.bayt.com/en/egypt/jobs/${SANAD_ROLES[id].queryEn.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-jobs/`,
  }));
  assert.deepEqual(baytStartUrls(), expectedUrls);
  assert.equal(expectedUrls.length, 38);
  assert.deepEqual(baytCalls[0].input, { startUrls: expectedUrls, country: 'EG', maxResults: 250,
    includeDetails: true, datePosted: 'past-week', sortBy: 'date' });
  assert.deepEqual(s.perQuery.find(q => q.site === 'bayt'), { site: 'bayt', startUrls: expectedUrls, items: 2, newPostings: 0 });
  console.log('✓ fifteen canonical Wuzzuf query runs + one Bayt run with 30 URLs, three actors, exact reserves/settlement');

  // UTC midnight rotates the queries within one Cairo day.
  const atMs = Date.parse('2026-11-28T23:00:00Z');
  const order = wuzzufQueryOrder(atMs);
  const last = { ok: false, ms: 100, atMs, dataClass: 'public', summary: { ...s,
    errors: ['wuzzuf:acc_audit:run_failed', 'wuzzuf:site_down', 'deadline'],
    perQuery: [s.perQuery[0], { ...s.perQuery[2], error: 'run_failed' }, s.perQuery[1], { site: 'wuzzuf', roleId: 'unknown' }] } };
  assert.deepEqual(apifyRetryPlan(last, NOW), { wuzzuf: order.slice(1), bayt: false });
  assert.equal(apifyRetryPlan(last, atMs - 2 * 3_600_000), null);
  assert.equal(apifyRetryPlan({ ...last, ok: true, summary: s }, NOW), null);
  assert.deepEqual(apifyRetryPlan({ ...last, summary: { ...s, perQuery: s.perQuery.slice(1) } }, NOW), { wuzzuf: [], bayt: true });
  for (const error of ['runtime_disabled', 'token_rejected', 'wuzzuf:acc_general:token_rejected', 'invalid_max_results',
    'budget_denied', 'bayt:budget_provider_cap', 'wuzzuf:acc_general:budget_total_cap']) {
    assert.equal(apifyRetryPlan({ ...last, summary: { ...last.summary, errors: ['deadline', error] } }, NOW), null, error);
  }
  for (const invalid of [undefined, {}, { ...last, atMs: Infinity }, { ...last, summary: null },
    { ...last, summary: { ...last.summary, capReached: true } }, { ...last, summary: { ...last.summary, perQuery: [null] } }]) {
    assert.equal(apifyRetryPlan(invalid, NOW), null);
  }
  console.log('✓ Cairo-day retry eligibility, original query order, completed sites and blocked reports');

  for (const value of ['0', '1001', '1.5', 'NaN', 'Infinity', 'garbage']) {
    const invalid = await collectApify({ db, env: { ...env, SANAD_APIFY_MAX_RESULTS_PER_SITE: value }, nowMs: NOW,
      readRuntime: runtime, fetchImpl: async () => assert.fail('invalid limit must not fetch') });
    assert.deepEqual(invalid.errors, ['invalid_max_results']); assert.equal(invalid.runs, 0);
  }
  for (const value of ['0', '201', '1.5', 'NaN', 'Infinity', 'garbage']) {
    const invalid = await collectApify({ db, env: { ...env, SANAD_APIFY_WUZZUF_MAX_PER_QUERY: value }, nowMs: NOW,
      readRuntime: runtime, fetchImpl: async () => assert.fail('invalid Wuzzuf limit must not fetch') });
    assert.deepEqual(invalid.errors, ['invalid_max_results']); assert.equal(invalid.runs, 0);
  }
  for (const [baytMax, wuzzufMax] of [[1, 1], [1000, 200]]) {
    const configured = fakeBudget();
    const result = await collectApify({ db, env: { ...env, SANAD_APIFY_MAX_RESULTS_PER_SITE: String(baytMax),
      SANAD_APIFY_WUZZUF_MAX_PER_QUERY: String(wuzzufMax) }, nowMs: NOW,
      holidays: new Set(), readRuntime: runtime, budget: configured.budget, caps: { ...caps, total: 3_000_000 },
      baseUrl, fetchImpl: asyncActor(async (url, init) => {
        assert.equal(JSON.parse(init!.body as string).maxResults, String(url).includes('wuzzuf') ? wuzzufMax : baytMax);
        return Response.json([]);
      }) });
    assert.equal(result.runs, RUNS); assert.deepEqual(result.errors, []);
    assert.deepEqual(configured.amounts, [apifyCost('bayt', baytMax), ...Array(WUZZUF_QUERY_ROLE_IDS.length).fill(apifyCost('wuzzuf', wuzzufMax))]);
  }

  const denied = fakeBudget(); let fetched = 0;
  const refused = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), readRuntime: runtime,
    caps: { ...caps, total: 1 }, budget: denied.budget, fetchImpl: async () => { fetched++; return Response.json([]); } });
  assert.equal(refused.capReached, true); assert.equal(refused.runs, 0); assert.equal(fetched, 0);
  const bounded = fakeBudget();
  const limited = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), readRuntime: runtime,
    maxResults: 40, wuzzufMaxResults: 40, caps: { ...caps, total: 45_000 }, budget: bounded.budget,
    fetchImpl: asyncActor(async () => { fetched++; return Response.json([]); }) });
  assert(limited.capReached); assert.equal(limited.runs, 1); assert.equal(fetched, 1);
  assert.equal(bounded.state().spent, 500); assert.equal(bounded.state().reserved, 0); // Bayt (40_100) fits, the first Wuzzuf (45_000) does not
  // An actor that ignores maxResults is cut to the limit and never billed above the worst case.
  const over = fakeBudget();
  const overrun = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), readRuntime: runtime, maxResults: 1, wuzzufMaxResults: 1,
    caps: { ...caps, total: 3_000_000 }, budget: over.budget, baseUrl,
    fetchImpl: asyncActor(async () => Response.json([null, null, null, null])) });
  assert.equal(overrun.items, WUZZUF_QUERY_ROLE_IDS.length + 1); assert.equal(over.state().spent, apifyCost('bayt', 1) + WUZZUF_QUERY_ROLE_IDS.length * apifyCost('wuzzuf', 1));
  const midway = fakeBudget(); const midwayQueries: string[] = [];
  const midCap = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), readRuntime: runtime, baseUrl,
    maxResults: 1, wuzzufMaxResults: 2, caps: { ...caps, total: apifyCost('bayt', 1) + 4 * apifyCost('wuzzuf', 2) }, budget: midway.budget,
    fetchImpl: asyncActor(async (url, init) => {
      const bayt = !String(url).includes('wuzzuf'); if (!bayt) midwayQueries.push(JSON.parse(init!.body as string).query);
      await new Promise(resolve => setTimeout(resolve, 1)); return Response.json(bayt ? [null] : [null, null]);
    }) });
  assert.equal(midCap.capReached, true); assert.equal(midCap.runs, 5);
  assert.deepEqual(midwayQueries, WUZZUF_QUERY_ROLE_IDS.slice(0, 4).map(id => SANAD_ROLES[id].queryEn)); // Bayt ran first
  assert.equal(midCap.perQuery.length, 6); assert.equal(midCap.perQuery[5].error, 'budget_total_cap');
  assert.equal(midway.state().spent, apifyCost('bayt', 1) + 4 * apifyCost('wuzzuf', 2)); assert.equal(midway.state().reserved, 0);
  const ambiguous = fakeBudget();
  const failed = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), readRuntime: runtime,
    maxResults: 40, wuzzufMaxResults: 40, caps: { ...caps, total: 45_000 }, budget: ambiguous.budget, fetchImpl: async () => { throw new Error('fake failure'); } });
  assert.equal(failed.spentMicroUsd, 40_100); assert.equal(ambiguous.state().spent, 40_100); // Bayt's worst case kept
  assert.deepEqual(ambiguous.actuals, [null]);
  let gateReads = 0;
  for (const off of [{}, { ...env, SANAD_APIFY_ENABLED: 'false' }, { ...env, SANAD_APIFY_TOKEN: ' ' }]) {
    assert(!apifyConfigured(off));
    const disabled = await collectApify({ db, env: off, nowMs: NOW,
      readRuntime: async () => { gateReads++; return runtime(); }, fetchImpl: async () => assert.fail('disabled fetch') });
    assert.equal(disabled.runs, 0);
  }
  assert.equal(gateReads, 0, 'missing credentials/flag performs no runtime/storage reads');
  for (const runtimeEnv of [{ ...env, SANAD_ENABLED: undefined }, { ...env, SANAD_KILL: 'true' }]) {
    const disabled = await collectApify({ db, env: runtimeEnv, nowMs: NOW,
      fetchImpl: async () => assert.fail('disabled Sanad runtime fetch') });
    assert.equal(disabled.runs, 0, 'the production runtime resolver also gates missing Sanad enable and env kill');
  }
  const killed = await collectApify({ db, env, nowMs: NOW,
    readRuntime: async () => ({ enabled: false, killed: true, dryRun: true }) });
  assert.equal(killed.runs, 0);
  const cancelledLedger = fakeBudget(); let runtimeReads = 0;
  const cancelled = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), caps, budget: cancelledLedger.budget,
    readRuntime: async () => {
      const enabled = ++runtimeReads <= 4; // Initial gate + three workers; kill before their transports start.
      return { enabled, killed: !enabled, dryRun: true };
    }, fetchImpl: async () => assert.fail('fresh kill must cancel reserved requests') });
  assert.equal(cancelled.runs, 0); assert.deepEqual(cancelled.errors, ['runtime_disabled']);
  assert.equal(cancelledLedger.state().spent, 0); assert.equal(cancelledLedger.state().reserved, 0);
  assert.deepEqual(cancelledLedger.actuals, [0, 0, 0]);
  const deadline = await collectApify({ db, env, nowMs: NOW, holidays: new Set(), readRuntime: runtime,
    clock: () => NOW, deadlineMs: NOW + 1000 });
  assert.equal(deadline.runs, 0); assert.deepEqual(deadline.errors, ['deadline']);
  console.log('✓ cap refusal stops requests, ambiguous bills stay reserved as spend, disabled/kill/deadline gates');

  // Token rotation: a refused or capped account hands the same task to the next token.
  const rotEnv = { SANAD_ENABLED: 'true', SANAD_APIFY_ENABLED: 'true', SANAD_APIFY_TOKENS: 'synthetic-tok-first,synthetic-tok-second' };
  const [first, second] = ['synthetic-tok-first', 'synthetic-tok-second'].map(keyId);
  const startCost = apifyCost('bayt', 0) + WUZZUF_QUERY_ROLE_IDS.length * apifyCost('wuzzuf', 0);
  for (const test of [
    { name: 'first token refused at start', reject: ['synthetic-tok-first'], capFirst: false, runs: RUNS, firstHits: [1, 3] },
    { name: 'first token at its provider cap', reject: [], capFirst: true, runs: RUNS, firstHits: [0, 0] },
    { name: 'every token refused', reject: ['synthetic-tok-first', 'synthetic-tok-second'], capFirst: false, runs: 0, firstHits: [1, 3] },
  ]) {
    let state = { ...EMPTY_LEDGER };
    const reservations = new Map<string, { amount: number; provider?: string }>();
    const actuals: (number | null)[] = [];
    const budget: NonNullable<ApifyCollectDeps['budget']> = {
      reserve: async (_db, req) => {
        assert.match(req.provider!, /^k_[a-f0-9]{10}$/);
        const decision = evaluateReserve(state, req.amount, req.pool, req.caps!, req.provider);
        if (decision.next) { state = decision.next; reservations.set(req.attemptId, { amount: req.amount, provider: req.provider }); }
        return { ...decision, period: '2026-11-28' };
      },
      settle: async (_db, req) => {
        const r = reservations.get(req.attemptId); assert(r, test.name); reservations.delete(req.attemptId);
        state = evaluateSettle(state, r.amount, 'paid', req.actual, r.provider); actuals.push(req.actual);
        return true;
      },
    };
    const caps = apifyCaps(rotEnv);
    if (test.capFirst) caps.providerCaps![first] = 0;
    const starts: string[] = [];
    let nextRun = 0;
    const summary = await collectApify({ db, env: rotEnv, nowMs: NOW, holidays: new Set(), baseUrl, readRuntime: runtime, budget, caps,
      fetchImpl: async (url, init) => {
        const token = new Headers(init?.headers).get('Authorization')!.replace(/^Bearer /, '');
        const parsed = new URL(String(url));
        if (parsed.pathname.endsWith('/runs')) {
          starts.push(token);
          if (test.reject.includes(token)) return new Response('not enough usage', { status: 402 });
          const id = `run${++nextRun}`;
          return runResponse('SUCCEEDED', { id, defaultDatasetId: id, usageTotalUsd: 0 });
        }
        assert.equal(token, 'synthetic-tok-second', test.name);
        return Response.json([]);
      } });
    const firstHits = starts.filter(t => t === 'synthetic-tok-first').length;
    assert(firstHits >= test.firstHits[0] && firstHits <= test.firstHits[1], `${test.name}: ${firstHits} first-token starts`);
    assert.equal(summary.runs, test.runs, test.name);
    assert.equal(reservations.size, 0, `${test.name}: every reservation settled`);
    assert.equal(state.reserved, 0, test.name);
    const json = JSON.stringify(summary);
    assert(!json.includes('synthetic-tok'), `${test.name}: tokens stay out of the summary`);
    assert.deepEqual(summary.tokens.map(t => t.id), [first, second]);
    if (test.runs) {
      assert.deepEqual(summary.errors, [], test.name);
      assert.equal(starts.filter(t => t === 'synthetic-tok-second').length, RUNS, test.name);
      assert.equal(summary.tokens[0].state, test.capFirst ? 'capped' : 'rejected');
      assert.deepEqual([summary.tokens[1].state, summary.tokens[1].runs], ['ok', RUNS]);
      assert.equal(state.providers?.[second]?.spent, startCost, test.name);
      assert.equal(state.providers?.[first]?.spent ?? 0, 0, `${test.name}: a refused start is never billed`);
      assert.equal(state.spent, startCost, test.name);
    } else {
      assert.equal(summary.capReached, true);
      assert(summary.errors.some(e => e.endsWith('token_rejected')), json);
      assert.deepEqual(summary.tokens.map(t => t.state), ['rejected', 'rejected']);
      assert.equal(state.spent, 0); assert(actuals.every(a => a === 0));
    }
  }
  console.log('✓ Apify tokens rotate on refused/capped accounts, retry the same task, bill only the token that ran, and stay opaque');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
