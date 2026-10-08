import { NextResponse } from 'next/server';
import { processKpi } from '@/lib/kpi/server/processor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 240;
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get('authorization') !== 'Bearer ' + process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    return NextResponse.json(await processKpi());
  }
  catch (e) {
    console.error('[kpi]', e);
    return NextResponse.json({ error: 'KPI processing failed; retry retained cursor' }, { status: 500 });
  }
}

