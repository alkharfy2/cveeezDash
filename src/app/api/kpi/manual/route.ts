import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { manualSchema } from '@/lib/kpi/manual';
import { workingDays } from '@/lib/kpi/cycle';
import { requireStatementAdmin, statementSelection, statementError } from '@/lib/kpi/server/statement-api';
import { saveManual } from '@/lib/kpi/server/manual-writes';
import { invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
import { z } from 'zod';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const viewer = await requireStatementAdmin(req);
  if (viewer instanceof NextResponse) {
    return viewer;
  }
  try {
    const body = await req.json();
    const { cycle, uid } = statementSelection(body);
    const values = manualSchema.parse(body.values);
    const reason = z.string().trim().max(1000).optional().parse(body.reason);
    if ((values.approvedLeaveDays ?? 0) > workingDays(cycle)) {
      throw new RangeError('أيام الإجازة المقبولة أكتر من أيام شغل الدورة');
    }
    await saveManual(getAdminDb(), { cycle, uid }, values, viewer.uid, FieldValue.serverTimestamp(), reason);
    invalidateStatementCycle();
    return NextResponse.json({ ok: true });
  }
  catch (error) {
    return statementError(error);
  }
}
