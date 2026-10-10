import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireStatementAdmin, statementError } from '@/lib/kpi/server/statement-api';
import { createPolicyVersion, listPolicyVersions } from '@/lib/kpi/server/policy-store';
import { invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
export const runtime = 'nodejs';
export async function GET(req: Request) {
  const viewer = await requireCapability(req, 'kpi.statement');
  if (viewer instanceof NextResponse) return viewer;
  if (!['admin', 'team_leader', 'moderator_manager', 'designer_manager'].includes(viewer.role)) return NextResponse.json({ error: 'غير مسموح' }, { status: 403 });
  try { return NextResponse.json({ versions: await listPolicyVersions(getAdminDb()) }); }
  catch (error) { return statementError(error); }
}
export async function POST(req: Request) {
  const viewer = await requireStatementAdmin(req);
  if (viewer instanceof NextResponse) return viewer;
  try {
    const result = await createPolicyVersion(getAdminDb(), await req.json(), viewer.uid);
    invalidateStatementCycle();
    return NextResponse.json(result);
  } catch (error) { return statementError(error); }
}
