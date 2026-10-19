import assert from 'node:assert/strict';
import { brandMemorySchema, brandOfferSchema, normalizeBrandKnowledge, isOfferLive, liveOffers, memoryIsFilled, newOfferId, hasBuiltInBrain, cairoYmd, EMPTY_BRAND_MEMORY } from '../brands/knowledge';
import { toBrandEditPayload, brandEditSchema, planBrandMutation } from '../brands/mutations';
import { normalizeBrand, brandTracksStock } from '../brands/registry';

// ── memory ──
assert.deepEqual(EMPTY_BRAND_MEMORY, { about: '', tone: '', shippingPayment: '', faqs: [], forbidden: '', useCatalog: true, mentionOffers: true });
assert.equal(memoryIsFilled(EMPTY_BRAND_MEMORY), false, 'empty memory never lets the AI speak');
assert.equal(memoryIsFilled({ ...EMPTY_BRAND_MEMORY, about: 'متجر عبايات وفساتين في القاهرة' }), true);
assert.throws(() => brandMemorySchema.parse({ about: 'x'.repeat(2001) }));
assert.throws(() => brandMemorySchema.parse({ faqs: [{ q: '', a: 'x' }] }));
assert.throws(() => brandMemorySchema.parse({ unknownField: 1 }), 'strict: unknown fields are refused');

// ── offers ──
const offer = brandOfferSchema.parse({ id: 'abcd1234', title: 'خصم الشتا', text: 'العباية بـ450 بدل 600' });
assert.equal(offer.active, true);
assert.equal(offer.archived, false);
assert.equal(offer.price, null);
assert.throws(() => brandOfferSchema.parse({ ...offer, id: 'BAD' }));
assert.throws(() => brandOfferSchema.parse({ ...offer, imageUrl: 'http://x.test/a.jpg' }), 'only https images');
assert.throws(() => brandOfferSchema.parse({ ...offer, validUntil: '19-10-2026' }));

const NOW = Date.UTC(2026, 9, 19, 21, 30); // 00:30 Cairo on Oct-20 (UTC+3)
assert.equal(cairoYmd(NOW), '2026-10-20', 'the day is Cairo’s, not UTC’s');
assert.equal(isOfferLive({ ...offer, validUntil: '2026-10-20' }, NOW), true, 'last day inclusive');
assert.equal(isOfferLive({ ...offer, validUntil: '2026-10-19' }, NOW), false);
assert.equal(isOfferLive({ ...offer, active: false }, NOW), false);
assert.equal(isOfferLive({ ...offer, archived: true }, NOW), false);
assert.deepEqual(liveOffers([offer, { ...offer, id: 'zzzz0000', archived: true }], NOW).map(o => o.id), ['abcd1234']);

// ── normalize never throws ──
assert.deepEqual(normalizeBrandKnowledge(undefined), { memory: EMPTY_BRAND_MEMORY, offers: [] });
assert.deepEqual(normalizeBrandKnowledge({ memory: { about: 'x'.repeat(5000) }, offers: [offer, { id: 'bad' }] }).offers.map(o => o.id), ['abcd1234'], 'bad offer dropped, good kept');
assert.deepEqual(normalizeBrandKnowledge({ memory: { about: 'x'.repeat(5000) } }).memory, EMPTY_BRAND_MEMORY, 'invalid memory falls back to empty');

assert.match(newOfferId(), /^[a-z0-9]{8}$/);
assert.equal(hasBuiltInBrain('cveeez'), true);
assert.equal(hasBuiltInBrain('makkah-store'), false);

// ── brand edit payload + stock flag ──
const makkah = normalizeBrand('makkah-store', { kind: 'product', aiEnabled: true });
const payload = toBrandEditPayload(makkah, { autoSendEnabled: true });
assert.equal(brandEditSchema.parse(payload).autoSendEnabled, true, 'payload passes the API schema');
assert.equal('hasInventory' in payload, false, 'absent stays absent (default = product tracks stock)');
assert.equal(toBrandEditPayload(makkah, { hasInventory: false }).hasInventory, false);
assert.deepEqual(planBrandMutation('admin', 'edit', makkah, { color: '#123456' }, '', ''), { color: '#123456' }, 'partial edits only return touched fields');
assert.deepEqual(planBrandMutation('admin', 'edit', makkah, { features: { aiSuggestions: true } }, '', ''), { features: { ...makkah.features, aiSuggestions: true } }, 'feature patches preserve other flags');
assert.throws(() => planBrandMutation('admin', 'add', undefined, { color: '#123456' }, '', ''), 'add still requires the full payload');
assert.equal(planBrandMutation('admin', 'add', undefined, payload, '', '').status, 'active');
assert.equal(brandTracksStock(makkah), true);
assert.equal(brandTracksStock({ kind: 'product', hasInventory: false }), false);
assert.equal(brandTracksStock({ kind: 'service', hasInventory: true }), false, 'services never count stock');

console.log('✓ brand-knowledge');
