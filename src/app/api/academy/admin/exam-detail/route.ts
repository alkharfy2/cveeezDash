export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import type { ExamGradedEntry } from '@/lib/types/academy';

const MANAGER_ROLES = ['admin', 'moderator_manager', 'team_leader'];

// GET ?userId= — the candidate's Stage-3 exam detail so the manager doesn't certify blind.
// Managers ARE allowed to see scores/verdicts (they are the final authority).
export async function GET(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.includes(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const userId = new URL(request.url).searchParams.get('userId') || '';
  if (!userId) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const snap = await getAdminDb().collection('academy_exam_session').doc(userId).get();
  if (!snap.exists) return NextResponse.json({ started: false, conversations: [] });

  const s = snap.data() as { status?: string; aiOutcome?: string; aiDetail?: unknown; gradedResults?: ExamGradedEntry[] };
  return NextResponse.json({
    started: true,
    status: s.status || '',
    aiOutcome: s.aiOutcome || null,
    aiDetail: s.aiDetail || null,
    conversations: (s.gradedResults || []).map((r) => ({
      label: r.label, verdict: r.verdict, weightedScore: r.weightedScore,
      hardFailCount: r.hardFailCount, reachedClose: r.reachedClose, graderError: r.graderError,
      correction: r.correction,
    })),
  });
}
