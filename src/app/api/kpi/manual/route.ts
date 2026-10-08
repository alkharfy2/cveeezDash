import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { manualSchema } from '@/lib/kpi/manual';
import { workingDays } from '@/lib/kpi/cycle';
import { requireStatementAdmin, statementSelection, statementError } from '@/lib/kpi/server/statement-api';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const viewer = await requireStatementAdmin(req);
  if (viewer instanceof NextResponse) {
    return viewer;
  }
  try {
    const body = await req.json();
    const { cycle, uid } = statementSelection(body);
    const values = manualSchema.parse(body.values);
    if ((values.approvedLeaveDays ?? 0) > workingDays(cycle)) {
      throw new RangeError('Leave exceeds cycle');
    }
    const db = getAdminDb();
    const ref = db.collection('kpi_manual').doc(cycle + '__' + uid);
    await db.runTransaction(async tx => {
      const user = await tx.get(db.collection('users').doc(uid));
      const previous = await tx.get(ref);
      if (user.data()?.role !== 'moderator') {
        throw new RangeError('Moderator not found');
      }
      tx.set(ref, { ...values, updatedBy: viewer.uid, updatedAt: FieldValue.serverTimestamp() });
      tx.create(db.collection('audit_log').doc(), { action: 'kpi_manual.update', actorUid: viewer.uid, targetCollection: 'kpi_manual', targetId: ref.id, before: previous.data() ?? null, after: values, at: FieldValue.serverTimestamp() });
    });
    return NextResponse.json({ ok: true });
  }
  catch (error) {
    return statementError(error);
  }
}
