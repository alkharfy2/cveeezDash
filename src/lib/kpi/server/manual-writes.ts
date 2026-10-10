import { assertCycleWritable } from './cycle-store';
import type { Firestore } from 'firebase-admin/firestore';
import { manualSchema, readManual, type ManualInput } from '../manual';

export async function saveManual(db: Firestore, selection: { cycle: string; uid: string }, input: ManualInput, by: string, at: unknown, reason?: string) {
  const values = Object.fromEntries(Object.entries(manualSchema.parse(input)).filter(([, value]) => value !== undefined));
  const { cycle, uid } = selection;
  const ref = db.collection('kpi_manual').doc(cycle + '__' + uid);
  return db.runTransaction(async tx => {
    await assertCycleWritable(tx, db, cycle);
    const user = await tx.get(db.collection('users').doc(uid));
    const previous = await tx.get(ref);
    if (user.data()?.role !== 'moderator') throw new RangeError('الموظفة غير موجودة');
    const before = previous.data() ?? {};
    const changes = Object.fromEntries(Object.entries(values).map(([field, after]) => [field, { before: before[field] ?? null, after }]));
    // Preserve legacy attribution before changing the document-level stamp.
    const legacy = Object.fromEntries(Object.entries(readManual(before)).filter(([field, value]) => value != null && !before.provenance?.[field]).map(([field]) => [field, { enteredBy: before.updatedBy ?? null, enteredAt: before.updatedAt ?? null }]));
    const provenance = { ...legacy, ...Object.fromEntries(Object.keys(values).map(field => [field, { enteredBy: by, enteredAt: at }])) };
    // Firestore treats an empty map as a replacement even with merge enabled.
    const patch = { ...values, ...(Object.keys(provenance).length ? { provenance } : {}), updatedBy: by, updatedAt: at };
    tx.set(ref, patch, { merge: true });
    tx.create(db.collection('kpi_manual_versions').doc(), { cycle, uid, changes, ...(reason ? { reason } : {}), by, at });
    tx.create(db.collection('audit_log').doc(), { action: 'kpi_manual.update', actorUid: by, targetCollection: 'kpi_manual', targetId: ref.id, before: previous.data() ?? null, after: { ...before, ...patch, provenance: { ...before.provenance, ...provenance } }, at });
  });
}
