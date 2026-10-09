import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireStatementAdmin, statementSelection, statementError } from '@/lib/kpi/server/statement-api';
export async function POST(req: Request) {
  const viewer = await requireStatementAdmin(req);
  if (viewer instanceof NextResponse) {
    return viewer;
  }
  try {
    const body = await req.json();
    if (typeof body.reason !== 'string' || !body.reason.trim()) throw new RangeError('Reason required');
    const { uid } = statementSelection({ cycle: '2026-10', uid: body.uid });
    if (typeof body.enabled !== 'boolean') {
      throw new RangeError('Invalid policy');
    }
    const db = getAdminDb();
    const ref = db.collection('users').doc(uid);
    await db.runTransaction(async tx => {
      const prev = await tx.get(ref);
      if (!prev.exists) {
        throw new RangeError('User not found');
      }
      tx.update(ref, { payrollPolicyVersion: body.enabled ? 4 : null, payrollPolicyEffectiveFrom: body.enabled ? '2026-10' : null });
      tx.create(db.collection('audit_log').doc(), { action: 'user.payroll_policy', reason: body.reason.trim(), actorId: viewer.uid, actorName: viewer.name, timestamp: FieldValue.serverTimestamp(), actorUid: viewer.uid, targetCollection: 'users', targetId: uid, before: { payrollPolicyVersion: prev.data()?.payrollPolicyVersion ?? null }, after: { payrollPolicyVersion: body.enabled ? 4 : null }, at: FieldValue.serverTimestamp() });
    });
    return NextResponse.json({ ok: true });
  }
  catch (error) {
    return statementError(error);
  }
}
