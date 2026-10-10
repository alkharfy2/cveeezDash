import { assertCycleWritable } from './cycle-store';
import { isMissingIndexError } from '../../firestore-errors';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { assessmentSchema, assessmentReadUid, type AssessmentInput, type Assessment } from '../assessments';
import { cycleBounds } from '../cycle';
import { evidenceTime } from '../provenance';

export const ASSESSMENT_READ_CAP = 500;
function attemptQuery(db: Firestore, input: Pick<AssessmentInput, 'uid' | 'type' | 'cycleKey' | 'courseId'>) {
  let query = db.collection('staff_assessments').where('uid', '==', input.uid).where('type', '==', input.type).where('cycleKey', '==', input.cycleKey);
  if (input.type === 'course') query = query.where('courseId', '==', input.courseId);
  return query.orderBy('attempt', 'desc').limit(1);
}
export async function prepareAssessment(tx: Transaction, db: Firestore, input: AssessmentInput, gradedBy: string, gradedAt: unknown) {
  const values = assessmentSchema.parse(input);
  await assertCycleWritable(tx, db, values.cycleKey);
  // A stream head locks even the first (empty-query) attempt against concurrent saves.
  // It is mutable numbering metadata only; attempt documents remain append-only.
  const key = encodeURIComponent(JSON.stringify([values.uid, values.type, values.cycleKey, values.courseId ?? null]));
  const head = db.collection('staff_assessment_heads').doc(key);
  const [previous, sequence] = await Promise.all([tx.get(attemptQuery(db, values)), tx.get(head)]);
  const attempt = Math.max(previous.docs[0]?.data().attempt ?? 0, sequence.data()?.attempt ?? 0) + 1;
  const row = { ...values, attempt, gradedBy, gradedAt };
  return { ref: db.collection('staff_assessments').doc(), head, row };
}
export function appendAssessment(tx: Transaction, prepared: Awaited<ReturnType<typeof prepareAssessment>>) {
  tx.set(prepared.head, { attempt: prepared.row.attempt });
  tx.create(prepared.ref, prepared.row);
}
export async function createAssessment(db: Firestore, input: AssessmentInput, by: string, at: unknown) {
  return db.runTransaction(async tx => {
    const user = await tx.get(db.collection('users').doc(input.uid));
    if (user.data()?.role !== 'moderator') throw new RangeError('الموظفة غير موجودة');
    // Course results are scored from course_results; record them from the courses page (it appends the attempt too).
    if (input.type === 'course') throw new RangeError('نتيجة الكورس بتتسجل من صفحة الكورسات عشان تتحسب في الكشف');
    const prepared = await prepareAssessment(tx, db, input, by, at);
    appendAssessment(tx, prepared);
    tx.create(db.collection('audit_log').doc(), { action: 'staff_assessment.create', actorUid: by, targetCollection: 'staff_assessments', targetId: prepared.ref.id, after: prepared.row, at });
    return { id: prepared.ref.id, attempt: prepared.row.attempt };
  });
}
export async function readAssessments(db: Firestore, viewer: { role: string; uid: string }, cycleKey: string, requestedUid?: string) {
  cycleBounds(cycleKey);
  const uid = assessmentReadUid(viewer, requestedUid);
  let query = db.collection('staff_assessments').where('cycleKey', '==', cycleKey);
  if (uid !== undefined) query = query.where('uid', '==', uid);
  const results = await query.orderBy('gradedAt', 'desc').limit(ASSESSMENT_READ_CAP + 1).get();
  if (results.docs.length > ASSESSMENT_READ_CAP) throw new RangeError('سجل الدورة تجاوز 500 تقييم؛ اختاري موظفة واحدة');
  return results.docs.map(doc => {
    const row = doc.data() as Assessment;
    return { ...row, id: doc.id, gradedAt: evidenceTime(row.gradedAt) };
  });
}
export async function readLatestAssessments(db: Firestore, cycleKey: string, uid: string): Promise<Assessment[]> {
  // Exactly three queries per employee, each reads at most one attempt. Never
  // truncate a cycle's history and accidentally select an older attempt.
  const pages = await Promise.all((['english', 'typing', 'platforms'] as const).map(type => attemptQuery(db, { uid, type, cycleKey }).get()))
    .catch(error => { if (!isMissingIndexError(error)) throw error; console.warn('[staff_assessments] index not deployed yet — manual values only'); return []; });
  return pages.flatMap(page => page.docs.map(doc => ({ ...doc.data(), id: doc.id } as Assessment)));
}
