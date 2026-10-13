import assert from 'node:assert/strict';
import { catalogItemSchema, normalizeCatalogItem, validateDiscountCap, validateCatalogSelection } from '../orders/catalog';
import { defaultBrandAttributes } from '../orders/attributes';
const model = { id: 'shirt', ...catalogItemSchema.parse({ name: 'قميص', kind: 'product', price: 100, maxDiscount: 10, variants: { color: ['أبيض'], size: ['M'] } }) };
const item = { catalogItemId: 'shirt', qty: 2, unitPrice: 100, variant: { color: 'أبيض', size: 'M' } };
assert.equal(validateDiscountCap([item], [model], 20), 20);
assert.throws(() => validateDiscountCap([item], [model], 20.01), /الخصم/);
assert.throws(() => validateDiscountCap([{ qty: 1 }], [model], 0), /الكتالوج/);
validateCatalogSelection([item], [model], 10);
assert.throws(() => validateCatalogSelection([{ ...item, unitPrice: 90 }], [model], 0), /سعر/);
assert.throws(() => validateCatalogSelection([{ ...item, variant: { color: 'أحمر', size: 'M' } }], [model], 0), /اللون/);
assert.throws(() => validateCatalogSelection([{ ...item, variant: { color: 'أبيض' } }], [model], 0), /المقاس/);
assert.throws(() => validateCatalogSelection([item], [{ ...model, archivedAt: 'now' }], 0), /غير متاح/);
assert.equal(catalogItemSchema.safeParse({ ...model, maxDiscount: 101 }).success, false);
// Units: a whole-number unit refuses 1.5, a kilo item accepts it.
assert.throws(() => validateCatalogSelection([{ ...item, qty: 1.5 }], [model], 0), /كسور/);
const cheese = { id: 'cheese', ...catalogItemSchema.parse({ name: 'جبنة', kind: 'product', price: 200, maxDiscount: 0, unit: 'kg' }) };
validateCatalogSelection([{ catalogItemId: 'cheese', qty: 1.5, unitPrice: 200 }], [cheese], 0, defaultBrandAttributes());
assert.throws(() => validateCatalogSelection([{ catalogItemId: 'cheese', qty: 1.0005, unitPrice: 200 }], [cheese], 0), /3 أرقام/);
// Items saved before the template keep their colours/sizes as variants.
assert.deepEqual(normalizeCatalogItem({ colors: ['أحمر'], sizes: [] }).variants, { color: ['أحمر'] });
console.log('✓ catalog prices, template variants, units, archived items and discount caps');
