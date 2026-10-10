import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { dictionarySchema, KPI_DICTIONARY, FALLBACK_POLICY_ID } from '../dictionary';
import { cycleBounds, cycleKeyFor } from '../cycle';
import { assertCycleWritable } from './cycle-store';
import { isMissingIndexError } from '../../firestore-errors';

export const policyVersionSchema = z.object({ effectiveFrom: z.string(), dictionary: dictionarySchema,
  reason: z.string().trim().min(1).max(1000), confirmCurrent: z.boolean().optional() }).strict();
export async function effectivePolicy(db: Firestore, cycle: string) {
  cycleBounds(cycle);
  const result = await db.collection('kpi_policy').where('effectiveFrom', '<=', cycle)
    .orderBy('effectiveFrom', 'desc').orderBy('createdAt', 'desc').limit(1).get()
    .catch(error => { if (!isMissingIndexError(error)) throw error; console.warn('[kpi_policy] index not deployed yet — using the in-code dictionary'); return null; });
  const doc = result?.docs[0];
  return doc ? { id: doc.id, dictionary: dictionarySchema.parse(doc.data().dictionary) }
    : { id: FALLBACK_POLICY_ID, dictionary: KPI_DICTIONARY };
}
export async function listPolicyVersions(db: Firestore) {
  const result = await db.collection('kpi_policy').orderBy('effectiveFrom', 'desc').orderBy('createdAt', 'desc').limit(50).get()
    .catch(error => { if (!isMissingIndexError(error)) throw error; return null; });
  return result ? result.docs.map(d => ({ id: d.id, ...d.data() })) : [];
}
export async function createPolicyVersion(db: Firestore, raw: unknown, by: string, now = new Date()) {
  const { confirmCurrent, ...input } = policyVersionSchema.parse(raw);
  cycleBounds(input.effectiveFrom);
  const current = cycleKeyFor(now.getTime());
  if (input.effectiveFrom < current) throw new RangeError('لا يمكن تغيير سياسة دورة سابقة');
  if (input.effectiveFrom === current && !confirmCurrent) throw new RangeError('أكدي تطبيق السياسة على الدورة الحالية المفتوحة');
  const ref = db.collection('kpi_policy').doc();
  await db.runTransaction(async tx => {
    await assertCycleWritable(tx, db, input.effectiveFrom);
    tx.create(ref, { ...input, createdBy: by, createdAt: now });
    tx.create(db.collection('audit_log').doc(), { action: 'kpi_policy.create', actorUid: by, targetId: ref.id, reason: input.reason, at: now });
  });
  return { id: ref.id };
}
