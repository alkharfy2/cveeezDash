import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { businessYmd } from '@/lib/tz';
import { getShiftConfig } from '@/lib/shift-service';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
import { ATTENDANCE_MANAGER_ROLES } from '@/lib/attendance/settings-types';
import { computeEmployeeMonthSummary, loadTrackedEmployees } from '@/lib/attendance/monthly-deductions';
import { formatDayFraction, formatMinutes, weekdayForYmd, daysInMonthKey } from '@/lib/attendance/deductions';
import { readSlaCount } from '@/lib/attendance/sla';

// GET /api/attendance/month?month=YYYY-MM
// جدول الحضور الشهري الكامل للمدير: كل موظف × كل يوم، مع إجمالي ساعات التأخير
// والأيام المخصومة وقيمتها بالجنيه — كلها من نفس المحرّك اللي بيكتب بنود المرتب.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MONTH_RE = /^\d{4}-\d{2}$/;

export async function GET(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  if (!ATTENDANCE_MANAGER_ROLES.has(op.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const monthParam = new URL(request.url).searchParams.get('month') || businessYmd().slice(0, 7);
  if (!MONTH_RE.test(monthParam)) return NextResponse.json({ error: 'bad-month' }, { status: 400 });
  // مفيش تقارير عن شهور جاية.
  const monthKey = monthParam > businessYmd().slice(0, 7) ? businessYmd().slice(0, 7) : monthParam;

  try {
    const settings = await getAttendanceSettings();
    const shiftConfig = await getShiftConfig();
    const staff = await loadTrackedEmployees(settings);

    const rows = await Promise.all(
      staff.map(async (user) => {
        const s = await computeEmployeeMonthSummary({ user, monthKey, settings, shiftConfig });
        // `recent` بس هو اللي محتاج قراءة زيادة — العدد نفسه جوّه الملخّص، فمكنش
        // ليه لازمة نقرا نفس المستند مرتين لكل موظف في كل فتح للصفحة.
        const sla = await readSlaCount(monthKey, user.uid).catch(() => ({ count: s.slaViolations, recent: [] }));
        return {
          uid: s.uid,
          name: s.name,
          role: s.role,
          salaryType: s.salaryType,
          fixedSalary: s.fixedSalary,
          dayValue: s.dayValue,
          deductionsEnabled: s.deductionsEnabled,
          moneyOn: s.moneyOn,
          expectedDays: s.expectedDays,
          hoursMeasurable: s.hoursMeasurable,
          totals: {
            ...s.deductions.totals,
            lateLabel: formatMinutes(s.deductions.totals.lateMinutes),
            earlyLeaveLabel: formatMinutes(s.deductions.totals.earlyLeaveMinutes),
            totalDaysLabel: formatDayFraction(s.deductions.totals.totalDays),
          },
          amounts: s.amounts,
          slaViolations: sla.count,
          slaRecent: sla.recent,
          days: s.deductions.days.map((d) => ({
            ymd: d.ymd,
            status: d.status,
            lateMinutes: d.lateMinutes,
            earlyLeaveMinutes: d.earlyLeaveMinutes,
            days: d.totalDays,
            excused: d.excused,
            autoCheckout: d.autoCheckout,
            reasons: d.reasons,
            amount: s.moneyOn ? Math.round(d.totalDays * s.dayValue) : 0,
          })),
        };
      }),
    );

    const totalDays = daysInMonthKey(monthKey);
    const calendar = Array.from({ length: totalDays }, (_, i) => {
      const ymd = `${monthKey}-${String(i + 1).padStart(2, '0')}`;
      return { ymd, day: i + 1, weekday: weekdayForYmd(ymd), holiday: settings.holidays.includes(ymd) };
    });

    return NextResponse.json({
      ok: true,
      monthKey,
      calendar,
      rows: rows.sort((a, b) => b.amounts.total - a.amounts.total),
      settings: {
        weeklyOffDays: settings.weeklyOffDays,
        systemEnabled: settings.systemEnabled,
        slaViolationsPerPenalty: settings.slaViolationsPerPenalty,
        slaPenaltyAmount: settings.slaPenaltyAmount,
      },
      generatedAt: Date.now(),
    });
  } catch (err) {
    console.error('[attendance/month] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
