export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { getCandidate } from '@/lib/academy/guard';
import { STAGE3_MIN_BATTERY } from '@/lib/academy/thresholds';
import type { ExamGradedEntry } from '@/lib/types/academy';

// GET — the candidate's own Stage-3 progress. Summative: NO scores / pass-fail during or after;
// only per-conversation corrections (once finalized) + an "awaiting manager review" state.
export async function GET() {
  const c = await getCandidate();
  if (!c) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const snap = await getAdminDb().collection('academy_exam_session').doc(c.uid).get();
  if (!snap.exists) return NextResponse.json({ started: false, status: c.status });

  const s = snap.data() as { status: string; gradedResults?: ExamGradedEntry[] };
  const graded = s.gradedResults || [];
  const finalized = s.status === 'finalized';

  return NextResponse.json({
    started: true,
    status: c.status,                       // authoritative pass/fail only after the manager resolves
    finalized,
    awaitingReview: finalized && c.status !== 'passed' && c.status !== 'failed',
    gradedCount: graded.length,
    minBattery: STAGE3_MIN_BATTERY,
    // corrections only (NO verdict/score) — the manager's decision is the only pass/fail signal.
    corrections: finalized
      ? graded.map((r) => ({ label: r.label, correction: r.correction }))
      : [],
  });
}
