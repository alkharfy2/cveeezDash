export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getCandidate } from '@/lib/academy/guard';
import { buildStageOne, servedQuestions, type StoredQuestion } from '@/lib/academy/exam';

// POST — start (or resume) the candidate's stage-1 theory attempt.
export async function POST() {
  const c = await getCandidate();
  if (!c) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  if (c.currentStage !== 1) return NextResponse.json({ error: 'stage_not_available' }, { status: 403 });

  const db = getAdminDb();
  const ref = db.collection('academy_exams').doc(`${c.uid}_stage1`);
  const snap = await ref.get();

  if (snap.exists) {
    const d = snap.data() || {};
    if (d.status === 'submitted') {
      return NextResponse.json({ submitted: true, passed: !!d.passed, score: d.score ?? 0 });
    }
    const stored = (d.questions || []) as StoredQuestion[];
    return NextResponse.json({ questions: servedQuestions(stored), answers: d.answers || {} });
  }

  const stored = buildStageOne();
  await ref.set({
    userId: c.uid,
    stage: 1,
    status: 'in_progress',
    questions: stored,        // server-only (locked by firestore.rules)
    answers: {},
    startedAt: FieldValue.serverTimestamp(),
  });
  return NextResponse.json({ questions: servedQuestions(stored), answers: {} });
}
