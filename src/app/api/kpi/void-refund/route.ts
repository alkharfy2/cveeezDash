import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { voidRefund } from '@/lib/kpi/server/refunds';
import { statementError } from '@/lib/kpi/server/statement-api';
import { invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const actor = await requireCapability(req, 'kpi.refund');
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'admin') return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  try {
    const result = await voidRefund(getAdminDb(), await req.json(), actor);
    invalidateStatementCycle();
    return NextResponse.json(result);
  } catch (error) {
    return statementError(error);
  }
}
