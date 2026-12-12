import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import { ATTENDANCE_COLLECTION } from '@/lib/attendance/employee-checkin';
import { activeMinutesFrom } from '@/lib/attendance-daily';

// «نسي الانصراف» — قفل تلقائي.
//
// اليوم بيتقفل على **ميعاد نهاية الشيفت** وبيتعلّم عليه `autoCheckout`. الكرون ده مابيخصمش
// حاجة: من 15 أكتوبر 2026 (قرار المالك) محرّك الخصم بيحسب على اليوم ده
// `autoCheckoutPenaltyMinutes` (ساعة افتراضيًا) — والمدير يقدر يعذره زي أي يوم.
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
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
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
// تراكمي: كل تشغيل كان بيقرا أنشطة اليومين من الأول (~48 ألف قراءة/يوم في عدّاد 22 أكتوبر).
// دلوقتي بنقرا الجديد بس من آخر مرة، ومعاه 15 دقيقة تداخل لأي نشاط اتكتب متأخر، والتكرار
// بيتشال بالـid. السيرفر لما يتعمل له restart بيقرا اليوم كامل مرة واحدة بس.
const ACTIVITY_OVERLAP_MS = 15 * 60_000;
const activityByDay = new Map<string, { seen: Set<string>; byUid: Map<string, number[]>; readUntilMs: number }>();

async function activityMinutesForDay(
  db: FirebaseFirestore.Firestore,
  ymd: string,
): Promise<Map<string, number>> {
  const startMs = businessStartOfDayMsForYmd(ymd);
  const endMs = startMs + DAY_MS;
  // أيام قديمة خلاص مش هتتقري تاني.
  for (const key of activityByDay.keys()) if (key < businessYmd(Date.now() - DAY_MS)) activityByDay.delete(key);
  const cached = activityByDay.get(ymd) ?? { seen: new Set<string>(), byUid: new Map<string, number[]>(), readUntilMs: startMs };
  const { byUid } = cached;

  try {
    const fromMs = Math.max(startMs, cached.readUntilMs - ACTIVITY_OVERLAP_MS);
    const readAtMs = Date.now();
    const snap = await db.collection('activities')
      .where('createdAt', '>=', new Date(fromMs))
      .where('createdAt', '<', new Date(endMs))
      .get();
    snap.forEach((d) => {
      if (cached.seen.has(d.id)) return;
      cached.seen.add(d.id);
      const a = d.data() as { userId?: string; entityType?: string; createdAt?: { toMillis?: () => number } };
      if (!a.userId || a.entityType !== 'conversation') return;
      const ms = a.createdAt?.toMillis?.() ?? 0;
      if (ms <= 0) return;
      const list = byUid.get(a.userId) ?? [];
      list.push(ms);
      byUid.set(a.userId, list);
    });
    cached.readUntilMs = Math.min(readAtMs, endMs);
    activityByDay.set(ymd, cached);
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
