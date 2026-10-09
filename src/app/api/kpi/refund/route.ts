import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { recordRefund } from '@/lib/kpi/server/refunds';
import { statementError } from '@/lib/kpi/server/statement-api';
import { invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const actor = await requireCapability(req, 'kpi.refund');
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'admin') return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  try {
    const result = await recordRefund(getAdminDb(), await req.json(), actor);
    invalidateStatementCycle();
    return NextResponse.json(result);
  } catch (error) {
    return statementError(error);
  }
}

export async function GET(req: Request) {
  const actor = await requireCapability(req, 'kpi.refund');
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'admin') return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  try {
    const params = new URL(req.url).searchParams;
    const { documentId } = await import('@/lib/kpi/server/refunds');
    const targetId = documentId.parse(params.get('targetId'));
    const targetType = params.get('targetType');
    if (targetType !== 'task' && targetType !== 'order') throw new RangeError('Invalid target type');
    const refunds = await getAdminDb().collection('refunds').where('targetId', '==', targetId).where('targetType', '==', targetType).get();
    return NextResponse.json({ refunds: refunds.docs.map(d => ({ id: d.id, ...d.data(), at: d.data().at.toDate().toISOString() })) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return statementError(error); }
}
