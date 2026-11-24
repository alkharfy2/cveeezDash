import { z } from 'zod';
import { Timestamp, type Firestore, type DocumentData } from 'firebase-admin/firestore';
import type { Operator } from '../../api-auth';
import { voidPayrollEntryFields, isLivePayrollEntry } from '../../payroll';
import { usesPolicy4 } from '../policy';
import { cycleBounds, TEAM_READ_CAP, TEAM_MONEY_CAP } from '../cycle';
import { assertSalesReviewed } from '../statement-money';
import { transactionSaleReviews, applyStatementSaleReviews } from './sale-reviews';
import { documentId } from './refunds';

export const approvalSchema = z.object({ cycleKey: z.string(), uid: documentId, versionId: documentId });
export function payrollLines(p: DocumentData) {
  if (p.missing?.length || typeof p.finalSalary !== 'number') throw new RangeError('Incomplete statement');
  const lines: Record<string, number> = {
    base_salary: p.base,
    commission: p.commission,
    rating_adjustment: p.ratingBonus,
    time_deduction: -Math.round(p.timeDeductionDays * p.dayValue * 100) / 100,
    absence_deduction: -Math.round(p.absenceDeductionDays * p.dayValue * 100) / 100,
    refund_after_payroll: -(p.afterPayrollRefunds ?? 0),
    commission_carry: -(p.commissionDeficit ?? 0),
    unrecovered_carry: -(p.unrecoveredCarry ?? 0),
    previous_unrecovered: -(p.previousUnrecoveredCarry ?? 0),
  };
  if (Object.values(lines).some(n => !Number.isFinite(n))) throw new RangeError('Invalid payroll amounts');
  return lines;
}
/** Both approval routes use this transaction. A supplied snapshot is computed by the server only. */
export async function approveStatement(db: Firestore, raw: unknown, owner: Operator, computed?: DocumentData, fresh?: DocumentData) {
  if (owner.role !== 'admin') throw new RangeError('Owner only');
  const { cycleKey, uid, versionId } = approvalSchema.parse(raw);
  cycleBounds(cycleKey);
  const root = db.collection('payroll_statements').doc(cycleKey + '__' + uid);
  const version = root.collection('versions').doc(versionId);
  return db.runTransaction(async tx => {
    const cycleRef = db.collection('kpi_cycle').doc(cycleKey);
    const cycle = (await tx.get(cycleRef)).data();
    if (cycle?.state === 'closing') throw new RangeError('جارٍ قفل الدورة؛ انتظري انتهاء القفل قبل الاعتماد');
    const closed = cycle?.state === 'closed';
    // Read the exact frozen employee snapshot under the transaction's cycle-state fence.
    const frozenVersion = closed ? cycleRef.collection('versions').doc(cycle!.versionId) : undefined;
    const frozenMetadata = frozenVersion ? (await tx.get(frozenVersion)).data() : undefined;
    const frozenPolicy = frozenMetadata?.moderators?.find((m: DocumentData) => m.uid === uid)?.payrollPolicyVersion;
    const frozen = frozenVersion ? (await tx.get(frozenVersion.collection('employees').doc(uid))).data()?.statement : undefined;
    if (closed && !frozen) throw new RangeError('الموظفة غير موجودة في نسخة الدورة المقفولة');
    const user = (await tx.get(db.collection('users').doc(uid))).data();
    if (closed ? frozenPolicy !== 4 : !user || !usesPolicy4(user, cycleKey)) throw new RangeError('User is not on policy 4 for this cycle');
    const current = (await tx.get(root)).data();
    const saved = (await tx.get(version)).data();
    const history = await tx.get(db.collection('payroll_statements').where('uid', '==', uid).where('approved', '==', true).limit(501));
    if (history.docs.length > 500) throw new RangeError('سجل الاعتماد تجاوز حد القراءة');
    if (history.docs.some(d => d.data().cycleKey > cycleKey)) throw new RangeError('A later cycle is approved; earlier carry is locked');
    if (saved?.approved === true) {
      if (current?.approvedVersionId !== versionId) throw new RangeError('Superseded version');
      return { ok: true, versionId, preview: false, missing: [], alreadyApproved: true };
    }
    if (!computed && !saved) throw new RangeError('Statement version not found');
    let snapshot = closed ? frozen : computed ?? saved?.snapshot;
    if (!snapshot || snapshot.cycle !== cycleKey || snapshot.uid !== uid) throw new RangeError('Statement version not found or mismatched');
    if (!closed && fresh && JSON.stringify([snapshot.payroll, snapshot.sales, snapshot.refundRows, snapshot.previousApprovedVersionId, snapshot.kpi, snapshot.inputs, snapshot.policyVersionId]) !== JSON.stringify([fresh.payroll, fresh.sales, fresh.refundRows, fresh.previousApprovedVersionId, fresh.kpi, fresh.inputs, fresh.policyVersionId])) {
      throw new RangeError('Statement evidence changed; regenerate statement');
    }
    if (closed && snapshot.payrollInput) {
      const employees = await tx.get(frozenVersion!.collection('employees').limit(TEAM_READ_CAP + 1));
      if (employees.docs.length > TEAM_READ_CAP) throw new RangeError('نسخة الدورة تجاوزت حد الفريق');
      const teamLines = [...(frozenMetadata?.unattributedSaleLines ?? []), ...employees.docs.flatMap(d => d.data().statement?.sales ?? [])];
      snapshot = { ...applyStatementSaleReviews(snapshot, teamLines, await transactionSaleReviews(tx, db, cycleKey)), saleReviewRevision: cycle?.saleReviewRevision ?? 0 };
    } else if (!closed && snapshot.payrollInput && (snapshot.saleReviewRevision ?? 0) !== (cycle?.saleReviewRevision ?? 0)) {
      throw new RangeError('قرارات المبيعات اتغيرت؛ أعيدي إنشاء الكشف قبل الاعتماد');
    }
    assertSalesReviewed(snapshot.sales ?? []);
    const cycleRefunds = closed ? { docs: [] } : await tx.get(db.collection('refunds').where('appliesToCycle', '==', cycleKey).limit(TEAM_MONEY_CAP + 1));
    if (cycleRefunds.docs.length > TEAM_MONEY_CAP) throw new RangeError('الاستردادات تجاوزت حد القراءة');
    const activeRefunds = cycleRefunds.docs.map(d => ({ id: d.id, ...d.data() })).filter((r: DocumentData) => r.voided !== true && r.closerUid === uid);
    if (!closed && JSON.stringify(activeRefunds) !== JSON.stringify(snapshot.refundRows ?? [])) throw new RangeError('Refund evidence changed; regenerate statement');
    const previous = history.docs.map(d => d.data()).filter(d => d.cycleKey < cycleKey).sort((a, b) => b.cycleKey.localeCompare(a.cycleKey))[0];
    if (!closed && (snapshot.previousApprovedVersionId ?? null) !== (previous?.approvedVersionId ?? null)) throw new RangeError('Previous carry changed; regenerate statement');
    const lines = payrollLines(snapshot.payroll);
    const entries = await tx.get(db.collection('payroll_entries').where('userId', '==', uid).limit(TEAM_MONEY_CAP + 1));
    if (entries.docs.length > TEAM_MONEY_CAP) throw new RangeError('قيود المرتب تجاوزت حد القراءة');
    const now = Timestamp.now();
    const prefix = 'v4_' + cycleKey + '_' + uid + '_';
    for (const entry of entries.docs) {
      const data = entry.data();
      if (!entry.id.startsWith(prefix) || data.source !== 'payroll_v4' || data.payrollPolicyVersion !== 4 || data.cycleKey !== cycleKey || !isLivePayrollEntry(data)) continue;
      const voided = { ...voidPayrollEntryFields(data, 'إعادة اعتماد', owner.uid), voidedAt: now };
      // Deterministic active IDs are reused. Preserve each replaced line as a voided,
      // immutable history document in the SAME transaction before replacing the active slot.
      tx.create(db.collection('payroll_entries').doc(prefix + 'history_' + versionId + '_' + entry.id.slice(prefix.length)), { ...data, ...voided, originalEntryId: entry.id });
      if (!(entry.id.slice(prefix.length) in lines)) tx.update(entry.ref, voided);
    }
    for (const [lineType, amount] of Object.entries(lines)) {
      // ق38: Oct 9–Nov 9 cycle maps to October's legacy monthKey, not approval date.
      tx.set(db.collection('payroll_entries').doc(prefix + lineType), {
        userId: uid, monthKey: cycleKey, cycleKey, type: amount >= 0 ? 'bonus' : 'penalty', lineType, amount,
        source: 'payroll_v4', payrollPolicyVersion: 4, versionId, voided: false,
        affectsSalary: !['commission_carry', 'unrecovered_carry'].includes(lineType),
        ...(lineType === 'base_salary' ? { approvedSalary: snapshot.payroll.finalSalary, approvedPayroll: snapshot.payroll } : {}),
        reason: 'اعتماد كشف السياسة 4: ' + lineType, createdBy: owner.uid, createdAt: now,
      });
    }
    const approval = { approved: true, approvedBy: owner.uid, approvedAt: now, snapshot };
    if (computed) tx.create(version, approval); else tx.update(version, approval);
    tx.set(root, { ...approval, uid, cycleKey, approvedVersionId: versionId });
    tx.create(db.collection('audit_log').doc(), { action: 'payroll_statement.approve', actorUid: owner.uid, targetCollection: 'payroll_statements', targetId: root.id, versionId, before: { versionId: current?.approvedVersionId ?? null }, after: { salary: snapshot.payroll.finalSalary }, at: now });
    return { ok: true, versionId, preview: false, missing: [], alreadyApproved: false };
  });
}
