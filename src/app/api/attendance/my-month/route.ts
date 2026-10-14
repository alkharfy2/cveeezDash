import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd } from '@/lib/tz';
import { ATTENDANCE_COLLECTION, isExpectedOnDay } from '@/lib/attendance/employee-checkin';
import { getShiftConfig } from '@/lib/shift-service';
import { resolvedSchedule } from '@/lib/shift-overrides';
import { loadShiftOverrides } from '@/lib/shift-override-store';
import type { WeekSchedule } from '@/lib/shift-types';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
import { resolveEmployeeConfig, type EmployeeConfigInput } from '@/lib/attendance/employee-config';
import { computeEmployeeMonthSummary } from '@/lib/attendance/monthly-deductions';
import { daysInMonthKey, formatMinutes } from '@/lib/attendance/deductions';

// GET /api/attendance/my-month — سجل حضور الموظف نفسه للشهر الجاري يوم بيوم.
// الهوية من التوكن بس (مفيش uid في الطلب)، والحالة/التأخير من نفس المحرّك اللي بيكتب
// بنود المرتب — فاللي الموظف بيشوفه هنا هو نفس اللي المدير شايفه في جدول الشهر.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PRESENT: ReadonlySet<string> = new Set(['present_offline', 'present_online']);

export async function GET(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;

  try {
    const db = getAdminDb();
    const today = businessYmd();
    const monthKey = today.slice(0, 7);
    const ymds = Array.from({ length: daysInMonthKey(monthKey) }, (_, i) => `${monthKey}-${String(i + 1).padStart(2, '0')}`)
      .filter((ymd) => ymd <= today);

    const [userSnap, settings, daySnaps] = await Promise.all([
      db.collection('users').doc(op.uid).get(),
      getAttendanceSettings(),
      db.getAll(...ymds.map((ymd) => db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${op.uid}`))),
    ]);
    const u = (userSnap.exists ? userSnap.data() : {}) as Record<string, unknown>;
    const user = { ...(u as unknown as EmployeeConfigInput), uid: op.uid, role: op.role, name: (u.name as string) || op.name };
    if (!resolveEmployeeConfig(user, settings, monthKey).tracked) {
      return NextResponse.json({ error: 'not-tracked' }, { status: 403 });
    }

    const raw = new Map<string, Record<string, unknown>>();
    for (const s of daySnaps) {
      const d = s.data() as Record<string, unknown> | undefined;
      if (d && typeof d.ymd === 'string') raw.set(d.ymd, d);
    }
    const [summary, shiftConfig, overrides] = await Promise.all([
      computeEmployeeMonthSummary({ user, monthKey, settings, preloadedDays: [...raw.values()] }),
      getShiftConfig(),
      loadShiftOverrides(today),
    ]);
    // المحرّك بيعتبر النهارده «مش محسوم» (off) لحد ما يتسجّل حضور أو غياب — للعرض بنفرّق
    // بين «لسه ماسجّلتش» و«النهارده إجازة».
    const expectedToday = isExpectedOnDay(
      op.role, resolvedSchedule(u.shiftSchedule as WeekSchedule | undefined, op.uid, today, overrides),
      today, shiftConfig, settings, resolveEmployeeConfig(user, settings, monthKey).weeklyOffDays,
    ).expected;

    const days = summary.deductions.days
      .filter((d) => d.ymd <= today)
      .map((d) => {
        const doc = raw.get(d.ymd);
        const checkIn = doc?.checkInAt as { toMillis?: () => number } | undefined;
        const status = d.ymd === today && d.status === 'off' && expectedToday ? 'pending' : d.status;
        return {
          ymd: d.ymd,
          status,
          checkInMs: checkIn?.toMillis?.() ?? null,
          checkOutMs: typeof doc?.checkOutAtMs === 'number' ? doc.checkOutAtMs : null,
          autoCheckout: d.autoCheckout,
          lateMinutes: d.lateMinutes,
          earlyLeaveMinutes: d.earlyLeaveMinutes,
          excused: d.excused,
          // بنود الخصم المحسوبة لليوم (تأخير/نسي الانصراف/…) — نفس اللي في صفحة المرتب.
          notes: d.totalDays > 0 ? d.reasons : [],
        };
      })
      .reverse();

    const worked = days.filter((d) => d.status !== 'off');
    const lateMinutes = worked.reduce((s, d) => s + d.lateMinutes, 0);
    return NextResponse.json({
      ok: true,
      monthKey,
      totals: {
        present: worked.filter((d) => PRESENT.has(String(d.status))).length,
        absent: worked.filter((d) => d.status === 'absent' && !d.excused).length,
        lateDays: worked.filter((d) => d.lateMinutes > 0).length,
        lateLabel: formatMinutes(lateMinutes),
      },
      days,
    });
  } catch (err) {
    console.error('[attendance/my-month] error', err);
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
