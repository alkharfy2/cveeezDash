export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { getCandidate } from '@/lib/academy/guard';
import type { StoredQuestion } from '@/lib/academy/exam';

// POST { questionId, choiceIndex } — save one answer (server-authoritative, resume-safe).
export async function POST(request: Request) {
  const c = await getCandidate();
  if (!c) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const questionId = String(body?.questionId || '');
  const choiceIndex = Number(body?.choiceIndex);
  if (!questionId || !Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex > 3) {
    return NextResponse.json({ error: 'bad_answer' }, { status: 400 });
  }

  const db = getAdminDb();
  const ref = db.collection('academy_exams').doc(`${c.uid}_stage1`);
  const snap = await ref.get();
  if (!snap.exists || (snap.data() || {}).status !== 'in_progress') {
    return NextResponse.json({ error: 'no_active_attempt' }, { status: 409 });
  }
  const stored = ((snap.data() || {}).questions || []) as StoredQuestion[];
  if (!stored.some((q) => q.id === questionId)) {
    return NextResponse.json({ error: 'unknown_question' }, { status: 400 });
  }

  await ref.update({ [`answers.${questionId}`]: choiceIndex });
  return NextResponse.json({ ok: true });
}
