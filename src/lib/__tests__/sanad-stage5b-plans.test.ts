import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { NextRequest } from 'next/server';
import { SupplyMemory } from './sanad-supply-memory';
import { stage5bPlansCases } from './sanad-stage5b-plans-cases';
import { loadStage5bRoute } from './stage5b-route-fixture';
import * as plansConfig from '../sanad/plans/config';
import { readSanadPlansWithStatus } from '../sanad/plans/config';
import * as tracks from '../sanad/tracks';
import { returningBuyerEligible } from '../sanad/plans/returning';

/** The errors an admin reads when «باقات سند» refuses a save. */
async function plansRouteErrors() {
  const { db } = new SupplyMemory();
  const { POST } = loadStage5bRoute('src/app/api/sanad/plans/route.ts', {
    '@/lib/api-auth': { requireOperator: async () => ({ uid: 'synthetic-admin', role: 'admin' }) },
    '@/lib/access/capabilities': { can: () => true },
    '@/lib/firebase-admin': { getAdminDb: () => db },
    '@/lib/sanad/plans/config': plansConfig, '@/lib/sanad/tracks': tracks,
    '@/lib/sanad/gateway/actions': { GatewayActionError: class extends Error {} },
  }, {}, () => ({}));
  const save = async (config: unknown) => {
    const response = await POST(new NextRequest('http://localhost/api/sanad/plans', { method: 'POST', body: JSON.stringify({ action: 'save', config }) }));
    return { status: response.status, body: await response.json() };
  };
  const base = structuredClone(plansConfig.DEFAULT_SANAD_PLANS);
  const cash = { id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: 'حوّل {amount} على 01000000000' };
  const insta = { id: 'instapay', labelAr: 'إنستاباي', textAr: 'حوّل {amount} على test@instapay' };
  for (const [paymentMethods, expected] of [
    [[cash, { ...insta, textAr: 'حوّل على test@instapay' }], ['نص طريقة الدفع «إنستاباي» لازم يكون فيه {amount} عشان السعر يتكتب مكانها']],
    [[{ ...cash, textAr: '{amount}' }], ['نص طريقة الدفع «فودافون كاش» لازم يكون من 10 لـ 600 حرف']],
    [[cash, { ...insta, textAr: '{amount}'.padEnd(601, 'x') }], ['نص طريقة الدفع «إنستاباي» لازم يكون من 10 لـ 600 حرف']],
    [[cash, { ...insta, labelAr: ' ' }], ['اسم طريقة الدفع رقم 2 لازم يكون من 1 لـ 40 حرف']],
    [[{ ...cash, labelAr: 'x'.repeat(41) }], [`اسم طريقة الدفع «${'x'.repeat(40)}» لازم يكون من 1 لـ 40 حرف`]],
    [[cash, insta, { ...cash, labelAr: 'رقم تاني' }], ['كل نوع دفع بيتضاف مرة واحدة بس؛ المتكرر: «فودافون كاش» و«رقم تاني»']],
    [[{ ...cash, id: 'Plan cannot be deleted' }], ['نوع طريقة الدفع «فودافون كاش» مش من الأنواع المتاحة']],
    [[null], ['نوع طريقة الدفع رقم 1 مش من الأنواع المتاحة']],
    [null, ['طرق الدفع لازم تكون 4 بالكتير']],
  ] as const) {
    const result = await save({ ...base, paymentMethods });
    assert.equal(result.status, 400); assert.deepEqual(result.body.errors, expected);
  }
  const five = await save({ ...base, paymentMethods: [cash, insta, { ...cash, id: 'card' }, { ...cash, id: 'bank' }, { ...cash, id: 'bank' }] });
  assert(five.body.errors.includes('طرق الدفع لازم تكون 4 بالكتير'));
  assert.deepEqual((await save({ ...base, plans: base.plans.map((p, i) => i ? p : { ...p, priceEgp: 0 }), paymentMethods: [cash] })).body.errors,
    ['سعر "سند مهندسين – 30 يوم" لازم يكون رقم صحيح من 1 لـ 100000 أو فاضي'], 'the other fields keep their own messages');
  assert.equal((await db.doc('sanad_config/plans').get()).exists, false, 'a refused save writes nothing');
  const saved = await save({ ...base, paymentMethods: [insta, cash] });
  assert.equal(saved.status, 200); assert.deepEqual(saved.body.config.paymentMethods, [insta, cash]);
}
async function main() {
  await plansRouteErrors();
  const memory = new SupplyMemory();
  const seed = await readSanadPlansWithStatus(memory.db);
  assert.equal(seed.valid, true); assert.equal(seed.defaultsUsed, true);
  assert(seed.config.plans.some(p => p.active));
  await stage5bPlansCases(memory.db);
  let evidence: Record<string, unknown> = { sanad: { activationId: 'earlier-paid', planId: 'sanad_eng_30d' },
    packageId: 'sanad_eng_30d', paymentStatus: 'paid', currency: 'EGP', finalAmount: 990, createdAt: { toMillis: () => 100 } };
  const query = { where: () => query, get: async () => ({ docs: [{ data: () => evidence }] }) };
  const db = { collection: () => query } as unknown as Firestore;
  assert.equal(await returningBuyerEligible(db, undefined, 'synthetic-conversation', 200), true, 'earlier stored Sanad sale qualifies without a subscription');
  assert.equal(await returningBuyerEligible(db, undefined, 'synthetic-conversation', 100), false, 'the same sale is not an earlier purchase');
  const original = evidence;
  for (const patch of [{ sanad: null }, { paymentStatus: 'pending' }, { finalAmount: 0 }, { packageId: 'cv-only' }]) {
    evidence = { ...original, ...patch };
    assert.equal(await returningBuyerEligible(db, undefined, 'synthetic-conversation', 200), false);
  }
  evidence = original;
  assert.equal(await returningBuyerEligible(db, undefined, 'synthetic-conversation', 200, undefined, 'earlier-paid'), false,
    'the activation being completed cannot qualify itself');
  console.log('PASS stage5b plans, paid sale eligibility and recovery');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
