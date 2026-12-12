import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { runSlaSweep } from '@/lib/attendance/sla';

// كنس تأخير الرد: تنبيه للموظف بعد المدة الأولى، وتصعيد + تسجيل مخالفة بعد التانية.
// يتجدول كل دقيقة–دقيقتين من cron-job.org بترويسة `Authorization: Bearer <CRON_SECRET>`.
// الدالة بتخرج بدري من غير أي قراءة Firestore لو النظام مقفول، أو مفيش شيفت شغال،
// أو محدش على الشيفت مسجّل حضور — فاللفّة خارج مواعيد الشغل بتكون شبه مجانية.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    return NextResponse.json({ ok: true, ...(await runSlaSweep()) });
  } catch (err) {
    console.error('[sla-violations] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
