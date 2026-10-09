import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { statementSources, invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
import { statementSelection, statementError } from '@/lib/kpi/server/statement-api';
import { approveStatement } from '@/lib/kpi/server/approve-statement';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const owner = await requireCapability(req, 'kpi.statement.approve');
  if (owner instanceof NextResponse) return owner;
  if (owner.role !== 'admin') return NextResponse.json({ error: 'Owner only' }, { status: 403 });
  try {
    const { cycle, uid } = statementSelection(await req.json());
    invalidateStatementCycle();
    const snapshot = JSON.parse(JSON.stringify(await statementSources(cycle, uid)));
    const db = getAdminDb();
    const versionId = db.collection('payroll_statements').doc().id;
    const result = await approveStatement(db, { cycleKey: cycle, uid, versionId }, owner, snapshot);
    invalidateStatementCycle();
    return NextResponse.json(result);
  } catch (error) { return statementError(error); }
}
