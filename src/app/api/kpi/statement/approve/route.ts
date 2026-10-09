import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { approveStatement, approvalSchema } from '@/lib/kpi/server/approve-statement';
import { statementError } from '@/lib/kpi/server/statement-api';
import { invalidateStatementCycle, statementSources } from '@/lib/kpi/server/scorecard-sources';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const owner = await requireCapability(req, 'kpi.statement.approve');
  if (owner instanceof NextResponse) return owner;
  if (owner.role !== 'admin') return NextResponse.json({ error: 'Owner only' }, { status: 403 });
  try {
    const input = approvalSchema.parse(await req.json());
    invalidateStatementCycle();
    const fresh = JSON.parse(JSON.stringify(await statementSources(input.cycleKey, input.uid)));
    const result = await approveStatement(getAdminDb(), input, owner, undefined, fresh);
    invalidateStatementCycle();
    return NextResponse.json(result);
  } catch (error) { return statementError(error); }
}
