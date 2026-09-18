import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireStaff } from '@/lib/api-auth';
import { DEFAULT_WEIGHTS, SCORE_CRITERIA, mergeWeights } from '@/lib/quality/score-model';

/** GET/PUT /api/quality/settings — criterion weights (admin writes, staff reads). */
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  const snap = await getAdminDb().collection('conversation_score_settings').doc('config').get();
  return NextResponse.json({ weights: mergeWeights(snap.data()), defaults: DEFAULT_WEIGHTS });
}

export async function PUT(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });
  const body = await request.json().catch(() => ({}));
  const next: Record<string, number> = {};
  for (const k of [...SCORE_CRITERIA, 'outcome'] as const) {
    const v = Number(body?.[k]);
    if (!Number.isFinite(v) || v < 0 || v > 10) return NextResponse.json({ error: `وزن ${k} لازم يكون رقم بين 0 و10` }, { status: 400 });
    next[k] = v;
  }
  await getAdminDb().collection('conversation_score_settings').doc('config').set({ ...next, updatedAt: new Date(), updatedBy: op.uid }, { merge: true });
  // Weights apply to conversations scored from now on; historic totals keep the
  // weights they were scored with (stored on each doc) — no silent rewrites.
  return NextResponse.json({ ok: true, weights: mergeWeights(next) });
}
