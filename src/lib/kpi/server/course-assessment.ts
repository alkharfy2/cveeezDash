import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { cycleKeyFor } from '../cycle';
import { prepareAssessment, appendAssessment } from './assessment-store';

export async function recordCourseResult(tx: Transaction, db: Firestore, input: { uid: string; courseId: string; passed: boolean; score?: number }, contentVersion: string, by: string, at: Date) {
  const prepared = await prepareAssessment(tx, db, { uid: input.uid, type: 'course', cycleKey: cycleKeyFor(at.getTime()), courseId: input.courseId, contentVersion, score: input.score ?? (input.passed ? 100 : 0), details: { passed: input.passed, scoreProvided: input.score !== undefined }, source: 'manual' }, by, at);
  tx.set(db.collection('course_results').doc(input.courseId + '__' + input.uid), { courseId: input.courseId, uid: input.uid, passed: input.passed, ...(input.score === undefined ? {} : { score: input.score }), decidedBy: by, decidedAt: at });
  appendAssessment(tx, prepared);
  tx.create(db.collection('audit_log').doc(), { action: 'staff_assessment.create', actorUid: by, targetCollection: 'staff_assessments', targetId: prepared.ref.id, after: prepared.row, at });
}
