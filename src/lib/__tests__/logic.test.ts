import assert from 'node:assert/strict';
import { answersSnapshot, orderSchema } from '../orders/logic';
import { aggregateDashboard, aggregateServiceMix, dashboardMonths } from '../orders/dashboard';
const order = orderSchema.parse({ brandId: 'makkah-store', customer: { name: 'عميل', phone: '010' }, items: [{ name: 'صنف', qty: 1, unitPrice: 100, catalogItemId: 'a' }], formVersion: 2, customAnswers: { note: 'الإجابة' } });
const form = { version: 2, questions: [{ id: 'note', label: 'السؤال القديم', type: 'text' as const, required: true }] };
const snapshot = answersSnapshot(order, form);
form.questions[0].label = 'السؤال الجديد';
assert.ok(snapshot.some(a => a.label === 'السؤال القديم' && a.value === 'الإجابة'));
assert.equal(answersSnapshot(order, { ...form, version: 3 }).some(a => a.label === 'السؤال الجديد'), false);
assert.equal(order.items?.[0].catalogItemId, 'a');
const bounds = dashboardMonths(new Date('2026-10-15T12:00:00Z'));
assert.equal(bounds.start.toISOString(), '2026-08-31T21:00:00.000Z');
assert.equal(bounds.current.toISOString(), '2026-09-30T21:00:00.000Z');
assert.equal(bounds.end.toISOString(), '2026-10-31T22:00:00.000Z');
const metrics = aggregateDashboard([
  { createdAt: '2026-10-02', closerUid: 'a', closerName: 'أ', total: 100, collectedVerified: 30, deposit: 50, payments: [{ amount: 30, verifiedAt: '2026-10-03' }, { amount: 40 }], items: [{ name: 'صنف', qty: 1, unitPrice: 100 }] },
  { createdAt: '2026-07-02', total: 90, payments: [{ amount: 15, verifiedAt: '2026-10-04' }], status: 'returned', returned: { at: '2026-10-05' } }
], bounds.current, bounds.end);
assert.equal(metrics.orders, 1);
assert.equal(metrics.collected, 45);
assert.equal(metrics.deposits, 50);
assert.equal(metrics.returns, 1);
assert.equal(metrics.moderators[0].value, 100);
const ats = { type: 'سيرة ذاتية (ATS)', language: 'عربي' }, linkedin = { type: 'تحسين بروفايل لينكدإن', language: 'عربي' };
const mix = aggregateServiceMix([
  { createdAt: new Date('2026-10-02T10:00:00Z'), status: 'done', financialPaid: 250, services: [ats] },
  { createdAt: new Date('2026-10-05T10:00:00Z'), status: 'new', financialPaid: 125, services: [ats] },
  { createdAt: new Date('2026-10-06T10:00:00Z'), status: 'done', financialPaid: 500, services: [linkedin, ats] }, // a bundle is one row, money once
  { createdAt: new Date('2026-10-07T10:00:00Z'), status: 'cancelled', financialPaid: 250, services: [ats] }, // cancelled → out
  { createdAt: new Date('2026-09-20T10:00:00Z'), status: 'done', financialPaid: 250, services: [ats] }, // previous month → out
], bounds.current, bounds.end);
assert.deepEqual(mix.map(r => [r.name, r.count, r.paid]), [
  ['سيرة ذاتية (ATS) — عربي', 2, 375],
  ['تحسين بروفايل لينكدإن + سيرة ذاتية (ATS) — عربي', 1, 500],
]);
console.log('✓ immutable form snapshot and Cairo month metrics with old-order verified payments; task package mix');
