import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { createClientErrorLimiter, sanitizeClientErrorReport } from '@/lib/errors/client-error-report';

const allowReport = createClientErrorLimiter();

export async function POST(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  const body: unknown = await request.json().catch(() => null);
  const report = sanitizeClientErrorReport(body);
  if (!report) {
    return NextResponse.json({ error: 'بيانات تقرير الخطأ غير صالحة' }, { status: 400 });
  }
  if (!allowReport(op.uid, report.path, report.message)) {
    return NextResponse.json({ ok: true, dropped: true });
  }

  try {
    await getAdminDb().collection('client_errors').add({
      uid: op.uid,
      name: op.name ?? null,
      role: op.role,
      message: report.message,
      errName: report.name,
      stack: report.stack,
      componentStack: report.componentStack,
      path: report.path,
      chunk: report.chunk,
      userAgent: (request.headers.get('user-agent') || '').slice(0, 300),
      createdAt: FieldValue.serverTimestamp(),
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[client-errors] report failed', error);
    return NextResponse.json({ error: 'تعذّر تسجيل الخطأ' }, { status: 503 });
  }
}
