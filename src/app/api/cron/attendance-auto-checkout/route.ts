import { NextRequest, NextResponse } from 'next/server';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import { ATTENDANCE_COLLECTION } from '@/lib/attendance/employee-checkin';
import { activeMinutesFrom } from '@/lib/attendance-daily';

// «نسي الانصراف» — قفل تلقائي.
//
// قرار المالك: اليوم بيتقفل على **ميعاد نهاية الشيفت** و**من غير أي خصم**، وبيتعلّم
// عليه `autoCheckout` عشان المدير يشوفه في الجدول جنبه آخر نشاط حقيقي ويحكم بنفسه.
// الخصم التلقائي هنا كان هيعاقب على النسيان، والنسيان ده بيحصل كل يوم تقريبًا.
//
// الشرط مربوط بـ `checkoutUntilMs` (آخر ميعاد للانصراف) و`shiftEndMs` المخزّنين وقت
// الحضور، مش بساعة تشغيل الكرون — فبيشتغل صح مع الصباحي والمسائي والليلي مهما كان
// الميعاد. اليوم بيتقفل بعد آخر ميعاد للانصراف، بس بيتسجّل على نهاية الشيفت.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PRESENT = ['present_offline', 'present_online'];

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
    let activityStamped = 0;

    for (const ymd of ymds) {
      // «الشغل الحقيقي بيثبّت الوجود» (قرار المالك) — النص التاني من قاعدة ساعات
      // الشاشة. النبضة بتقيس التاب المفتوح والشاشة ظاهرة بس؛ من غير السطور دي كان
      // الحقل `activityMinutes` اللي بيقراه محرّك الخصم مش بيتكتب أبدًا، يعني
      // موظفة كانت بترد فعلًا والنبضة وقعت كانت تخسر الوقت وتتخصم عليه.
      const activityByUid = await activityMinutesForDay(db, ymd);
      // فلترة الحالة في الكود مش في الاستعلام: `ymd + status` كان هيحتاج فهرس
      // مركّب ينشره المالك بإيده، ومستندات اليوم الواحد عددها = عدد الموظفين.
      const snap = await db.collection(ATTENDANCE_COLLECTION).where('ymd', '==', ymd).get();

      for (const doc of snap.docs) {
        scanned++;
        const d = doc.data() as Record<string, unknown>;

        // ختم دقايق الشغل الحقيقي — بيتكتب لأي يوم فيه نشاط، حتى لو الموظف مسجّلش
        // حضور (المدير بيحتاج يشوف الرقم ده وهو بيحكم على يوم).
        const mins = activityByUid.get(String(d.uid || doc.id.split('_').slice(1).join('_')));
        if (mins !== undefined && Math.round(mins) !== Math.round(Number(d.activityMinutes) || 0)) {
          await doc.ref.set({ activityMinutes: mins, activityUpdatedAt: Timestamp.now() }, { merge: true });
          activityStamped++;
        }

        if (!PRESENT.includes(String(d.status))) continue;
        if (d.checkOutAt || d.checkOutAtMs) continue; // سجّل انصرافه بنفسه
        const shiftEndMs = typeof d.shiftEndMs === 'number' ? (d.shiftEndMs as number) : 0;
        if (shiftEndMs <= 0) continue;              // تسجيل قديم من غير نهاية شيفت — نسيبه للمدير
        // زرار الانصراف بيفضل متاح لحد `checkoutUntilMs` (الصباحي لحد 7) — القفل التلقائي
        // قبلها كان هيشيل الزرار من قدام اللي لسه شغال بعد نهاية الشيفت.
        const closeAfterMs = Math.max(shiftEndMs, typeof d.checkoutUntilMs === 'number' ? (d.checkoutUntilMs as number) : 0);
        if (closeAfterMs >= nowMs) continue; // لسه في ميعاد الانصراف

        const didClose = await db.runTransaction(async tx => {
          const current = (await tx.get(doc.ref)).data();
          if (!current || !PRESENT.includes(String(current.status)) || current.checkOutAt || current.checkOutAtMs || current.shiftEndMs !== shiftEndMs) return false;
          const checkInMs = (current.checkInAt as Timestamp | undefined)?.toMillis?.() ?? shiftEndMs;
          tx.set(
            doc.ref,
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
          return true;
        });
        if (didClose) closed++;
      }
    }

    return NextResponse.json({ ok: true, scanned, closed, activityStamped, days: ymds });
  } catch (err) {
    console.error('[attendance-auto-checkout] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/**
 * دقايق الشغل الفعلي لكل موظف في يوم قاهرة — من مجموعة `activities`، بنفس تعريف
 * «شغّال فعلاً» اللي بتعرضه شاشة المودريتور المباشرة (`activeMinutesFrom`).
 */
async function activityMinutesForDay(
  db: FirebaseFirestore.Firestore,
  ymd: string,
): Promise<Map<string, number>> {
  const startMs = businessStartOfDayMsForYmd(ymd);
  const endMs = startMs + DAY_MS;
  const byUid = new Map<string, number[]>();

  try {
    const snap = await db.collection('activities')
      .where('createdAt', '>=', new Date(startMs))
      .where('createdAt', '<', new Date(endMs))
      .get();
    snap.forEach((d) => {
      const a = d.data() as { userId?: string; entityType?: string; createdAt?: { toMillis?: () => number } };
      if (!a.userId || a.entityType !== 'conversation') return;
      const ms = a.createdAt?.toMillis?.() ?? 0;
      if (ms <= 0) return;
      const list = byUid.get(a.userId) ?? [];
      list.push(ms);
      byUid.set(a.userId, list);
    });
  } catch (e) {
    // مجموعة الأنشطة ممكن تكون فاضية أو الفهرس ناقص — بنرجّع خريطة فاضية بدل ما
    // نوقّف القفل التلقائي، والنبضة لوحدها تفضل مصدر الساعات.
    console.error('[attendance-auto-checkout] activities read failed', ymd, e);
    return new Map();
  }

  const out = new Map<string, number>();
  byUid.forEach((timestamps, uid) => out.set(uid, activeMinutesFrom(timestamps)));
  return out;
}
