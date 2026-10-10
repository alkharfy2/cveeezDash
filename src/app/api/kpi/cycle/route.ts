import { assessmentManager } from '@/lib/kpi/assessments';
import { can } from '@/lib/access/capabilities';
import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { cycleReport } from '@/lib/kpi/server/cycle-report';
import { cycleBounds, cycleKeyFor } from '@/lib/kpi/cycle';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(req: Request) {
  const viewer = await requireCapability(req, ['kpi.viewOwn', 'kpi.viewTeam']);
  if (viewer instanceof NextResponse) {
    return viewer;
  }
  const params = new URL(req.url).searchParams;
  const cycle = params.get('cycle') ?? cycleKeyFor(Date.now());
  try {
    cycleBounds(cycle);
  }
  catch {
    return NextResponse.json({ error: 'Invalid cycle' }, { status: 400 });
  }
  const uid = params.get('uid') ?? undefined;
  if (uid && !(assessmentManager(viewer) && can(viewer.access ?? viewer, 'kpi.viewTeam')) && uid !== viewer.uid) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  try {
    return NextResponse.json(await cycleReport(cycle, viewer, uid));
  }
  catch (e) {
    console.error('[kpi-cycle]', e);
    return NextResponse.json({ error: 'Unable to load KPI cycle' }, { status: 500 });
  }
}

