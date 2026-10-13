import assert from 'node:assert/strict';
import { applyTemplate, brandAttributesSchema, defaultBrandAttributes, validateValues, validateVariant, variantKey, variantOptions, variantImage, liveAttributes, type BrandAttributes } from '../orders/attributes';

// A grocery brand: info «الشركة» (choice), batch «تاريخ الصلاحية» (expiry) + «رقم التشغيلة», units piece/kg.
const grocery: BrandAttributes = brandAttributesSchema.parse({
  version: 3, expiryAlertDays: 10,
  units: [{ id: 'piece', label: 'قطعة' }, { id: 'kg', label: 'كيلو', decimals: true }],
  attributes: [
    { id: 'company', label: 'الشركة', role: 'info', type: 'choice', options: ['جهينة', 'دومتي'], required: true },
    { id: 'pack', label: 'العبوة', role: 'variant', type: 'choice' },
    { id: 'exp', label: 'تاريخ الصلاحية', role: 'batch', type: 'date', expiry: true, required: true },
    { id: 'lot', label: 'رقم التشغيلة', role: 'batch', type: 'text' },
    { id: 'old', label: 'قديمة', role: 'info', type: 'text', archived: true },
  ],
});
// Template rules
const bad = (patch: object) => brandAttributesSchema.safeParse({ ...grocery, ...patch }).success;
assert.equal(bad({ attributes: [...grocery.attributes, { id: 'exp2', label: 'صلاحية 2', role: 'batch', type: 'date', expiry: true }] }), false, 'one expiry only');
assert.equal(bad({ attributes: [{ id: 'x', label: 'لون', role: 'variant', type: 'date' }] }), false, 'variant is a choice');
assert.equal(bad({ attributes: [{ id: 'x', label: 'خامة', role: 'info', type: 'choice' }] }), false, 'info choice needs options');
assert.equal(bad({ attributes: [{ id: 'x', label: 'أ', role: 'info', type: 'text' }, { id: 'y', label: 'أ', role: 'info', type: 'text' }] }), false, 'unique labels');
assert.equal(bad({ units: [] }), false, 'at least one unit');
assert.equal(bad({ attributes: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: id, role: 'variant', type: 'choice' })) }), false, 'variant cap');
assert.equal(bad({ attributes: [{ id: 'Bad Id', label: 'x', role: 'info', type: 'text' }] }), false, 'slug ids');

// Item fields fit the template; archived values survive, unknown keys drop.
const fitted = applyTemplate(grocery, { unit: 'kg', info: { company: 'جهينة', old: 'محفوظ', junk: 'x' }, variants: { pack: ['نص كيلو', ' نص كيلو', 'كيلو'], junk: ['x'] } });
assert.deepEqual(fitted.info, { old: 'محفوظ', company: 'جهينة' });
assert.deepEqual(fitted.variants, { pack: ['نص كيلو', 'كيلو'] });
assert.throws(() => applyTemplate(grocery, { unit: 'kg', info: {} }), /الشركة/, 'required info');
assert.throws(() => applyTemplate(grocery, { unit: 'kg', info: { company: 'المراعي' } }), /الشركة/, 'choice outside options');
assert.throws(() => applyTemplate(grocery, { unit: 'litre', info: { company: 'جهينة' } }), /وحدة/);

// A bag leaves «المقاس» empty: only the colour is asked for.
const fashion = defaultBrandAttributes();
const bag = { variants: { color: ['أسود'] }, variantImages: { color: { 'أسود': 'https://img/black.jpg' } } };
assert.deepEqual(validateVariant(fashion, bag, { color: 'أسود', size: '' }), { color: 'أسود' });
assert.throws(() => validateVariant(fashion, bag, { color: 'أسود', size: 'M' }), /مواصفات/);
assert.throws(() => validateVariant(fashion, bag, {}), /اللون/);
assert.equal(variantImage(fashion, bag, { color: 'أسود' }), 'https://img/black.jpg');
assert.deepEqual(variantOptions(fashion, { size: 'M', color: 'أحمر' }), [{ label: 'اللون', value: 'أحمر' }, { label: 'المقاس', value: 'M' }]);
assert.equal(variantKey({ size: 'M', color: 'أحمر' }), variantKey({ color: 'أحمر', size: 'M', extra: '' }), 'order-independent, empty ignored');
assert.notEqual(variantKey({ a: 'b&c=d' }), variantKey({ a: 'b', c: 'd' }), 'separators escaped');

// Batch values: required only on restock; dates validated.
const batch = liveAttributes(grocery, 'batch');
assert.throws(() => validateValues(batch, {}, true), /تاريخ الصلاحية/);
assert.deepEqual(validateValues(batch, {}, false), {});
assert.throws(() => validateValues(batch, { exp: '2026-02-30' }, true), /تاريخ غير صحيح/);
assert.deepEqual(validateValues(batch, { exp: '2026-12-01', lot: ' L7 ' }, true), { exp: '2026-12-01', lot: 'L7' });
console.log('✓ brand item templates: rules, item fitting, optional variants, variant photos, batch values');
