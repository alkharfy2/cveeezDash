import { assessmentManager } from '../assessments';
import type { TeamMember } from '../performance';
import { NextResponse } from 'next/server';
import type { Operator } from '../../api-auth';
import { cycleBounds, cycleKeyFor } from '../cycle';
import { privatePerformance, teamPerformance, type PerformanceSource } from '../performance';
import { REPLY_TARGET_SEC } from '../rank';

export function createPerformanceHandler(deps: {
  authorize: (req: Request, capability: string) => Promise<Operator | NextResponse>;
  load: (cycle: string) => Promise<PerformanceSource[]>;
  frozen?: (cycle: string) => Promise<TeamMember[] | null>;
}, mode: 'me' | 'team') {
  return async (req: Request) => {
    const viewer = await deps.authorize(req, mode === 'me' ? 'kpi.viewOwn' : 'kpi.viewTeam');
    if (viewer instanceof NextResponse) return viewer;
    if (mode === 'team' && !assessmentManager(viewer)) return NextResponse.json({ error: 'غير مسموح' }, { status: 403 });
    const cycle = new URL(req.url).searchParams.get('cycle') ?? cycleKeyFor(Date.now());
    try { cycleBounds(cycle); }
    catch { return NextResponse.json({ error: 'Invalid cycle' }, { status: 400 }); }
    try {
      const team = await deps.frozen?.(cycle) ?? teamPerformance(cycle, await deps.load(cycle));
      const payload = mode === 'me' ? privatePerformance(cycle, viewer.uid, team) : { cycle, moderators: team, replyTargetSec: team[0]?.scorecard.rows[5].target ?? REPLY_TARGET_SEC };
      return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    catch (error) {
      if (error instanceof RangeError) return NextResponse.json({ error: 'Moderator not found' }, { status: 404 });
      console.error('[kpi-performance]', error);
      return NextResponse.json({ error: 'Unable to load performance' }, { status: 500 });
    }
  };
}
