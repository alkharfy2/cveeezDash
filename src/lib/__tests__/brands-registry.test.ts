import assert from 'node:assert/strict';
import { normalizeBrand, mergeBrands, resolveRegistryBrand, createRegistryCache, activeBrands, brandForChannel, resolveChatFeatures } from '../brands/registry';
import { planBrandMutation, brandIdSchema } from '../brands/mutations';
import { planBrandsMigration } from '../brands/migration';
import { createOrderSchema, totals } from '../orders/logic';
import { mutateBrand } from '../brands/admin-store';
import type { Firestore } from 'firebase-admin/firestore';
import { resolveSessionsForLabels } from '../gateway/campaign-audience';
import { conversationBrand, canAccessBrand } from '../whatsapp/brand-access';
async function main() {
  const brands = mergeBrands([{ id: 'brand-fp8aof', data: { label: 'محلك', color: '#123456' } }, { id: 'promptmaster', data: { status: 'stopped', archiveReason: 'paused' } }]);
  assert.equal(resolveRegistryBrand('brand-fp8aof', brands).label, 'محلك');
  assert.equal(resolveRegistryBrand('cveeez', brands).aiEnabled, true);
  assert.equal(resolveRegistryBrand('promptmaster', brands).defaultDepositPercent, 50);
  assert(!activeBrands(brands).some(b => b.id === 'promptmaster'));
  assert(brands.some(b => b.id === 'promptmaster'));
  assert(canAccessBrand({ role: 'moderator', allowedBrands: ['promptmaster'] }, 'promptmaster'));
  assert.equal(brandForChannel('messenger'), 'cveeez');
  assert.equal(brandForChannel('gateway','brand-fp8aof'), 'brand-fp8aof');
  const custom = normalizeBrand('custom', { channels: [{ type: 'official', id: 'custom-line' }] });
  assert.equal(conversationBrand('custom-line', null, [custom]), 'custom');
  assert.equal(conversationBrand('promptmaster'), 'promptmaster');
  assert.equal(conversationBrand('gateway'), 'unknown');
  assert.equal(conversationBrand('messenger'), 'cveeez');
  assert.equal(normalizeBrand('cveeez', { aiEnabled: false, features: { aiSuggestions: true } }).features.aiSuggestions, false);
  assert.equal(normalizeBrand('custom', { features: { aiSuggestions: true } }).features.aiSuggestions, true);
  assert.equal(resolveChatFeatures(normalizeBrand('cveeez', { features: { registerSale: false } }), 'official', { role: 'admin' }).registerSale, false);
  const sessions = [
    { id: 'legacy', data: () => ({ label: '38', status: 'WORKING' }) },
    { id: 'matched', data: () => ({ label: '38', brandId: 'cveeez', status: 'WORKING' }) },
    { id: 'other', data: () => ({ label: '38', brandId: 'custom' }) },
    { id: 'stopped', data: () => ({ label: '38', brandId: 'promptmaster' }) },
  ];
  const audienceDeps = { getAdminDb: () => ({ collection: () => ({ get: async () => ({ docs: sessions }) }) }) as unknown as Firestore, getBrandRegistry: async () => brands };
  assert.deepEqual((await resolveSessionsForLabels(['38'], 'cveeez', audienceDeps)).get('38')?.map(s => s.name), ['legacy', 'matched']);
  assert.deepEqual((await resolveSessionsForLabels(['38'], undefined, audienceDeps)).get('38')?.map(s => s.name), ['legacy', 'matched', 'other']);
  const old = normalizeBrand('brand-fp8aof');
  assert.throws(() => planBrandMutation('moderator','stop',old,{},'reason','now'));
  assert.throws(() => planBrandMutation('admin','stop',old,{},' ','now'));
  assert.throws(() => planBrandMutation('admin','reactivate',old,{},'reason','now'));
  const patch = planBrandMutation('admin','stop',old,{},'pause','now');
  assert.equal(patch.status, 'stopped');
  const stopped = normalizeBrand(old.id, { ...old, ...patch });
  assert.throws(() => planBrandMutation('admin','reactivate',stopped,{},'','now'));
  assert.equal(planBrandMutation('admin','reactivate',stopped,{},'resume','now').status, 'active');
  assert.equal(resolveChatFeatures(stopped, 'gateway', { role: 'admin' }).registerSale, false);
  assert.equal(resolveChatFeatures(old, 'gateway', null).registerSale, false);
  assert(!brandIdSchema.safeParse('global').success);
  assert(!brandIdSchema.safeParse('../bad').success);
  const plan = planBrandsMigration([{ id: 'brand-fp8aof', data: { label: 'محلك' }, source: 'orders' }, { id: 'cveeez', source: 'conversations' }]);
  assert.deepEqual(plan.documents.map(d => d.id), ['brand-fp8aof','cveeez']);
  assert(!plan.missingOwnerBrands.includes('Mahalk'));
  assert(plan.missingOwnerBrands.includes('Mazbot'));
  assert(plan.documents.find(d => d.id === 'cveeez')!.data.serviceLines.includes('cveeez شركات'));
  let now = 0, reads = 0;
  const cache = createRegistryCache(async () => { reads++; return [{ id: 'brand-fp8aof', data: { status: 'stopped' } }]; }, () => now);
  await Promise.all([cache.get(),cache.get()]); assert.equal(reads,1);
  now = 299999; await cache.get(); assert.equal(reads,1);
  now = 300000; await cache.get(); assert.equal(reads,2);
  cache.invalidate(); await cache.get(); assert.equal(reads,3);
  const broken = createRegistryCache(async () => { throw new Error('offline'); });
  await assert.rejects(broken.get(), /offline/);
  const product = normalizeBrand('brand-p4o9v6', { kind: 'product', defaultDepositPercent: 25 });
  const input = createOrderSchema(() => product).parse({ brandId: product.id, customer: { name: 'a', phone: '1' }, items: [{ name: 'item', qty: 2, unitPrice: 100 }] });
  assert.equal(totals(input, () => product).deposit, 50);
  assert(!createOrderSchema(() => product).safeParse({ ...input, items: undefined }).success);
  const saved = new Map<string, any>([
    ['gateway_brands/brand-fp8aof', { label: 'محلك', kind: 'product', channels: [{ type: 'gateway', id: 'session-1' }] }],
    ['gateway_sessions/session-1', { brandId: 'brand-fp8aof' }]
  ]);
  let serial = 0;
  const collection = (name: string) => ({ path: name, doc: (id = 'auto-' + ++serial) => ({ path: name + '/' + id,
    collection: (sub: string) => ({ where: (field: string, _op: string, value: unknown) => ({ limit: () => ({ path: name + '/' + id + '/' + sub, where: [field, value] }) }) }) }) });
  const db = { collection, runTransaction: async (body: any) => {
    const writes: (() => void)[] = [];
    const tx = {
      get: async (ref: any) => {
        assert.equal(writes.length, 0, 'Firestore reads must precede writes');
        if (ref.where) return { docs: [...saved].filter(([p, d]) => p.startsWith(ref.path + '/') && d[ref.where[0]] === ref.where[1]).map(([, d]) => ({ data: () => d })) };
        if (ref.path === 'gateway_brands') return { docs: [...saved].filter(([p]) => p.startsWith('gateway_brands/')).map(([p,data]) => ({ id: p.split('/')[1], ref: { path: p }, data: () => data })) };
        return { exists: saved.has(ref.path), data: () => saved.get(ref.path) };
      },
      set: (ref: any, data: any) => writes.push(() => saved.set(ref.path, { ...saved.get(ref.path), ...data })),
      update: (ref: any, data: any) => writes.push(() => saved.set(ref.path, { ...saved.get(ref.path), ...data })),
      create: (ref: any, data: any) => writes.push(() => saved.set(ref.path, data)),
    };
    const result = await body(tx); for (const write of writes) write(); return result;
  } } as unknown as Firestore;
  const admin = { role: 'admin', uid: 'token-admin', name: 'Owner' };
  const before = JSON.stringify([...saved]);
  await assert.rejects(mutateBrand(db, { ...admin, role: 'moderator' }, { id: 'brand-fp8aof', action: 'stop', reason: 'pause' }));
  await assert.rejects(mutateBrand(db, admin, { id: 'brand-fp8aof', action: 'stop', reason: '' }));
  assert.equal(JSON.stringify([...saved]), before);
  await mutateBrand(db, admin, { id: 'brand-fp8aof', action: 'stop', reason: 'pause' });
  assert.equal(saved.get('gateway_brands/brand-fp8aof').status, 'stopped');
  const audit = [...saved].find(([p]) => p.startsWith('audit_log/'))![1];
  assert.equal(audit.actorUid, 'token-admin'); assert.equal(audit.reason, 'pause');
  const archiveAt = saved.get('gateway_brands/brand-fp8aof').archivedAt;
  await mutateBrand(db, admin, { id: 'brand-fp8aof', action: 'reactivate', reason: 'resume' });
  assert.equal(saved.get('gateway_brands/brand-fp8aof').archivedAt, archiveAt);
  await mutateBrand(db, admin, { id: 'brand-p4o9v6', action: 'add', data: normalizeBrand('brand-p4o9v6', { channels: [{ type: 'gateway', id: 'session-1' }] }) });
  assert.equal(saved.get('gateway_sessions/session-1').brandId, 'brand-p4o9v6');
  assert.deepEqual(saved.get('gateway_brands/brand-fp8aof').channels, []);
  assert([...saved].some(([p,d]) => p.startsWith('audit_log/') && d.action === 'brands.channel.rebind'));
  // Kind change: blocked while live items of the old kind exist; partial edits leave other fields alone.
  saved.set('brand_catalog/brand-fp8aof/items/i1', { kind: 'product' });
  await assert.rejects(mutateBrand(db, admin, { id: 'brand-fp8aof', action: 'edit', data: { kind: 'service' } }), /أرشفها/);
  assert.equal(saved.get('gateway_brands/brand-fp8aof').kind, 'product');
  saved.set('brand_catalog/brand-fp8aof/items/i1', { kind: 'product', archivedAt: 'x' });
  await mutateBrand(db, admin, { id: 'brand-fp8aof', action: 'edit', data: { kind: 'service' } });
  assert.equal(saved.get('gateway_brands/brand-fp8aof').kind, 'service');
  assert.equal(saved.get('gateway_brands/brand-fp8aof').label, 'محلك', 'partial edit keeps the label');
  console.log('✓ registry compatibility, stopped history, admin transitions, observed-id migration, DI cache and dynamic order defaults');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
