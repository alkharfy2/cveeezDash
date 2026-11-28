import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collectApify } from '../sanad/jobs/collect-apify';
import { apifyCost } from '../sanad/sources/apify';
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
  const server = createServer(async (req, res) => {
    try {
      requests++;
      assert.equal(req.method, 'POST'); assert.equal(req.headers.authorization, 'Bearer synthetic-apify-token');
      assert(!req.url!.includes('synthetic-apify-token'));
      const chunks = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const input = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(input.country, 'EG'); assert.equal(input.incrementalMode, true); assert.equal(input.maxResults, 1);
      const wuzzuf = req.url!.includes('wuzzuf');
      const fixture = wuzzuf ? WUZZUF_ITEM : BAYT_ITEM;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([{
        ...fixture, jobId: `${wuzzuf ? 'w' : 'b'}-${input.query}`, title: input.query,
        company: `Synthetic ${wuzzuf ? 'Wuzzuf' : 'Bayt'} ${input.query}`,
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
  const total = 10 * (apifyCost('wuzzuf', 1) + apifyCost('bayt', 1));
  const deps = { db, env, nowMs: NOW, holidays: new Set<string>(), maxResults: 1, baseUrl,
    caps: { total, freePool: 0, anchorDay: 28 } };
  try {
    const first = await collectApify(deps);
    assert.deepEqual(first.errors, []); assert.equal(first.runs, 20); assert.equal(first.items, 20);
    assert.equal(first.postings, 20); assert.equal(first.newPostings, 20); assert.equal(requests, 20);
    assert.equal(first.spentMicroUsd, total);
    const postings = await db.collection('sanad_postings').get();
    assert.equal(postings.size, 20);
    for (const doc of postings.docs) {
      const p = doc.data();
      assert(['wuzzuf', 'bayt'].includes(p.source)); assert.equal(p.disposition, 'kit');
      assert.equal(p.channel, 'site'); assert.equal(p.applyEmail, null); assert(p.applyUrl);
    }
    const ledger = (await db.doc(`sanad_budget/apify_${periodKey(NOW, 28)}`).get()).data()!;
    assert.equal(ledger.spent, total); assert.equal(ledger.reserved, 0); assert.equal(ledger.freeUsed, 0);
    await saveApifyRunReport(db, { ok: true, ms: 1, summary: first }, NOW);
    const last = (await db.doc('sanad_config/apify_last_run').get()).data()!;
    assert.equal(last.dataClass, 'public'); assert.equal(last.atMs, NOW); assert.equal(last.summary.newPostings, 20);
    assert(!JSON.stringify(last).includes('synthetic-apify-token')); assert(!JSON.stringify(last).includes('hr@'));
    const second = await collectApify(deps);
    assert.equal(second.capReached, true); assert.equal(second.runs, 0); assert.equal(second.spentMicroUsd, 0);
    assert.equal(requests, 20, 'exhausted cap makes no second-run HTTP request');
    await db.doc('sanad_config/runtime').set({ killed: true });
    const killed = await collectApify({ ...deps, caps: { ...deps.caps, total: total * 2 } });
    assert.equal(killed.runs, 0); assert.equal(requests, 20);
    console.log('✓ loopback Apify → KIT-only Firestore postings, exact paid ledger, public summary, exhausted cap and fresh kill');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
