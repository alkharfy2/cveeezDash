import { NextRequest, NextResponse } from 'next/server';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';

export const runtime = 'nodejs';
export const maxDuration = 300; // 5 minutes

interface VerificationResult {
  taskId: string;
  status: 'success' | 'failed' | 'skipped';
  message: string;
}

/**
 * API endpoint للتحقق الدوري من صور الدفع
 * ملاحظة: هذا endpoint يُستخدم للتحقق من صحة الخدمة
 * التحقق الفعلي يتم من خلال الصفحة الأمامية
 */
export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 5, windowMs: 60_000 });
  if (limited) return limited;

  try {
    // التحقق من التوكن السري (للأمان)
    const authHeader = request.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;
    
    // إذا كان هناك سر محدد، تحقق منه
    if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
      // السماح بالطلبات من نفس الدومين (للاختبار)
      const origin = request.headers.get('origin');
      const host = request.headers.get('host');
      if (!origin?.includes(host || '')) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
    }

    const body = await request.json().catch(() => ({}));
    const { taskIds = [] } = body;

    if (!taskIds || taskIds.length === 0) {
      return NextResponse.json({
        success: true,
        message: 'لم يتم تحديد مهام للتحقق. استخدم صفحة "عمليات دفع غير موثقة" للتحقق.',
        processed: 0,
        results: [],
      });
    }

    const results: VerificationResult[] = [];

    // معالجة كل مهمة
    for (const taskId of taskIds) {
      try {
        // TODO: هذا الـ endpoint لا يعمل بشكل صحيح حالياً
        // يرسل taskId لكن verify-payment يتوقع imageUrl/imageBase64
        // يحتاج إعادة تصميم لاستدعاء منطق التحقق مباشرة بدلاً من HTTP fetch
        results.push({
          taskId,
          status: 'skipped',
          message: 'التحقق الدوري غير مُفعل حالياً - استخدم صفحة التحقق اليدوي',
        });

      } catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : 'خطأ غير معروف';
        results.push({
          taskId,
          status: 'failed',
          message: errorMessage,
        });
      }
    }

    return NextResponse.json({
      success: true,
      message: `تم معالجة ${results.length} مهمة`,
      processed: results.length,
      results,
    });

  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'حدث خطأ أثناء التحقق الدوري';
    console.error('Batch verification error:', error);
    return NextResponse.json(
      { 
        success: false,
        error: errorMessage,
      },
      { status: 500 }
    );
  }
}

// GET للتحقق من حالة الخدمة
export async function GET() {
  return NextResponse.json({
    status: 'active',
    endpoint: '/api/verify-payments-batch',
    description: 'خدمة التحقق الدوري من صور الدفع',
    usage: 'استخدم صفحة /dashboard/unverified-payments للتحقق من المدفوعات',
  });
}
