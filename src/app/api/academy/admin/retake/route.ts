export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import type { AcademyUser } from '@/lib/types/academy';

const MANAGER_ROLES = ['admin', 'moderator_manager', 'team_leader'];

// POST { candidateId, toStage } — grant a retake: reset the candidate to re-attempt a stage.
// Clears the Stage-3 exam battery (and the theory attempt if toStage===1).
export async function POST(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.includes(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const candidateId = String(body?.candidateId || '');
  const toStage = body?.toStage === 1 ? 1 : body?.toStage === 2 ? 2 : 3;
  if (!candidateId) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const db = getAdminDb();
  const ref = db.collection('academy_users').doc(candidateId);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const u = snap.data() as AcademyUser;
  if (u.promotedUserUid) return NextResponse.json({ error: 'already_activated' }, { status: 409 });

  await ref.update({
    status: 'in_progress',
    currentStage: toStage,
    retakeAllowed: true,
    retakeApprovedBy: op.uid,
    examOutcome: FieldValue.delete(),
  });
  // A retake needs a FRESH attempt doc at the same id, so the previous attempt is MOVED into
  // academy_attempts_archive (copy + clear in one atomic batch) instead of being deleted —
  // owner rule (Oct 2026): no exam attempt is ever lost.
  const moveToArchive = async (collection: string, docId: string, kind: string) => {
    const src = db.collection(collection).doc(docId);
    const prev = await src.get();
    if (!prev.exists) return;
    const batch = db.batch();
    batch.set(db.collection('academy_attempts_archive').doc(), {
      candidateId, kind, sourceCollection: collection, sourceId: docId,
      archivedAt: FieldValue.serverTimestamp(), archivedBy: op.uid, data: prev.data(),
    });
    batch.delete(src);
    await batch.commit();
  };
  // Fresh Stage-3 battery.
  await moveToArchive('academy_exam_session', candidateId, 'stage3_session');
  // Fresh theory attempt if retaking from stage 1.
  if (toStage === 1) await moveToArchive('academy_exams', `${candidateId}_stage1`, 'stage1_exam');

  await db.collection('academy_audit').add({
    action: 'retake', candidateId, by: op.uid, byName: op.name,
    at: FieldValue.serverTimestamp(), meta: { toStage },
  });
  return NextResponse.json({ ok: true, toStage });
}
