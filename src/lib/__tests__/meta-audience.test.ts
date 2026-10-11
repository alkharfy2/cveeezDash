import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { syncExclusionAudience } from '../brands/meta-audience';
import { DEFAULT_BRAND_ADS } from '../brands/ads-config';

const TOKEN = 'EAAG' + 'y'.repeat(40);
function fakeDb(seed: Record<string, Record<string, unknown>>) {
  const store = new Map(Object.entries(seed));
  return { store, db: { collection: (c: string) => ({ doc: (id: string) => ({
    get: async () => ({ exists: store.has(c + '/' + id), data: () => store.get(c + '/' + id) }),
    set: async (d: Record<string, unknown>) => { store.set(c + '/' + id, { ...store.get(c + '/' + id), ...d }); },
  }) }) } as unknown as Firestore };
}
const ads = { ...DEFAULT_BRAND_ADS, meta: { adAccountIds: ['111222333'], pixelId: '' } };
const hashes = ['a'.repeat(64), 'b'.repeat(64)];

async function main() {
  // Nothing saved → a clear instruction, no call to Meta.
  let calls = 0;
  const none = await syncExclusionAudience(fakeDb({}).db, 'cveeez', 'cveeez', hashes, (async () => { calls++; return new Response('{}'); }) as typeof fetch);
  assert.equal(none.ok, false); assert.match(none.error!, /إعلانات/); assert.equal(calls, 0);

  // First sync creates the audience in the first ad account, then adds hashed phones; the id is remembered.
  const { db, store } = fakeDb({ 'gateway_brands/cveeez': { ads }, 'brand_secrets/cveeez': { metaAccessToken: TOKEN } });
  const seen: { url: string; body: Record<string, unknown> }[] = [];
  const meta = (async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    seen.push({ url, body });
    return new Response(JSON.stringify(url.endsWith('/customaudiences') ? { id: '6000123' } : { num_received: body.payload.data.length }), { status: 200 });
  }) as unknown as typeof fetch;
  const first = await syncExclusionAudience(db, 'cveeez', 'cveeez', hashes, meta);
  assert.deepEqual(first, { ok: true, audienceId: '6000123', sent: 2 });
  assert.match(seen[0].url, /\/act_111222333\/customaudiences$/);
  assert.equal(seen[1].url.endsWith('/6000123/users'), true);
  assert.deepEqual(seen[1].body.payload, { schema: 'PHONE_SHA256', data: hashes });
  assert.equal((store.get('gateway_brands/cveeez')!.exclusionAudience as { id: string }).id, '6000123');
  // Next month reuses it (no second audience).
  seen.length = 0;
  await syncExclusionAudience(db, 'cveeez', 'cveeez', hashes, meta);
  assert.equal(seen.length, 1); assert.equal(seen[0].url.endsWith('/6000123/users'), true);

  // Meta's error is shown — the token never is.
  const tos = (async () => new Response(JSON.stringify({ error: { message: `Custom Audience Terms Not Accepted (token ${TOKEN})` } }), { status: 400 })) as unknown as typeof fetch;
  const fresh = fakeDb({ 'gateway_brands/x': { ads }, 'brand_secrets/x': { metaAccessToken: TOKEN } });
  const err = await syncExclusionAudience(fresh.db, 'x', 'x', hashes, tos);
  assert.equal(err.ok, false); assert.match(err.error!, /Terms Not Accepted/); assert.equal(err.error!.includes(TOKEN), false);
  console.log('✓ Meta exclusion audience: created once per ad account, hashed phones only, Meta errors shown without the token');
}
main().catch(e => { console.error(e); process.exit(1); });
