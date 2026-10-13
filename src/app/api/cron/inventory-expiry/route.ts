import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Daily: bell + push to admins for stock whose expiry is inside the brand's alert window (staff only). */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get('authorization')?.trim() !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const { runInventoryExpiryAlerts } = await import('@/lib/orders/server/expiry-alerts');
    return NextResponse.json({ ok: true, ...(await runInventoryExpiryAlerts()) });
  } catch (e) {
    console.error('[cron/inventory-expiry] failed', e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
