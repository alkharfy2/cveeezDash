import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireStatementAdmin, statementError } from '@/lib/kpi/server/statement-api';
import { closeCycle, reopenCycle, readCycle } from '@/lib/kpi/server/cycle-store';
import { invalidateStatementCycle, loadStatementCycle, statementSources } from '@/lib/kpi/server/scorecard-sources';
import { loadPerformanceSources } from '@/lib/kpi/server/performance-sources';
import { teamPerformance } from '@/lib/kpi/performance';
import { cycleReport } from '@/lib/kpi/server/cycle-report';
export const runtime = 'nodejs';
const schema = z.object({ cycle: z.string(), action: z.enum(['close', 'reopen']), reason: z.string().max(1000).optional() }).strict();
export async function GET(req: Request) {
  const viewer = await requireCapability(req, 'kpi.statement');
  if (viewer instanceof NextResponse) return viewer;
  if (!['admin', 'team_leader', 'moderator_manager', 'designer_manager'].includes(viewer.role)) return NextResponse.json({ error: 'غير مسموح' }, { status: 403 });
  try { return NextResponse.json(await readCycle(getAdminDb(), new URL(req.url).searchParams.get('cycle') ?? '2026-10')); }
  catch (error) { return statementError(error); }
}
export async function POST(req: Request) {
  const viewer = await requireStatementAdmin(req);
  if (viewer instanceof NextResponse) return viewer;
  try {
    const { cycle, action, reason } = schema.parse(await req.json());
    const db = getAdminDb();
    if (action === 'reopen') await reopenCycle(db, cycle, viewer.uid, reason ?? '');
    else await closeCycle(db, cycle, viewer.uid, async () => {
      invalidateStatementCycle();
      const shared = await loadStatementCycle(cycle);
      const statements = await Promise.all(shared.users.docs.map(d => statementSources(cycle, d.id, shared)));
      const performanceSources = await loadPerformanceSources(cycle);
      const team = teamPerformance(cycle, performanceSources);
      return { saleLines: shared.allSales, statements: statements.map(s => ({ ...s, rank: team.find(m => m.uid === s.uid)?.rank ?? null })),
        moderators: shared.users.docs.map(d => ({ uid: d.id, name: d.data().name ?? d.id, payrollPolicyVersion: d.data().payrollPolicyVersion ?? null })),
        // The frozen statement already holds every sale line; reading a closed cycle takes them from there.
        performanceSources: performanceSources.map(({ sales: _sales, ...source }) => source),
        team, report: await cycleReport(cycle, { uid: viewer.uid, role: 'admin' }), policyVersionId: shared.policy.id };
    });
    invalidateStatementCycle();
    return NextResponse.json({ ok: true, ...await readCycle(db, cycle) });
  } catch (error) { return statementError(error); }
}
