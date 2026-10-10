import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { saleReviewSchema, saveSaleReview } from '@/lib/kpi/server/sale-reviews';
import { statementSources, invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
import { statementError } from '@/lib/kpi/server/statement-api';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const owner = await requireCapability(req, 'kpi.statement.approve');
  if (owner instanceof NextResponse) return owner;
  if (owner.role !== 'admin') return NextResponse.json({ error: 'للأدمن فقط' }, { status: 403 });
  try {
    const input = saleReviewSchema.parse(await req.json());
    invalidateStatementCycle();
    const statement = await statementSources(input.cycleKey, input.uid);
    const result = await saveSaleReview(getAdminDb(), input, owner, statement.sales, statement.saleReviewRevision, statement.closed);
    invalidateStatementCycle();
    return NextResponse.json(result);
  } catch (error) { return statementError(error); }
}
