import { NextResponse, type NextRequest } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminApp } from '@/lib/firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';

export const runtime = 'nodejs';

// GET /api/notifications/push-diagnostic
// Operator-gated. Pinpoints WHY mobile push fails: Firebase Admin init status,
// presence of FCM credential env vars (booleans only — no secrets leaked),
// and the number of registered device tokens for the CALLING operator.
// Optional ?send=1 fires a real test push to the caller's own devices.
export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const checks: any[] = [];

  // 1) Credential env presence (booleans only)
  const hasServiceAccount = !!process.env.FIREBASE_SERVICE_ACCOUNT;
  const hasDiscrete = !!(process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY);
  checks.push({
    check: 'متغيرات بيئة Firebase Admin',
    ok: hasServiceAccount || hasDiscrete,
    detail: {
      FIREBASE_SERVICE_ACCOUNT: hasServiceAccount ? 'موجود' : 'غير مضبوط',
      FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID ? 'موجود' : 'غير مضبوط',
      FIREBASE_CLIENT_EMAIL: process.env.FIREBASE_CLIENT_EMAIL ? 'موجود' : 'غير مضبوط',
      FIREBASE_PRIVATE_KEY: process.env.FIREBASE_PRIVATE_KEY ? 'موجود' : 'غير مضبوط',
    },
    hint: (hasServiceAccount || hasDiscrete) ? undefined : '❌ لا توجد بيانات اعتماد — أضف FIREBASE_SERVICE_ACCOUNT (JSON كامل) أو الثلاثة المنفصلة في Vercel.',
  });

  // 2) Admin SDK actually initializes (catches malformed JSON / bad private key)
  let initOk = false;
  try {
    getAdminApp();
    initOk = true;
    checks.push({ check: 'تهيئة Firebase Admin', ok: true, detail: 'تمت التهيئة بنجاح' });
  } catch (e) {
    checks.push({
      check: 'تهيئة Firebase Admin',
      ok: false,
      detail: `❌ ${e instanceof Error ? e.message : e}`,
      hint: 'البيانات موجودة لكن صيغتها خاطئة (غالباً FIREBASE_PRIVATE_KEY ناقص \\n أو FIREBASE_SERVICE_ACCOUNT JSON غير صالح).',
    });
  }

  // 3) Device tokens for the calling operator
  if (initOk) {
    try {
      const db = getFirestore();
      const snap = await db.collection('users').doc(op.uid).collection('devices').get();
      const tokens = snap.docs.map((d) => d.data().fcmToken).filter(Boolean);
      checks.push({
        check: `أجهزة المستخدم الحالي (${op.name})`,
        ok: tokens.length > 0,
        detail: `${tokens.length} جهاز مسجّل`,
        hint: tokens.length === 0 ? 'لا توجد أجهزة مسجّلة لك — افتح تطبيق الموبايل وسجّل الدخول واسمح بالإشعارات لتسجيل التوكن.' : undefined,
      });

      // 4) Total registered devices across all operators (system-wide health)
      try {
        const allDevices = await db.collectionGroup('devices').count().get();
        checks.push({ check: 'إجمالي الأجهزة المسجّلة (كل المستخدمين)', ok: allDevices.data().count > 0, detail: `${allDevices.data().count} جهاز` });
      } catch { /* count() may need no index; ignore */ }

      // 5) Optional real test send to the caller. sendPushToUsers returns void and
      // logs internally; we report that it was dispatched (check Vercel logs +
      // your device for actual delivery). tokens.length>0 above is the real gate.
      if (request.nextUrl.searchParams.get('send') === '1') {
        const { sendPushToUsers } = await import('@/lib/push-fcm');
        await sendPushToUsers({
          userIds: [op.uid],
          title: '🔔 اختبار الإشعارات',
          body: 'لو وصلك ده يبقى الـ push شغّال تمام ✅',
          event: 'task_assigned',
        });
        checks.push({ check: 'إرسال إشعار تجريبي لك', ok: tokens.length > 0, detail: tokens.length > 0 ? `تم الإرسال إلى ${tokens.length} جهاز — تابع جهازك وسجلّات Vercel` : 'لا توجد أجهزة لإرسال إليها' });
      }
    } catch (e) {
      checks.push({ check: 'قراءة أجهزة المستخدم', ok: false, detail: `❌ ${e instanceof Error ? e.message : e}` });
    }
  }

  const failed = checks.filter((c) => c.ok === false);
  const summary = failed.length === 0
    ? '✅ كل الفحوصات سليمة — الـ push يجب أن يعمل. (لو لسه مش بيوصل، جرّب ?send=1)'
    : `❌ فشل ${failed.length} فحص: ${failed.map((c) => c.check).join('، ')}`;

  return NextResponse.json({ ok: failed.length === 0, summary, checks });
}
