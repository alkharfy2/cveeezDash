import { NextResponse } from 'next/server';
import { statementSources, loadStatementCycle } from '@/lib/kpi/server/scorecard-sources';
import { requireStatementAdmin, statementSelection, statementError } from '@/lib/kpi/server/statement-api';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(req: Request) {
  const viewer = await requireStatementAdmin(req);
  if (viewer instanceof NextResponse) {
    return viewer;
  }
  try {
    const params = new URL(req.url).searchParams;
    const cycle = params.get('cycle') ?? '2026-10';
    const uid = params.get('uid');
    if (uid) {
      const selection = statementSelection({ cycle, uid });
      return NextResponse.json(await statementSources(selection.cycle, selection.uid));
    }
    statementSelection({ cycle, uid: viewer.uid });
    const shared = await loadStatementCycle(cycle);
    const statements = await Promise.all(shared.users.docs.map(d => statementSources(cycle, d.id, shared)));
    return NextResponse.json({ cycle, statements, moderators: shared.users.docs.map(d => ({ uid: d.id, name: d.data().name ?? d.id, payrollPolicyVersion: d.data().payrollPolicyVersion ?? null })) });
  }
  catch (error) {
    return statementError(error);
  }
}
