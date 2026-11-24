import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Timestamp, type DocumentData, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { cycleBounds, TEAM_MONEY_CAP } from '../cycle';
import { saleKey, reviewedSaleLines, collectedSaleLines, type SaleLine, type SaleReview } from '../statement-money';
import { scorecard } from '../scorecard';
import { payrollV4, type PayrollV4Input } from '../../payroll-v4';
import type { Operator } from '../../api-auth';
import { documentId } from './refunds';

export const saleReviewSchema = z.object({ cycleKey: z.string(), uid: documentId, kind: z.enum(['task', 'order']), id: documentId,
  decision: z.enum(['include', 'exclude']), note: z.string().trim().max(1000).default('') }).strict();
export const saleReviewId = (cycleKey: string, line: { uid: string; kind: string; id: string }) => createHash('sha256').update(JSON.stringify([cycleKey, line.uid, line.kind, line.id])).digest('hex');
export async function transactionSaleReviews(tx: Transaction, db: Firestore, cycleKey: string) {
  const rows = await tx.get(db.collection('kpi_sale_reviews').where('cycleKey', '==', cycleKey).limit(TEAM_MONEY_CAP + 1));
  if (rows.docs.length > TEAM_MONEY_CAP) throw new RangeError('مراجعات المبيعات تجاوزت حد القراءة');
  return rows.docs.map(d => d.data() as SaleReview);
}
export async function readSaleReviewState(db: Firestore, cycleKey: string) {
  return db.runTransaction(async tx => {
    const state = (await tx.get(db.collection('kpi_cycle').doc(cycleKey))).data();
    return { reviews: await transactionSaleReviews(tx, db, cycleKey), revision: state?.saleReviewRevision ?? 0 };
  });
}
// The frozen payroll input preserves attendance, refunds, carries, ads and policy.
// Only confirmed sales and the resulting score/commission change during review.
export function applyStatementSaleReviews(statement: DocumentData, teamLines: SaleLine[], reviews: SaleReview[]): DocumentData {
  if (!statement.payrollInput || !Array.isArray(statement.sales)) return { ...statement, saleReviewUnavailable: true };
  const sales = reviewedSaleLines(statement.sales, reviews);
  const collected = collectedSaleLines(sales);
  const inputs = { ...statement.inputs, collected: collected - (statement.payrollInput.refunds ?? 0) };
  const kpi = scorecard(inputs, statement.policyDictionary);
  const payrollInput: PayrollV4Input = { ...statement.payrollInput, collected, totalCollected: collectedSaleLines(reviewedSaleLines(teamLines, reviews)), score: kpi.score };
  return { ...statement, sales, inputs, kpi, payrollInput, payroll: payrollV4(payrollInput, statement.policyDictionary.ratingThresholds), saleReviewUnavailable: false };
}
export async function saveSaleReview(db: Firestore, raw: unknown, owner: Operator, liveLines: SaleLine[] = [], expectedRevision = 0, expectedClosed = false) {
  if (owner.role !== 'admin') throw new RangeError('للأدمن فقط');
  const input = saleReviewSchema.parse(raw);
  cycleBounds(input.cycleKey);
  return db.runTransaction(async tx => {
    const cycleRef = db.collection('kpi_cycle').doc(input.cycleKey);
    const state = (await tx.get(cycleRef)).data();
    if (state?.state === 'closing') throw new RangeError('جارٍ قفل الدورة؛ انتظري انتهاء القفل قبل مراجعة المبيعات');
    const statement = (await tx.get(db.collection('payroll_statements').doc(input.cycleKey + '__' + input.uid))).data();
    if (statement?.approved) throw new RangeError('الكشف معتمد؛ لا يمكن تغيير قرار المبيعات بعد الاعتماد');
    let lines = liveLines;
    if (state?.state === 'closed') {
      const frozen = (await tx.get(cycleRef.collection('versions').doc(state.versionId).collection('employees').doc(input.uid))).data()?.statement;
      if (!frozen?.payrollInput) throw new RangeError('النسخة القديمة لا تحتوي أساس مراجعة المبيعات؛ أعيدي فتح الدورة واحفظي نسخة جديدة');
      lines = frozen.sales ?? [];
    } else if (expectedClosed || (state?.saleReviewRevision ?? 0) !== expectedRevision) throw new RangeError('قرارات المبيعات اتغيرت؛ أعيدي تحميل الكشف');
    const line = lines.find(l => saleKey(l) === saleKey(input));
    if (!line || !(line.flags ?? []).length) throw new RangeError('البيعة غير موجودة في كشف الموظفة أو ليست مشكوكًا فيها');
    const ref = db.collection('kpi_sale_reviews').doc(saleReviewId(input.cycleKey, input));
    const before = (await tx.get(ref)).data();
    const entry = { decision: input.decision, note: input.note, decidedBy: owner.uid, decidedAt: Timestamp.now() };
    tx.set(ref, { ...input, ...entry, history: [...(before?.history ?? []), entry] });
    tx.set(cycleRef, { saleReviewRevision: (state?.saleReviewRevision ?? 0) + 1 }, { merge: true });
    return { ok: true };
  });
}
