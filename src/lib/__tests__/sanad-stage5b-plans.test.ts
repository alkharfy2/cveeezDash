import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { SupplyMemory } from './sanad-supply-memory';
import { stage5bPlansCases } from './sanad-stage5b-plans-cases';
import { readSanadPlansWithStatus } from '../sanad/plans/config';
import { returningBuyerEligible } from '../sanad/plans/returning';

async function main() {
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
