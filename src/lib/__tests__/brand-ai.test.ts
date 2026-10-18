import assert from 'node:assert/strict';
import { buildCatalogLines, loadBrandAiContext, invalidateBrandAiContext, runBrandReply } from '../brands/brand-ai';
import { catalogItemSchema, type CatalogItem } from '../orders/catalog';
import { normalizeBrand } from '../brands/registry';
import { saveGatewayOutboundMessage } from '../gateway/save';
import type { Firestore } from 'firebase-admin/firestore';

const item = (id: string, patch: Partial<CatalogItem> = {}): CatalogItem => ({ id, ...catalogItemSchema.parse({ name: id, kind: 'product', price: 450, maxDiscount: 0, ...patch }), ...patch });
const text = buildCatalogLines([
  item('second', { sortOrder: 2, unit: 'kg', variants: { color: ['أحمر', 'أسود'] }, info: { fabric: 'قطن' } }),
  item('first', { sortOrder: 1 }), item('hidden', { active: false }), item('archived', { archivedAt: 123 }), item('zero', { price: 0 }),
], { stockByItem: new Map([['first', 2], ['second', 0]]), labels: new Map([['kg', 'كيلو'], ['color', 'اللون'], ['fabric', 'الخامة']]) });
assert.ok(text.startsWith('- first: 450 ج\n'));
assert.ok(text.includes('second: 450 ج / كيلو — متاح: اللون: أحمر، أسود — الخامة: قطن (خلصان حاليًا)'));
assert.equal(text.split('\n').length, 2);
assert.ok(!buildCatalogLines([item('no-stock')]).includes('خلصان'));
assert.equal(buildCatalogLines([item('multi\nline', { info: { note: 'وصف\nإضافي' } })]).split('\n').length, 1);
const capped = buildCatalogLines(Array.from({ length: 151 }, (_, n) => item(String(n))));
assert.equal(capped.split('\n').length, 151);
assert.ok(capped.endsWith('فيه أصناف تانية في الكتالوج.'));
const longCatalog = buildCatalogLines(Array.from({ length: 5 }, (_, n) => item(String(n), { name: 'أ'.repeat(1990) })));
assert.ok(longCatalog.length <= 6000);
assert.ok(longCatalog.endsWith('فيه أصناف تانية في الكتالوج.'));

async function main() {
  let reads = 0; let fail = false;
  const db = { collection: () => ({ doc: () => ({ get: async () => {
    reads++; if (fail) throw new Error('read failed');
    return { data: () => ({ memory: { about: 'متجر ملابس مصري بيبيع عبايات وفساتين', useCatalog: false }, offers: [{ id: 'abcd1234', title: 'عرض', text: 'اتصل 01012345678 والسعر ٤٥٠ جنيه', price: 400, validUntil: null }] }) };
  } }) }) } as unknown as Firestore;
  const brand = normalizeBrand('test-brand');
  const a = await loadBrandAiContext(brand.id, brand, { db, fresh: true });
  assert.equal(a.ready, true); assert.equal(a.liveOfferCount, 1); assert.equal(a.catalogCount, 0);
  assert.ok(a.allowedPrices.includes(450)); assert.ok(a.allowedPrices.includes(400)); assert.deepEqual(a.allowedPhones, ['01012345678']);
  await loadBrandAiContext(brand.id, brand, { db }); assert.equal(reads, 1);
  await loadBrandAiContext(brand.id, brand, { db, fresh: true }); assert.equal(reads, 2);
  invalidateBrandAiContext(brand.id); fail = true;
  await assert.rejects(loadBrandAiContext(brand.id, brand, { db })); fail = false;
  await loadBrandAiContext(brand.id, brand, { db }); assert.equal(reads, 4, 'failures are not cached');
  invalidateBrandAiContext(brand.id);
  const emptyDb = { collection: () => ({ doc: () => ({ get: async () => ({ data: () => ({ memory: { useCatalog: false } }) }) }) }) } as unknown as Firestore;
  await loadBrandAiContext(brand.id, brand, { db: emptyDb });
  assert.equal((await runBrandReply({ brandId: brand.id, brand, clientMessage: 'أهلاً' })).reason, 'memory_empty');
  invalidateBrandAiContext(brand.id);
  const params = { brandId: 'cveeez', brand: normalizeBrand('cveeez'), clientMessage: 'أهلاً' };
  const previous = process.env.BRAND_AI_DISABLED;
  process.env.BRAND_AI_DISABLED = 'true'; assert.equal((await runBrandReply(params)).reason, 'disabled');
  delete process.env.BRAND_AI_DISABLED; assert.equal((await runBrandReply(params)).reason, 'built_in_brain');
  if (previous !== undefined) process.env.BRAND_AI_DISABLED = previous;
  let conversationPatch: Record<string, unknown> = {};
  const outboundDb = {
    collection: () => ({ doc: () => ({}) }),
    runTransaction: async (work: (tx: unknown) => Promise<void>) => work({
      get: async () => ({ exists: true, data: () => ({ assignedModerator: 'human', escalated: true }) }),
      set: (_ref: unknown, patch: Record<string, unknown>) => { if (!patch.direction) conversationPatch = patch; },
    }),
  } as unknown as Firestore;
  const outbound = { session: 's', conversationId: 'c', brandId: 'test-brand', customerPhone: '201012345678', text: 'أهلاً', providerMessageId: 'm', sentByName: 'محمود' };
  await saveGatewayOutboundMessage({ ...outbound, sentBy: 'human' }, { db: outboundDb, assignConversation: async () => { throw new Error('Existing owner must not be reassigned'); }, supersedeGatewaySuggestions: async () => undefined });
  assert.equal(conversationPatch.escalated, false);
  assert.ok(conversationPatch.escalationResolvedAt);
  await saveGatewayOutboundMessage({ ...outbound, sentBy: 'ai-gateway' }, { db: outboundDb, assignConversation: async () => { throw new Error('Existing owner must not be reassigned'); }, supersedeGatewaySuggestions: async () => undefined });
  assert.equal(conversationPatch.escalated, undefined, 'automation cannot resolve a human escalation');
  console.log('✓ catalog rendering, bounds, context cache, brain gates and human escalation resolution');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
