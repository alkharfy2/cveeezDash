import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { normalizeBrandAds, brandAdsSchema, DEFAULT_BRAND_ADS } from '../brands/ads-config';
import { readBrandAds, saveBrandAds, setBrandMetaToken, clearBrandMetaToken, testBrandMeta, brandMetaCredentials, sendBrandTestEvent, BRAND_SECRETS } from '../brands/ads-store';

// ---- config normalisation: stored junk never breaks the screen ----
assert.deepEqual(normalizeBrandAds(undefined), DEFAULT_BRAND_ADS);
const n = normalizeBrandAds({ meta: { adAccountIds: ['act_1234567890', '1234567890', 'abc', 42], pixelId: 'x' }, events: { purchase: { send: false, name: 'Purchase' }, firstAdMessage: { send: true, name: 'bad name' } }, aiDecidesAfterHours: 0 });
assert.deepEqual(n.meta, { adAccountIds: ['1234567890'], pixelId: '' });
assert.deepEqual(n.events.purchase, { send: false, name: 'Purchase' });
assert.deepEqual(n.events.firstAdMessage, DEFAULT_BRAND_ADS.events.firstAdMessage);
assert.equal(n.aiDecidesAfterHours, 48);
assert.equal(DEFAULT_BRAND_ADS.events.unqualifiedLead.send, false, 'owner decision: unqualified leads are not sent');
assert.deepEqual(brandAdsSchema.parse({ ...DEFAULT_BRAND_ADS, meta: { adAccountIds: ['act_98765432101'], pixelId: '' } }).meta.adAccountIds, ['98765432101']);
assert.throws(() => brandAdsSchema.parse({ ...DEFAULT_BRAND_ADS, meta: { adAccountIds: ['12ab'], pixelId: '' } }), /أرقام بس/);
assert.throws(() => brandAdsSchema.parse({ ...DEFAULT_BRAND_ADS, events: { ...DEFAULT_BRAND_ADS.events, purchase: { send: true, name: 'شراء' } } }), /بالإنجليزي/);

// ---- in-memory Firestore with batches ----
function fakeDb(seed: Record<string, Record<string, unknown>> = {}) {
  const store = new Map<string, Record<string, unknown>>(Object.entries(seed));
  let auto = 0;
  const ref = (col: string, id: string) => ({ path: col + '/' + id, get: async () => ({ exists: store.has(col + '/' + id), data: () => store.get(col + '/' + id) }) });
  const db = {
    store,
    collection: (col: string) => ({ doc: (id?: string) => ref(col, id ?? 'auto' + ++auto) }),
    batch: () => { const ops: (() => void)[] = []; return {
      set: (r: { path: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) => { ops.push(() => store.set(r.path, opts?.merge ? { ...store.get(r.path), ...data } : data)); },
      create: (r: { path: string }, data: Record<string, unknown>) => { ops.push(() => { if (store.has(r.path)) throw new Error('exists'); store.set(r.path, data); }); },
      commit: async () => { ops.forEach(op => op()); },
    }; },
  };
  return db;
}
const admin = { uid: 'owner', role: 'admin', name: 'المالك' };
const moderator = { uid: 'm1', role: 'moderator' };
const TOKEN = 'EAAG' + 'x'.repeat(40) + 'WXYZ';

async function main() {
  const db = fakeDb({ 'gateway_brands/cveeez': { label: 'cveeez' } });
  const deps = { db: db as unknown as Firestore, brandExists: async (id: string) => ['cveeez', 'promptmaster'].includes(id) };
  await assert.rejects(readBrandAds(deps, moderator, 'cveeez'), /للمدير فقط/);
  await assert.rejects(readBrandAds(deps, admin, 'ghost'), /غير موجود/);
  assert.deepEqual(await readBrandAds(deps, admin, 'cveeez'), { ads: DEFAULT_BRAND_ADS, token: { set: false, last4: null, updatedAt: null } });

  const ads = { ...DEFAULT_BRAND_ADS, meta: { adAccountIds: ['act_111222333444'], pixelId: '555666777888' } };
  await saveBrandAds(deps, admin, 'cveeez', ads);
  assert.deepEqual((db.store.get('gateway_brands/cveeez') as { ads: unknown }).ads, { ...ads, meta: { adAccountIds: ['111222333444'], pixelId: '555666777888' } });
  assert.equal((db.store.get('gateway_brands/cveeez') as { label: string }).label, 'cveeez', 'merge keeps the brand fields');

  // The token is stored server-side; the screen and the audit log only ever see its last 4 characters.
  const set = await setBrandMetaToken(deps, admin, 'cveeez', TOKEN);
  assert.deepEqual({ set: set.token.set, last4: set.token.last4 }, { set: true, last4: 'WXYZ' });
  assert.equal((db.store.get(BRAND_SECRETS + '/cveeez') as { metaAccessToken: string }).metaAccessToken, TOKEN);
  const read = await readBrandAds(deps, admin, 'cveeez');
  assert.ok(!JSON.stringify(read).includes(TOKEN) && read.token.last4 === 'WXYZ');
  const audit = [...db.store.entries()].filter(([k]) => k.startsWith('audit_log/')).map(([, v]) => JSON.stringify(v));
  assert.ok(audit.length === 2 && audit.every(row => !row.includes(TOKEN)), 'audit rows never contain the token');
  await assert.rejects(setBrandMetaToken(deps, admin, 'cveeez', 'short'), /قصير/);
  assert.equal((await brandMetaCredentials(db as unknown as Firestore, 'cveeez'))?.pixelId, '555666777888');

  // «إرسال حدث تجريبي»: the real path (brand pixel + token + event name) with Meta's test code; errors never show the token.
  const sent: { params: Record<string, unknown>; target: unknown }[] = [];
  const fakeSend = (async (params: Record<string, unknown>, target: unknown) => { sent.push({ params, target }); return { success: true, eventsReceived: 1 }; }) as never;
  const t1 = await sendBrandTestEvent(deps, admin, 'cveeez', { code: 'TEST12345', event: 'qualifiedLead' }, fakeSend);
  assert.deepEqual(t1, { ok: true, eventName: 'Lead', pixelId: '555666777888', received: 1 });
  assert.equal(sent[0].params.testEventCode, 'TEST12345'); assert.equal(sent[0].params.actionSource, 'other');
  assert.deepEqual(sent[0].target, { pixelId: '555666777888', token: TOKEN });
  await sendBrandTestEvent(deps, admin, 'cveeez', { code: 'TEST12345', event: 'purchase' }, fakeSend);
  assert.deepEqual(sent[1].params.customData, { value: 1, currency: 'EGP' });
  await assert.rejects(sendBrandTestEvent(deps, admin, 'cveeez', { code: 'كود', event: 'purchase' }, fakeSend), /Test events/);
  await assert.rejects(sendBrandTestEvent(deps, moderator, 'cveeez', { code: 'TEST12345', event: 'purchase' }, fakeSend), /للمدير فقط/);
  const refused = (async () => ({ success: false, messages: ['Invalid OAuth access token ' + TOKEN] })) as never;
  const bad = await sendBrandTestEvent(deps, admin, 'cveeez', { code: 'TEST12345', event: 'qualifiedLead' }, refused);
  assert.equal(bad.ok, false); assert.match(bad.error!, /Invalid OAuth/); assert.equal(bad.error!.includes(TOKEN), false);
  await assert.rejects(sendBrandTestEvent(deps, admin, 'promptmaster', { code: 'TEST12345', event: 'qualifiedLead' }, fakeSend), /توكن ميتا الأول/);

  // «اختبار الاتصال»: one call per account + the pixel; Meta errors are shown with the token masked.
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    if (url.includes('/act_111222333444')) return new Response(JSON.stringify({ name: 'Cveeez Ads', currency: 'EGP', account_status: 1 }), { status: 200 });
    return new Response(JSON.stringify({ error: { message: 'Invalid token ' + TOKEN } }), { status: 400 });
  }) as typeof fetch;
  const test = await testBrandMeta(deps, admin, 'cveeez', fetchImpl);
  assert.equal(urls.length, 2);
  assert.deepEqual(test.checks[0], { kind: 'account', id: '111222333444', ok: true, name: 'Cveeez Ads', detail: 'EGP · شغال' });
  assert.equal(test.checks[1].ok, false);
  assert.ok(!test.checks[1].error!.includes(TOKEN) && test.checks[1].error!.includes('***'));

  await clearBrandMetaToken(deps, admin, 'cveeez');
  assert.equal((await readBrandAds(deps, admin, 'cveeez')).token.set, false);
  assert.equal(await brandMetaCredentials(db as unknown as Firestore, 'cveeez'), null);
  assert.deepEqual(await testBrandMeta(deps, admin, 'cveeez', fetchImpl), { tokenSet: false, checks: [] });
  console.log('✓ brand ads: config normalisation, admin-only, token server-side only (last 4 in UI/audit), Meta check masks the token');
}
main().catch(e => { console.error(e); process.exit(1); });
