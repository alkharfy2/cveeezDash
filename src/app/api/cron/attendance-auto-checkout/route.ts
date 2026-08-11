import { NextRequest, NextResponse } from 'next/server';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd } from '@/lib/tz';
import { ATTENDANCE_COLLECTION } from '@/lib/attendance/employee-checkin';

// «نسي الانصراف» — قفل تلقائي.
//
// قرار المالك: اليوم بيتقفل على **ميعاد نهاية الشيفت** و**من غير أي خصم**، وبيتعلّم
// عليه `autoCheckout` عشان المدير يشوفه في الجدول جنبه آخر نشاط حقيقي ويحكم بنفسه.
// الخصم التلقائي هنا كان هيعاقب على النسيان، والنسيان ده بيحصل كل يوم تقريبًا.
//
// الشرط مربوط بـ `shiftEndMs` المخزّن وقت الحضور، مش بساعة تشغيل الكرون — فبيشتغل
// صح مع الصباحي والمسائي والليلي مهما كان الميعاد.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PRESENT = ['present_offline', 'present_online'];
/** مهلة بعد نهاية الشيفت قبل ما نعتبره نسي — الموظف ممكن يسجّل انصرافه متأخر شوية. */
const GRACE_MS = 30 * 60_000;
const DAY_MS = 86_400_000;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const db = getAdminDb();
    const nowMs = Date.now();
    // اليومين الأخيرين: الشيفت المسائي بينتهي بعد منتصف الليل بتوقيت القاهرة،
    // فيوم واحد بس كان هيسيب أيام مفتوحة للأبد.
    const ymds = [businessYmd(nowMs - DAY_MS), businessYmd(nowMs)];

    let closed = 0;
    let scanned = 0;

    for (const ymd of ymds) {
      // فلترة الحالة في الكود مش في الاستعلام: `ymd + status` كان هيحتاج فهرس
      // مركّب ينشره المالك بإيده، ومستندات اليوم الواحد عددها = عدد الموظفين.
      const snap = await db.collection(ATTENDANCE_COLLECTION).where('ymd', '==', ymd).get();

      for (const doc of snap.docs) {
        scanned++;
        const d = doc.data() as Record<string, unknown>;
        if (!PRESENT.includes(String(d.status))) continue;
        if (d.checkOutAtMs) continue; // سجّل انصرافه بنفسه
        const shiftEndMs = typeof d.shiftEndMs === 'number' ? (d.shiftEndMs as number) : 0;
        if (shiftEndMs <= 0) continue;              // تسجيل قديم من غير نهاية شيفت — نسيبه للمدير
        if (nowMs < shiftEndMs + GRACE_MS) continue; // الشيفت لسه شغال أو لسه في المهلة

        const checkInMs = (d.checkInAt as Timestamp | undefined)?.toMillis?.() ?? shiftEndMs;
        await doc.ref.set(
          {
            checkOutAt: Timestamp.fromMillis(shiftEndMs),
            checkOutAtMs: shiftEndMs,
            checkOutSource: 'auto_shift_end',
            autoCheckout: true,
            // صفر عن قصد: النسيان مش انصراف بدري (قرار المالك).
            earlyLeaveMinutes: 0,
            workedMinutes: Math.max(0, Math.round((shiftEndMs - checkInMs) / 60_000)),
            updatedAt: Timestamp.now(),
            history: FieldValue.arrayUnion({
              at: Timestamp.now(), intent: 'auto_checkout', status: 'checked_out', text: 'قفل تلقائي على نهاية الشيفت',
            }),
          },
          { merge: true },
        );
        closed++;
      }
    }

    return NextResponse.json({ ok: true, scanned, closed, days: ymds });
  } catch (err) {
    console.error('[attendance-auto-checkout] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
