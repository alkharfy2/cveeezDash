import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { assessmentHandlers } from '@/lib/kpi/server/assessment-api';
import { requireStatementAdmin } from '@/lib/kpi/server/statement-api';
import { invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
function assessmentError(error: unknown) {
  if (error instanceof z.ZodError || error instanceof SyntaxError) return NextResponse.json({ error: 'بيانات التقييم غير صحيحة؛ راجعي النوع والدرجة والدقة ونسخة المحتوى' }, { status: 400 });
  if (error instanceof RangeError) return NextResponse.json({ error: error.message === 'Invalid cycle' ? 'الدورة غير صحيحة' : error.message }, { status: 400 });
  console.error('[kpi assessments]', error);
  return NextResponse.json({ error: 'تعذر تحميل أو تسجيل التقييم؛ حاولي مرة أخرى' }, { status: 500 });
}
export const { GET, POST } = assessmentHandlers({ viewer: requireStaff, admin: requireStatementAdmin, db: getAdminDb, invalidate: invalidateStatementCycle, error: assessmentError });
