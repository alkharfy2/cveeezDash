import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { buildAdsPerformance, metaSpendLookup, AD_CAPTURE_START } from '../brands/ads-performance';

const H = 3_600_000;
const T = Date.UTC(2026, 9, 11, 6);
type Doc = Record<string, unknown>;
function fakeDb(seed: Record<string, Doc>) {
  const ms = (v: unknown) => typeof v === 'number' ? v : (v as { toMillis(): number }).toMillis();
  const query = (c: string, f: [string, string, unknown][] = []) => ({
    where: (k: string, op: string, v: unknown) => query(c, [...f, [k, op, v]]),
    get: async () => {
      const docs = Object.entries(seed).filter(([k]) => k.startsWith(c + '/')).map(([k, v]) => ({ id: k.slice(c.length + 1), data: () => v }))
        .filter(d => f.every(([k, op, v]) => { const x = d.data()[k]; if (x == null) return false; return op === '>=' ? ms(x) >= ms(v) : ms(x) < ms(v); }));
      return { size: docs.length, docs };
    },
  });
  return { collection: (c: string) => query(c) } as unknown as Firestore;
}
const g = (ad: string, mod: string, extra: Doc = {}) => ({ brandId: 'cveeez', adContextAt: T, adContext: { sourceId: ad, title: 'Cveeez' }, assignedModerator: mod, assignedModeratorName: mod === 'u1' ? 'آية' : 'سارة', ...extra });

async function main() {
  const db = fakeDb({
    'gateway_conversations/a': g('AD1', 'u1'),
    'gateway_conversations/b': g('AD1', 'u1', { ownerLocked: true, ownerModerator: 'u1', ownerModeratorName: 'آية' }),
    'gateway_conversations/c': g('AD1', 'u2'),
    'gateway_conversations/d': g('AD2', 'u2'),
    'gateway_conversations/x': g('AD9', 'u2', { brandId: 'makkah-store' }),           // other brand
    'gateway_conversations/old': g('AD1', 'u1', { adContextAt: T - 40 * 24 * H }),     // outside the window
    'whatsapp_conversations/o1': { firstMessageAt: T, campaign: { adId: 'AD2', adName: 'Ad two', campaignName: 'Oct' }, assignedModerator: 'AI' },
    'sales/s1': { conversationId: 'b', finalAmount: 250, createdAt: T + H },
    'sales/s2': { conversationId: 'zzz', finalAmount: 999, createdAt: T + H },        // unrelated thread
  });
  let askedFrom = 0;
  const spend = async (ids: string[], from: number) => (askedFrom = from, { byAd: new Map(ids.map(id => [id, { spend: id === 'AD1' ? 300 : 50, adName: id === 'AD1' ? 'Ad one' : undefined }])), error: null });
  const r = await buildAdsPerformance(db, 'cveeez', T - 7 * 24 * H, T + 2 * H, spend);
  assert.deepEqual(r.ads.map(a => [a.adId, a.conversations, a.buyers, a.revenue, a.spend]), [['AD1', 3, 1, 250, 300], ['AD2', 2, 0, 0, 50]]);
  assert.equal(r.ads[0].adName, 'Ad one');
  // Spend before ad capture started has no conversations to set against it → never asked for.
  assert.equal(askedFrom, AD_CAPTURE_START); assert.equal(r.spendFrom, AD_CAPTURE_START);
  assert.deepEqual(r.ads[0].moderators.map(m => [m.name, m.conversations, m.buyers]), [['آية', 2, 1], ['سارة', 1, 0]]);
  assert.deepEqual(r.moderators.map(m => [m.name, m.conversations]), [['آية', 2], ['سارة', 2], ['الذكاء الاصطناعي', 1]]);
  assert.deepEqual(r.totals, { conversations: 5, buyers: 1, revenue: 250, spend: 350 });
  // No token → spend unknown (null), never 0.
  const noSpend = await buildAdsPerformance(db, 'cveeez', T - 7 * 24 * H, T + 2 * H);
  assert.equal(noSpend.totals.spend, null); assert.equal(noSpend.ads[0].spend, null);
  // Another brand sees only its own ads and never the official line.
  assert.deepEqual((await buildAdsPerformance(db, 'makkah-store', T - 7 * 24 * H, T + 2 * H)).ads.map(a => a.adId), ['AD9']);

  // Meta lookup: token never leaks into the error.
  const TOKEN = 'EAAG' + 'z'.repeat(30);
  const lookup = metaSpendLookup(TOKEN, (async () => new Response(JSON.stringify({ error: { message: 'bad token ' + TOKEN } }), { status: 400 })) as unknown as typeof fetch);
  const res = await lookup(['AD1'], T, T + H);
  assert.equal(res.byAd.size, 0); assert.equal(res.error!.includes(TOKEN), false);
  const ok = metaSpendLookup(TOKEN, (async () => new Response(JSON.stringify({ data: [{ spend: '123.45', ad_name: 'A', campaign_name: 'C' }] }))) as unknown as typeof fetch);
  assert.deepEqual((await ok(['AD1'], T, T + H)).byAd.get('AD1'), { spend: 123.45, adName: 'A', campaignName: 'C' });
  console.log('✓ ads performance: per ad conversations/buyers/revenue/spend + per-moderator split, brand-scoped, unknown spend stays unknown');
}
main().catch(e => { console.error(e); process.exit(1); });
