import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { statementSources } from '@/lib/kpi/server/scorecard-sources';
import { requireStatementAdmin, statementSelection, statementError } from '@/lib/kpi/server/statement-api';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const viewer = await requireStatementAdmin(req);
  if (viewer instanceof NextResponse) {
    return viewer;
  }
  try {
    const { cycle, uid } = statementSelection(await req.json());
    // Always recompute on the server; caller-supplied financial snapshots are never trusted.
    const snapshot = await statementSources(cycle, uid);
    const db = getAdminDb();
    const ref = db.collection('payroll_statements').doc(cycle + '__' + uid).collection('versions').doc();
    const batch = db.batch();
    batch.create(ref, { approvedBy: viewer.uid, approvedAt: FieldValue.serverTimestamp(), snapshot: JSON.parse(JSON.stringify(snapshot)) });
    batch.create(db.collection('audit_log').doc(), { action: 'payroll_statement.approve', actorUid: viewer.uid, targetCollection: 'payroll_statements', targetId: cycle + '__' + uid, versionId: ref.id, at: FieldValue.serverTimestamp() });
    await batch.commit();
    return NextResponse.json({ ok: true, versionId: ref.id, preview: true, missing: snapshot.payroll.missing });
  }
  catch (error) {
    return statementError(error);
  }
}
