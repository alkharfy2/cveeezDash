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
import { saveApifyRunReport } from '../sanad/jobs/run-apify';
import { APIFY_NOW as NOW, WUZZUF_ITEM, BAYT_ITEM } from './fixtures/sanad/apify';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('- skipped: FIRESTORE_EMULATOR_HOST not set (lead runs emulator suite)'); return;
  }
  const app = initializeApp({ projectId: `demo-sanad-apify-${Date.now()}` }, `sanad-emu-apify-${Date.now()}`);
  const db = getFirestore(app);
  let requests = 0;
  const wuzzufQueries: string[] = []; let baytRequests = 0;
  const server = createServer(async (req, res) => {
    try {
      requests++;
      assert.equal(req.method, 'POST'); assert.equal(req.headers.authorization, 'Bearer synthetic-apify-token');
      assert(!req.url!.includes('synthetic-apify-token'));
      const chunks = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const input = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(input.country, 'EG'); assert.equal(input.incrementalMode, true); assert.equal(input.maxResults, 1);
      const wuzzuf = req.url!.includes('wuzzuf');
      if (wuzzuf) {
        assert.equal(input.startUrls, undefined);
        assert(WUZZUF_QUERY_ROLE_IDS.some(id => SANAD_ROLES[id].queryEn === input.query));
        assert.deepEqual(input, { query: input.query, country: 'EG', maxResults: 1, includeDetails: false, incrementalMode: true });
        wuzzufQueries.push(input.query);
      } else {
        baytRequests++;
        assert.equal(input.startUrls.length, SANAD_ROLE_IDS.length);
        assert.deepEqual(input.startUrls, baytStartUrls());
        assert.equal(input.query, undefined); assert.equal(input.includeDetails, true);
        assert.equal(input.datePosted, 'past-week'); assert.equal(input.sortBy, 'date');
      }
      const fixture = wuzzuf ? WUZZUF_ITEM : BAYT_ITEM;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([{
        ...fixture, jobId: wuzzuf ? `w-${input.query}` : 'b-planning',
        title: wuzzuf ? (input.query === 'accountant' ? 'Tax Accountant' : input.query) : 'Planning Engineer',
        company: `Synthetic ${wuzzuf ? 'Wuzzuf' : 'Bayt'}`,
        // Even a future actor that embeds an address cannot enable email sending.
        description: 'Public job. Send CV to hr@synthetic-apify.test',
      }]));
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { SANAD_ENABLED: 'true', SANAD_APIFY_ENABLED: 'true', SANAD_APIFY_TOKEN: 'synthetic-apify-token' };
  const total = 10 * apifyCost('wuzzuf', 1) + apifyCost('bayt', 1);
  const deps = { db, env, nowMs: NOW, holidays: new Set<string>(), maxResults: 1, wuzzufMaxResults: 1, baseUrl,
    caps: { total, freePool: 0, anchorDay: 28 } };
  try {
    const first = await collectApify(deps);
    assert.deepEqual(first.errors, []); assert.equal(first.runs, 11); assert.equal(first.items, 11);
    assert.equal(first.postings, 11); assert.equal(first.newPostings, 11); assert.equal(requests, 11);
    assert.equal(first.perQuery.length, 11);
    assert.deepEqual([...wuzzufQueries].sort(), WUZZUF_QUERY_ROLE_IDS.map(id => SANAD_ROLES[id].queryEn).sort());
    assert.equal(baytRequests, 1);
    for (const stats of first.perQuery) {
      if (stats.site === 'bayt') assert.equal(stats.startUrls.length, 25);
      else assert.equal(stats.query, SANAD_ROLES[stats.roleId].queryEn);
      assert.equal(stats.items, 1); assert.equal(stats.newPostings, 1);
    }
    assert.equal(first.spentMicroUsd, total);
    const postings = await db.collection('sanad_postings').get();
    assert.equal(postings.size, 11);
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
    assert.equal(supply.byTrack.accounting.freshKit, 3); assert.equal(supply.byTrack.engineering.freshKit, 8);
    const ledger = (await db.doc(`sanad_budget/apify_${periodKey(NOW, 28)}`).get()).data()!;
    assert.equal(ledger.spent, total); assert.equal(ledger.reserved, 0); assert.equal(ledger.freeUsed, 0);
    await saveApifyRunReport(db, { ok: true, ms: 1, summary: first }, NOW);
    const last = (await db.doc('sanad_config/apify_last_run').get()).data()!;
    assert.equal(last.dataClass, 'public'); assert.equal(last.atMs, NOW); assert.equal(last.summary.newPostings, 11);
    assert(!JSON.stringify(last).includes('synthetic-apify-token')); assert(!JSON.stringify(last).includes('hr@'));
    const second = await collectApify(deps);
    assert.equal(second.capReached, true); assert.equal(second.runs, 0); assert.equal(second.spentMicroUsd, 0);
    assert.equal(requests, 11, 'exhausted cap makes no second-run HTTP request');
    const midCapTotal = total + 5 * apifyCost('wuzzuf', 1);
    const midway = await collectApify({ ...deps, caps: { ...deps.caps, total: midCapTotal } });
    assert.equal(midway.capReached, true); assert.equal(midway.runs, 5); assert.equal(requests, 16);
    assert.equal(wuzzufQueries.length, 15); assert.equal(baytRequests, 1, 'mid-loop refusal stops the remaining Bayt run too');
    assert.equal(midway.spentMicroUsd, 5 * apifyCost('wuzzuf', 1));
    const midLedger = (await db.doc(`sanad_budget/apify_${periodKey(NOW, 28)}`).get()).data()!;
    assert.equal(midLedger.spent, midCapTotal); assert.equal(midLedger.reserved, 0);
    await db.doc('sanad_config/runtime').set({ killed: true });
    const killed = await collectApify({ ...deps, caps: { ...deps.caps, total: total * 2 } });
    assert.equal(killed.runs, 0); assert.equal(requests, 16);
    console.log('✓ loopback Apify → KIT-only Firestore postings, exact paid ledger, public summary, exhausted cap and fresh kill');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
