import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { brandAdAccounts, sumAdSpend } from '../brands/ad-spend';
import { DEFAULT_BRAND_ADS } from '../brands/ads-config';

const T1 = 'EAAG' + 'a'.repeat(30), T2 = 'EAAG' + 'b'.repeat(30);
const ads = (ids: string[]) => ({ ads: { ...DEFAULT_BRAND_ADS, meta: { adAccountIds: ids, pixelId: '' } } });
function fakeDb(seed: Record<string, Record<string, unknown>>) {
  return { collection: (c: string) => ({ get: async () => ({ docs: Object.entries(seed).filter(([k]) => k.startsWith(c + '/')).map(([k, v]) => ({ id: k.slice(c.length + 1), data: () => v })) }) }) } as unknown as Firestore;
}

async function main() {
  const db = fakeDb({
    'gateway_brands/cveeez': ads(['111111', '222222']),
    'gateway_brands/promptmaster': ads(['222222', '333333']),        // 222 shared → counted once (cveeez's token)
    'gateway_brands/makkah': ads(['444444']),                    // no token → skipped
    'brand_secrets/cveeez': { metaAccessToken: T1 },
    'brand_secrets/promptmaster': { metaAccessToken: T2 },
  });
  assert.deepEqual(await brandAdAccounts(db), [{ accountId: '111111', token: T1 }, { accountId: '222222', token: T1 }, { accountId: '333333', token: T2 }]);
  assert.deepEqual(await brandAdAccounts(fakeDb({ 'gateway_brands/cveeez': ads(['111111']) })), [], 'no token anywhere → old env account answers');

  const urls: string[] = [];
  const meta = (async (url: string) => {
    urls.push(url);
    const acct = url.match(/act_(\d+)/)![1];
    const rows = { '111111': [{ spend: '100.5', impressions: '10', clicks: '1', date_start: '2026-10-11' }, { spend: '50', impressions: '5', clicks: '0', date_start: '2026-10-12' }], '222222': [{ spend: '20', impressions: '2', clicks: '1', date_start: '2026-10-12' }] }[acct] ?? [];
    return new Response(JSON.stringify({ data: rows }));
  }) as unknown as typeof fetch;
  const t = await sumAdSpend([{ accountId: '111111', token: T1 }, { accountId: '222222', token: T1 }], { since: '2026-10-01', until: '2026-10-31' }, true, meta);
  assert.equal(t.spend, 170.5); assert.equal(t.impressions, 17); assert.equal(t.clicks, 2);
  assert.deepEqual(t.daily, [{ date: '2026-10-11', spend: 100.5 }, { date: '2026-10-12', spend: 70 }]);
  assert.ok(urls.every(u => u.includes('time_increment=1') && u.includes('time_range')));

  // One account failing fails the sum (a partial total must never be saved as the month's cost); the token never leaks.
  const failing = (async (url: string) => url.includes('act_222222')
    ? new Response(JSON.stringify({ error: { message: 'bad token ' + T1 } }), { status: 400 })
    : new Response(JSON.stringify({ data: [{ spend: '5' }] }))) as unknown as typeof fetch;
  await assert.rejects(sumAdSpend([{ accountId: '111111', token: T1 }, { accountId: '222222', token: T1 }], null, false, failing), (e: Error) => e.message.includes('حساب 222222') && !e.message.includes(T1));
  console.log('✓ ad spend: brand accounts with their own tokens, shared account once, per-day merge, all-or-nothing totals');
}
main().catch(e => { console.error(e); process.exit(1); });
