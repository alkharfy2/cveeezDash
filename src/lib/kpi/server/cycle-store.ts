import type { Firestore, Transaction, DocumentData } from 'firebase-admin/firestore';
import { cycleBounds, TEAM_READ_CAP } from '../cycle';

export type CycleState = 'open' | 'closing' | 'closed';
export async function assertCycleWritable(tx: Transaction, db: Firestore, cycle: string) {
  cycleBounds(cycle);
  const row = await tx.get(db.collection('kpi_cycle').doc(cycle));
  if (row.data()?.state === 'closed' || row.data()?.state === 'closing')
    throw new RangeError('الدورة مقفولة أو جارٍ قفلها؛ أعيدي فتحها بسبب مسجل قبل تعديل المدخلات أو التقييمات');
}
export async function readCycle(db: Firestore, cycle: string) {
  cycleBounds(cycle);
  const row = await db.collection('kpi_cycle').doc(cycle).get();
  return row.data() ?? { state: 'open' as CycleState };
}
export async function closedCycleVersion(db: Firestore, cycle: string): Promise<DocumentData | null> {
  const state = await readCycle(db, cycle);
  if (state.state !== 'closed') return null;
  const version = await db.collection('kpi_cycle').doc(cycle).collection('versions').doc(state.versionId).get();
  if (!version.exists) throw new RangeError('نسخة الدورة المقفولة غير موجودة');
  const employees = await version.ref.collection('employees').limit(TEAM_READ_CAP + 1).get();
  if (employees.docs.length > TEAM_READ_CAP) throw new RangeError('نسخة الدورة تجاوزت ' + TEAM_READ_CAP + ' موظفة');
  const data = version.data()!;
  const rows = employees.docs.map(d => d.data());
  return { ...data, saleLines: [...(data.unattributedSaleLines ?? []), ...rows.flatMap(r => r.statement.sales ?? [])], statements: rows.map(r => r.statement), performanceSources: rows.filter(r => r.performanceSource).map(r => r.performanceSource),
    team: rows.filter(r => r.teamMember).map(r => r.teamMember), report: { ...data.report, moderators: rows.filter(r => r.reportModerator).map(r => r.reportModerator) } };
}
// Preparation runs after closing becomes visible, so manual/assessment writes are fenced.
// Failures reopen only this operation's fence; successful versions are append-only.
export async function closeCycle(db: Firestore, cycle: string, by: string, prepare: () => Promise<DocumentData>, now = new Date()) {
  if (now.getTime() < cycleBounds(cycle).endMs) throw new RangeError('قفل الدورة متاح بعد انتهاء الدورة فقط');
  const root = db.collection('kpi_cycle').doc(cycle);
  const version = root.collection('versions').doc();
  await db.runTransaction(async tx => {
    await assertCycleWritable(tx, db, cycle);
    tx.set(root, { state: 'closing', closingId: version.id, closingBy: by, closingAt: now }, { merge: true });
  });
  try {
    const snapshot = JSON.parse(JSON.stringify(await prepare()));
    if (!Array.isArray(snapshot.statements) || snapshot.statements.length > TEAM_READ_CAP) throw new RangeError('حد القفل ' + TEAM_READ_CAP + ' موظفة');
    const employees = snapshot.statements.map((statement: DocumentData) => ({ statement,
      performanceSource: snapshot.performanceSources.find((r: DocumentData) => r.uid === statement.uid) ?? null,
      teamMember: snapshot.team.find((r: DocumentData) => r.uid === statement.uid) ?? null,
      reportModerator: snapshot.report.moderators.find((r: DocumentData) => r.uid === statement.uid) ?? null }));
    const metadata = { moderators: snapshot.moderators, report: { ...snapshot.report, moderators: [] }, policyVersionId: snapshot.policyVersionId ?? null, unattributedSaleLines: (snapshot.saleLines ?? []).filter((line: DocumentData) => !snapshot.statements.some((s: DocumentData) => s.uid === line.uid)) };
    const sizes = [metadata, ...employees].map(row => Buffer.byteLength(JSON.stringify(row)));
    if (sizes.some(size => size > 900_000)) throw new RangeError('تفاصيل الموظفة أكبر من حد نسخة القفل؛ راجعي حجم المدخلات');
    if (sizes.reduce((sum, size) => sum + size, 0) > 8_000_000) throw new RangeError('نسخة الدورة أكبر من حد معاملة القفل');
    await db.runTransaction(async tx => {
      const state = (await tx.get(root)).data();
      if (state?.state !== 'closing' || state.closingId !== version.id) throw new RangeError('تغيرت حالة الدورة؛ أعيدي المحاولة');
      tx.create(version, { ...metadata, cycle, closedBy: by, closedAt: now });
      for (const row of employees) tx.create(version.collection('employees').doc(row.statement.uid), row);
      tx.set(root, { state: 'closed', versionId: version.id, closedBy: by, closedAt: now }, { merge: true });
      tx.create(db.collection('audit_log').doc(), { action: 'kpi_cycle.close', actorUid: by, cycle, versionId: version.id, at: now });
    });
    return { versionId: version.id };
  } catch (error) {
    await db.runTransaction(async tx => {
      const state = (await tx.get(root)).data();
      if (state?.state === 'closing' && state.closingId === version.id) {
        tx.set(root, { state: 'open' }, { merge: true });
        tx.create(db.collection('audit_log').doc(), { action: 'kpi_cycle.close_failed', actorUid: by, cycle, at: new Date() });
      }
    });
    throw error;
  }
}
export async function reopenCycle(db: Firestore, cycle: string, by: string, reason: string, now = new Date()) {
  cycleBounds(cycle);
  if (!reason.trim() || reason.length > 1000) throw new RangeError('سبب إعادة فتح الدورة مطلوب');
  const root = db.collection('kpi_cycle').doc(cycle);
  await db.runTransaction(async tx => {
    const before = (await tx.get(root)).data();
    if (before?.state !== 'closed' && before?.state !== 'closing') throw new RangeError('الدورة مفتوحة بالفعل');
    tx.set(root, { state: 'open', reopenedBy: by, reopenedAt: now, reopenReason: reason.trim() }, { merge: true });
    tx.create(db.collection('audit_log').doc(), { action: 'kpi_cycle.reopen', actorUid: by, cycle, before, reason: reason.trim(), at: now });
  });
}
