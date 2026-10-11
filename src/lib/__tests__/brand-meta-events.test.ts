import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { routeBrandEvent, sendBrandQualifiedLead } from '../brands/meta-events';
import { DEFAULT_BRAND_ADS } from '../brands/ads-config';

function fakeDb(seed: Record<string, Record<string, unknown>>) {
  return { collection: (c: string) => ({ doc: (id: string) => ({ get: async () => ({ exists: !!seed[c + '/' + id], data: () => seed[c + '/' + id] }) }) }) } as unknown as Firestore;
}
const TOKEN = 'EAAG' + 'x'.repeat(40);
const own = { meta: { adAccountIds: ['123456789'], pixelId: '998877665544' }, events: { ...DEFAULT_BRAND_ADS.events, qualifiedLead: { send: true, name: 'QualifiedLead' } } };

async function main() {
  // Not set up yet → exactly the old routing: cveeez → global pixel; other brands → global for Purchase only.
  const empty = fakeDb({});
  assert.deepEqual(await routeBrandEvent(empty, 'cveeez', 'qualifiedLead'), { send: true, via: 'global', eventName: 'Lead', target: null });
  assert.deepEqual(await routeBrandEvent(empty, 'cveeez', 'purchase'), { send: true, via: 'global', eventName: 'Purchase', target: null });
  assert.deepEqual(await routeBrandEvent(empty, 'makkah', 'purchase'), { send: true, via: 'global', eventName: 'Purchase', target: null });
  assert.deepEqual(await routeBrandEvent(empty, 'makkah', 'qualifiedLead'), { send: false, reason: 'no_credentials' }, 'a new brand never pollutes cveeez’s pixel with leads');
  assert.deepEqual(await routeBrandEvent(empty, '', 'qualifiedLead'), { send: true, via: 'global', eventName: 'Lead', target: null }, 'official line (no brandId) = cveeez');

  // Set up → its own pixel + token, under its chosen event name.
  const setUp = fakeDb({ 'gateway_brands/makkah': { ads: own }, 'brand_secrets/makkah': { metaAccessToken: TOKEN } });
  assert.deepEqual(await routeBrandEvent(setUp, 'makkah', 'qualifiedLead'), { send: true, via: 'brand', eventName: 'QualifiedLead', target: { pixelId: '998877665544', token: TOKEN } });
  // A pixel without a token (or the reverse) is not «set up».
  const half = fakeDb({ 'gateway_brands/makkah': { ads: own } });
  assert.equal((await routeBrandEvent(half, 'makkah', 'qualifiedLead')).send, false);

  // The owner switched the event off → never sent, even through the old routing.
  const off = fakeDb({ 'gateway_brands/cveeez': { ads: { ...own, events: { ...own.events, purchase: { send: false, name: 'Purchase' } } } } });
  assert.deepEqual(await routeBrandEvent(off, 'cveeez', 'purchase'), { send: false, reason: 'event_off' });
  // Unqualified leads ship OFF (owner choice أ).
  assert.deepEqual(await routeBrandEvent(empty, 'cveeez', 'unqualifiedLead'), { send: false, reason: 'event_off' });

  // The Lead goes to the brand's own pixel with its token and name.
  const calls: { url: string; auth: string; body: { data: { event_name: string }[] } }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    calls.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) });
    return { ok: true, json: async () => ({ events_received: 1 }) };
  }) as unknown as typeof fetch;
  try {
    assert.equal(await sendBrandQualifiedLead(setUp, 'makkah', { clientPhone: '01001234567' }), true);
    assert.match(calls[0].url, /\/998877665544\/events$/);
    assert.equal(calls[0].auth, 'Bearer ' + TOKEN);
    assert.equal(calls[0].body.data[0].event_name, 'QualifiedLead');
    assert.equal(await sendBrandQualifiedLead(setUp, 'makkah', {}), false, 'no phone → nothing to match on');
    assert.equal(calls.length, 1);
  } finally { globalThis.fetch = realFetch; }
  console.log('✓ brand Meta events: own pixel+token+name once set up, old routing until then, switched-off events never sent');
}
main().catch(e => { console.error(e); process.exit(1); });
