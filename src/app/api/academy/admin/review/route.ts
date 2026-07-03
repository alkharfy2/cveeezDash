export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import type { ReviewItem } from '@/lib/types/academy';

const MANAGER_ROLES = ['admin', 'moderator_manager', 'team_leader'];

// GET — list Stage-3 review items (the manager is the FINAL certification authority, spec H6).
export async function GET(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.includes(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const db = getAdminDb();
  const snap = await db.collection('academy_review').orderBy('at', 'desc').limit(200).get();

  const userIds = [...new Set(snap.docs.map((d) => (d.data() as ReviewItem).userId))];
  const nameById = new Map<string, string>();
  await Promise.all(userIds.map(async (uid) => {
    const u = await db.collection('academy_users').doc(uid).get();
    if (u.exists) nameById.set(uid, (u.data() as { name?: string }).name || uid);
  }));

  const items = snap.docs.map((d) => {
    const r = d.data() as ReviewItem;
    return {
      id: d.id, userId: r.userId, name: nameById.get(r.userId) || r.userId,
      reason: r.reason, aiVerdict: r.aiVerdict, aiOutcomeDetail: r.aiOutcomeDetail || null,
      resolved: !!r.resolved, humanVerdict: r.humanVerdict || null, reviewedByName: r.reviewedByName || null,
    };
  });
  return NextResponse.json({ items });
}

// POST { reviewId, humanVerdict } — resolve. THE ONLY place academy_users.status becomes passed/failed.
export async function POST(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.includes(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const reviewId = String(body?.reviewId || '');
  const humanVerdict = body?.humanVerdict === 'pass' ? 'pass' : body?.humanVerdict === 'fail' ? 'fail' : '';
  if (!reviewId || !humanVerdict) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const db = getAdminDb();
  const reviewRef = db.collection('academy_review').doc(reviewId);

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(reviewRef);
    if (!snap.exists) return { error: 'not_found' as const };
    const r = snap.data() as ReviewItem;
    if (r.resolved) return { error: 'already_resolved' as const };
    tx.update(reviewRef, {
      resolved: true, humanVerdict, reviewedBy: op.uid, reviewedByName: op.name,
      resolvedAt: FieldValue.serverTimestamp(),
    });
    tx.update(db.collection('academy_users').doc(r.userId), {
      status: humanVerdict === 'pass' ? 'passed' : 'failed',
      ...(humanVerdict === 'fail' ? { retakeAllowed: false } : {}),
    });
    return { ok: true as const, userId: r.userId };
  });

  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.error === 'not_found' ? 404 : 409 });
  }

  await db.collection('academy_audit').add({
    action: 'review_resolve', candidateId: result.userId, by: op.uid, byName: op.name,
    at: FieldValue.serverTimestamp(), meta: { reviewId, humanVerdict },
  });
  return NextResponse.json({ ok: true });
}
