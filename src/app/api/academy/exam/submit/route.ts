export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getCandidate } from '@/lib/academy/guard';
import { gradeStageOne, type StoredQuestion } from '@/lib/academy/exam';

// POST — grade the stage-1 attempt server-side, record the result, advance on pass.
export async function POST() {
  const c = await getCandidate();
  if (!c) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const db = getAdminDb();
  const ref = db.collection('academy_exams').doc(`${c.uid}_stage1`);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ error: 'no_active_attempt' }, { status: 409 });

  const d = snap.data() || {};
  if (d.status === 'submitted') {
    return NextResponse.json({
      submitted: true, passed: !!d.passed, score: d.score ?? 0, correct: d.correct ?? 0, total: d.total ?? 0,
    });
  }

  const stored = (d.questions || []) as StoredQuestion[];
  const answers = (d.answers || {}) as Record<string, number>;
  const result = gradeStageOne(stored, answers);

  await ref.update({
    status: 'submitted',
    submittedAt: FieldValue.serverTimestamp(),
    score: result.score,
    correct: result.correct,
    total: result.total,
    passed: result.passed,
  });

  // Immutable result record (server-only write).
  await db.collection('academy_results').add({
    userId: c.uid,
    stage: 1,
    score: result.score,
    correct: result.correct,
    total: result.total,
    passed: result.passed,
    gradedBy: { model: 'auto-mcq', version: '1' },
    gradedAt: FieldValue.serverTimestamp(),
  });

  // Advance to stage 2 on pass (stages 2/3 not built yet — gated in their routes).
  if (result.passed) {
    await db.collection('academy_users').doc(c.uid).update({ currentStage: 2 });
  }

  return NextResponse.json({ submitted: true, ...result });
}
