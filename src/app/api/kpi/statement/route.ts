import { closedCycleVersion } from '@/lib/kpi/server/cycle-store';
import { requireCapability } from '@/lib/api-auth';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
import { NextResponse } from 'next/server';
import { statementSources, loadStatementCycle } from '@/lib/kpi/server/scorecard-sources';
import { statementSelection, statementError } from '@/lib/kpi/server/statement-api';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(req: Request) {
  const viewer = await requireCapability(req, 'kpi.statement');
  if (viewer instanceof NextResponse) {
    return viewer;
  }
  if (!['admin', 'team_leader', 'moderator_manager', 'designer_manager'].includes(viewer.role)) return NextResponse.json({ error: 'غير مسموح' }, { status: 403 });
  try {
    const params = new URL(req.url).searchParams;
    const cycle = params.get('cycle') ?? '2026-10';
    const uid = params.get('uid');
    if (uid) {
      const selection = statementSelection({ cycle, uid });
      return NextResponse.json(await statementSources(selection.cycle, selection.uid));
    }
    statementSelection({ cycle, uid: viewer.uid });
    const frozen = await closedCycleVersion(getAdminDb(), cycle);
    if (frozen) return NextResponse.json({ cycle, statements: frozen.statements.map((s: Record<string, unknown>) => ({ ...s, closed: true, preview: false })), moderators: frozen.moderators });
    const shared = await loadStatementCycle(cycle);
    const statements = await Promise.all(shared.users.docs.map(d => statementSources(cycle, d.id, shared)));
    return NextResponse.json({ cycle, statements, moderators: shared.users.docs.map(d => ({ uid: d.id, name: d.data().name ?? d.id, payrollPolicyVersion: d.data().payrollPolicyVersion ?? null, isActive: d.data().isActive !== false })) });
  }
  catch (error) {
    return statementError(error);
  }
}

// A draft is reviewable evidence only. This endpoint never writes payroll_entries.
export async function POST(req: Request) {
  const viewer = await requireCapability(req, 'kpi.statement');
  if (viewer instanceof NextResponse) return viewer;
  if (viewer.role !== 'admin') return NextResponse.json({ error: 'للأدمن فقط' }, { status: 403 });
  try {
    const { cycle, uid } = statementSelection(await req.json());
    invalidateStatementCycle();
    const snapshot = JSON.parse(JSON.stringify(await statementSources(cycle, uid)));
    const db = getAdminDb();
    const ref = db.collection('payroll_statements').doc(cycle + '__' + uid).collection('versions').doc();
    await ref.create({ snapshot, approved: false, createdBy: viewer.uid, createdAt: Timestamp.now() });
    return NextResponse.json({ versionId: ref.id, snapshot });
  } catch (error) { return statementError(error); }
}
