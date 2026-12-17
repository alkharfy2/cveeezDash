import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { baytStartUrls, collectApify, WUZZUF_QUERY_ROLE_IDS } from '../sanad/jobs/collect-apify';
import { apifyCost } from '../sanad/sources/apify';
import { SANAD_ROLE_IDS, SANAD_ROLES } from '../sanad/jobs/roles';
import { buildSupplyReport } from '../sanad/jobs/report';
import { periodKey } from '../sanad/budget/ledger';
import { apifyCaps } from '../sanad/jobs/collect-apify';
import { keyId } from '../sanad/sources/keyring';
import { saveApifyRunReport } from '../sanad/jobs/run-apify';
import { APIFY_NOW as NOW, WUZZUF_ITEM, BAYT_ITEM } from './fixtures/sanad/apify';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('- skipped: FIRESTORE_EMULATOR_HOST not set (lead runs emulator suite)'); return;
  }
  const app = initializeApp({ projectId: `demo-sanad-apify-${Date.now()}` }, `sanad-emu-apify-${Date.now()}`);
  const db = getFirestore(app);
  let requests = 0, refused = 0;
  const datasets = new Map<string, unknown[]>();
  const wuzzufQueries: string[] = []; let baytRequests = 0;
  const server = createServer(async (req, res) => {
    try {
      // An account with no credit left: Apify refuses the run start before creating anything.
      if (req.headers.authorization === 'Bearer synthetic-empty-token') { refused++; res.writeHead(402).end('not enough usage'); return; }
      requests++;
      assert.equal(req.headers.authorization, 'Bearer synthetic-apify-token');
      assert(!req.url!.includes('synthetic-apify-token'));
      const url = new URL(req.url!, 'http://127.0.0.1');
      if (url.pathname.startsWith('/v2/datasets/')) {
        assert.equal(req.method, 'GET');
        assert.equal(url.searchParams.get('clean'), 'true'); assert.equal(url.searchParams.get('format'), 'json');
        assert.equal(url.searchParams.get('limit'), '1');
        const items = datasets.get(url.pathname.split('/')[3]); assert(items);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(items)); return;
      }
      if (url.pathname.startsWith('/v2/actor-runs/')) {
        assert.equal(req.method, 'GET');
        const id = url.pathname.split('/')[3]; assert(datasets.has(id));
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          data: { id, status: 'SUCCEEDED', defaultDatasetId: id },
        })); return;
      }
      assert.equal(req.method, 'POST');
      assert(/^\/v2\/acts\/blackfalcondata~(?:wuzzuf|bayt)-scraper\/runs$/.test(url.pathname));
      const chunks = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const input = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(input.country, 'EG'); assert.equal(input.incrementalMode, undefined); assert.equal(input.maxResults, 1);
      const wuzzuf = req.url!.includes('wuzzuf');
      if (wuzzuf) {
        assert.equal(input.startUrls, undefined);
        assert(WUZZUF_QUERY_ROLE_IDS.some(id => SANAD_ROLES[id].queryEn === input.query));
        assert.deepEqual(input, { query: input.query, country: 'EG', maxResults: 1, includeDetails: false });
        wuzzufQueries.push(input.query);
      } else {
        baytRequests++;
        // Every engineering and accounting role plus eight broad searches for the Dec 17 tracks.
        assert.equal(input.startUrls.length, SANAD_ROLE_IDS.filter(id => ['engineering', 'accounting'].includes(SANAD_ROLES[id].track)).length + 8);
        assert.deepEqual(input.startUrls, baytStartUrls());
        assert.equal(input.query, undefined); assert.equal(input.includeDetails, true);
        assert.equal(input.datePosted, 'past-week'); assert.equal(input.sortBy, 'date');
      }
      const fixture = wuzzuf ? WUZZUF_ITEM : BAYT_ITEM;
      const id = `dataset${datasets.size + 1}`;
      datasets.set(id, [{
        ...fixture, jobId: wuzzuf ? `w-${input.query}` : 'b-planning',
        title: wuzzuf ? (input.query === 'accountant' ? 'Tax Accountant' : input.query) : 'Planning Engineer',
        company: `Synthetic ${wuzzuf ? 'Wuzzuf' : 'Bayt'}`,
        // Even a future actor that embeds an address cannot enable email sending.
        description: 'Public job. Send CV to hr@synthetic-apify.test',
      }]);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        data: { id, status: 'SUCCEEDED', defaultDatasetId: id },
      }));
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { SANAD_ENABLED: 'true', SANAD_APIFY_ENABLED: 'true', SANAD_APIFY_TOKEN: 'synthetic-apify-token' };
  // One Bayt run plus one Wuzzuf run per query role; every fake run returns one item over two HTTP requests.
  const W = WUZZUF_QUERY_ROLE_IDS.length, RUNS = W + 1, REQS = 2 * RUNS;
  const total = W * apifyCost('wuzzuf', 1) + apifyCost('bayt', 1);
  const deps = { db, env, nowMs: NOW, holidays: new Set<string>(), maxResults: 1, wuzzufMaxResults: 1, baseUrl,
    caps: { total, freePool: 0, anchorDay: 28 } };
  try {
    const first = await collectApify(deps);
    assert.deepEqual(first.errors, []); assert.equal(first.runs, RUNS); assert.equal(first.items, RUNS);
    assert.equal(first.postings, RUNS); assert.equal(first.newPostings, RUNS); assert.equal(requests, REQS);
    assert.equal(first.perQuery.length, RUNS);
    assert.deepEqual([...wuzzufQueries].sort(), WUZZUF_QUERY_ROLE_IDS.map(id => SANAD_ROLES[id].queryEn).sort());
    assert.equal(baytRequests, 1);
    for (const stats of first.perQuery) {
      if (stats.site === 'bayt') assert.equal(stats.startUrls.length, baytStartUrls().length);
      else assert.equal(stats.query, SANAD_ROLES[stats.roleId].queryEn);
      assert.equal(stats.items, 1); assert.equal(stats.newPostings, 1);
    }
    assert.equal(first.spentMicroUsd, total);
    const postings = await db.collection('sanad_postings').get();
    assert.equal(postings.size, RUNS);
    assert.deepEqual(postings.docs.map(doc => doc.data().roleId).sort(), [
      ...WUZZUF_QUERY_ROLE_IDS.map(id => id === 'acc_general' ? 'acc_tax' : id), 'eng_planning',
    ].sort());
    for (const doc of postings.docs) {
      const p = doc.data();
      assert(['wuzzuf', 'bayt'].includes(p.source)); assert.equal(p.disposition, 'kit');
      assert.equal(p.channel, 'site'); assert.equal(p.applyEmail, null); assert(p.applyUrl);
    }
    const supply = await buildSupplyReport(db, NOW);
    for (const role of ['acc_tax', 'eng_planning']) assert.equal(supply.byRole[role].freshKit, 1);
    assert.equal(supply.byTrack.accounting.freshKit, 3); assert.equal(supply.byTrack.engineering.freshKit, 13);
    const ledger = (await db.doc(`sanad_budget/apify_${periodKey(NOW, 28)}`).get()).data()!;
    assert.equal(ledger.spent, total); assert.equal(ledger.reserved, 0); assert.equal(ledger.freeUsed, 0);
    await saveApifyRunReport(db, { ok: true, ms: 1, summary: first }, NOW);
    const last = (await db.doc('sanad_config/apify_last_run').get()).data()!;
    assert.equal(last.dataClass, 'public'); assert.equal(last.atMs, NOW); assert.equal(last.summary.newPostings, RUNS);
    assert(!JSON.stringify(last).includes('synthetic-apify-token')); assert(!JSON.stringify(last).includes('hr@'));
    const second = await collectApify(deps);
    assert.equal(second.capReached, true); assert.equal(second.runs, 0); assert.equal(second.spentMicroUsd, 0);
    assert.equal(requests, REQS, 'exhausted cap makes no second-run HTTP request');
    const midCapTotal = total + 5 * apifyCost('wuzzuf', 1);
    const midway = await collectApify({ ...deps, caps: { ...deps.caps, total: midCapTotal } });
    // Three workers reserve concurrently, so Bayt-first is a queue order, not a reservation order:
    // either Bayt + 4 Wuzzuf or 5 Wuzzuf fit the cap. Both must stay within it with an exact ledger.
    const midW = wuzzufQueries.length - W, midB = baytRequests - 1;
    assert.equal(midway.capReached, true); assert.equal(midway.runs, midW + midB);
    assert(midB <= 1 && (midB === 1 ? midW === 4 : midW === 5), `unexpected mid-cap mix: bayt ${midB}, wuzzuf ${midW}`);
    assert.equal(requests, REQS + 2 * midway.runs);
    const midSpend = midB * apifyCost('bayt', 1) + midW * apifyCost('wuzzuf', 1);
    assert.equal(midway.spentMicroUsd, midSpend); assert(midSpend <= midCapTotal - total);
    const afterMid = requests;
    const midLedger = (await db.doc(`sanad_budget/apify_${periodKey(NOW, 28)}`).get()).data()!;
    assert.equal(midLedger.spent, total + midSpend); assert.equal(midLedger.reserved, 0);
    await db.doc('sanad_config/runtime').set({ killed: true });
    const killed = await collectApify({ ...deps, caps: { ...deps.caps, total: total * 2 } });
    assert.equal(killed.runs, 0); assert.equal(requests, afterMid);
    console.log('✓ loopback Apify → KIT-only Firestore postings, exact paid ledger, public summary, exhausted cap and fresh kill');

    // Rotation on the real ledger: the empty account is refused, the next token runs every task.
    await db.doc('sanad_config/runtime').delete();
    const rotNow = NOW + 40 * 86_400_000;
    const rotEnv = { SANAD_ENABLED: 'true', SANAD_APIFY_ENABLED: 'true', SANAD_APIFY_TOKENS: 'synthetic-empty-token, synthetic-apify-token' };
    const beforeRot = requests;
    const rotated = await collectApify({ ...deps, env: rotEnv, nowMs: rotNow, caps: apifyCaps(rotEnv) });
    assert.deepEqual(rotated.errors, []); assert.equal(rotated.runs, RUNS);
    assert(refused >= 1 && refused <= 3, `refused starts: ${refused}`);
    assert.equal(requests - beforeRot, REQS);
    assert.deepEqual(rotated.tokens.map(token => token.state), ['rejected', 'ok']);
    const rotLedgerRef = db.doc(`sanad_budget/apify_${periodKey(rotNow, 28)}`);
    const rotLedger = (await rotLedgerRef.get()).data()!;
    assert.equal(rotLedger.spent, total); assert.equal(rotLedger.reserved, 0);
    assert.equal(rotLedger.providers[keyId('synthetic-apify-token')].spent, total);
    assert.equal(rotLedger.providers[keyId('synthetic-empty-token')].spent, 0);
    const reservations = await rotLedgerRef.collection('reservations').get();
    const persisted = JSON.stringify([rotLedger, reservations.docs.map(doc => [doc.id, doc.data()]), rotated]);
    assert(!persisted.includes('synthetic-empty-token') && !persisted.includes('synthetic-apify-token'));
    console.log('✓ Apify rotation on the real ledger: refused account settles 0, next token runs all tasks, ids only');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
