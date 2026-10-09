import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { previousCairoDay, reconcileLedger } from '@/lib/money/server/reconcile';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get('authorization') !== 'Bearer ' + secret) {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    if (op.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  try {
    const date = request.nextUrl.searchParams.get('date') || previousCairoDay();
    return NextResponse.json(await reconcileLedger(getAdminDb(), date));
  } catch (error) {
    console.warn('[ledger-reconcile] failed', error);
    return NextResponse.json({ error: 'Reconciliation failed' }, { status: 500 });
  }
}
export const POST = GET;
