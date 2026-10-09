import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd, businessStartOfDayMs, businessStartOfDayMsForYmd } from '@/lib/tz';
import {
  getMonthModel,
  buildUserPayout,
  applyAdjustment,
  applyEntries,
  computeEntriesNet,
  countsAsRevenue,
  isLivePayrollEntry,
  type PayrollTask,
  type MonthAggregates,
} from '@/lib/payroll';
import type { SalaryAdjustment, PayrollEntry, PayrollEntryType, UserPayout } from '@/lib/types';
import { computeMonthlyAttendance } from '@/lib/attendance/monthly';
import type { EmployeeAttendanceStatus } from '@/lib/attendance/employee-checkin';
import type { AttendancePolicy } from '@/lib/types/user';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
import { resolveSalaryTypeForMonth, type EmployeeConfigInput } from '@/lib/attendance/employee-config';
import { computeEmployeeMonthSummary } from '@/lib/attendance/monthly-deductions';
import { formatDayFraction, formatMinutes } from '@/lib/attendance/deductions';

export const maxDuration = 30;

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

// أي حقل من حقول المهمة نستخدمه لتحديد "شغل الموظف" حسب دوره.
// النظام الجديد بيدفع نسبة/ثابت للمصممين والمودريتورز فقط — المدراء/قادة الفريق مالهومش راتب
// هنا (صفحة المحاسبة كمان مبتحسبش لهم)، فبيرجعوا غير مؤهّلين.
function joinKeyForRole(role: string): 'designerId' | 'moderatorId' | null {
  if (role === 'designer') return 'designerId';
  if (role === 'moderator') return 'moderatorId';
  return null;
}

const ymKey = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;

/**
 * صفحة "نسبتك الان" للموظف — يعيد حساب راتبه بنفس معادلة المحاسبة بالضبط (مصدر موحّد
 * src/lib/payroll.ts) على السيرفر، مع تأمين الهوية: الموظف يشوف بياناته هو فقط
 * (uid من التوكن، مش من أي بارامتر). البيانات الحساسة (تكلفة الإعلان، رواتب الباقي)
 * متقفولة على الكلاينت — السيرفر بالـ Admin SDK هو اللي يقرأها ويعرض نصيبه فقط.
 */
export async function GET(request: NextRequest) {
  try {
    const op = await requireStaff(request);
    if (op instanceof NextResponse) return op;

    const joinKey = joinKeyForRole(op.role);
    if (!joinKey) {
      // مدير/أدمن — مالهومش راتب نسبة/ثابت في النظام الجديد؛ الصفحة للمصممين والمودريتورز.
      return NextResponse.json({ eligible: false, role: op.role });
    }
    const role: 'designer' | 'moderator' = joinKey === 'designerId' ? 'designer' : 'moderator';

    const db = getAdminDb();
    const uid = op.uid;

    // ── حدود الشهر الحالي بتوقيت القاهرة (يطابق صفحة المحاسبة) ──
    const nowMs = Date.now();
    const todayYmd = businessYmd(nowMs);            // "YYYY-MM-DD"
    const [y, m] = todayYmd.split('-').map(Number);
    const monthKey = ymKey(y, m);
    const monthStartMs = businessStartOfDayMsForYmd(`${ymKey(y, m)}-01`);
    const nextY = m === 12 ? y + 1 : y;
    const nextM = m === 12 ? 1 : m + 1;
    const nextStartMs = businessStartOfDayMsForYmd(`${ymKey(nextY, nextM)}-01`);
    const todayStartMs = businessStartOfDayMs(nowMs);
    const model = getMonthModel(y, m);

    // Attendance docs for the month, fetched by deterministic doc id (no composite index).
    const monthDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const attRefs = Array.from({ length: monthDays }, (_, i) =>
      db.collection('employee_attendance').doc(`${monthKey}-${String(i + 1).padStart(2, '0')}_${uid}`),
    );

    // ── قراءات Firestore (Admin SDK) ──
    const [userSnap, tasksSnap, salarySnap, entriesSnap, attSnaps] = await Promise.all([
      db.collection('users').doc(uid).get(),
      db.collection('tasks')
        .where('createdAt', '>=', Timestamp.fromMillis(monthStartMs))
        .where('createdAt', '<', Timestamp.fromMillis(nextStartMs))
        .get(),
      db.collection('salaries').doc(monthKey).get(),
      db.collection('payroll_entries').where('userId', '==', uid).get(),
      db.getAll(...attRefs),
    ]);

    const userData = (userSnap.data() || {}) as {
      name?: string;
      customPercentage?: number | null;
      salaryType?: 'percentage' | 'fixed' | 'fixed_plus_commission';
      fixedSalary?: number;
      salaries?: Record<string, { salary?: number }>;
      attendanceProfile?: { policy?: string };
      shiftSchedule?: unknown;
    };
    // نوع الراتب **للشهر ده** — تغيير النوع في نص الشهر ممنوع، فالشهر الجاري بيفضل
    // بالنوع القديم لحد ما يخلص (شوف resolveSalaryTypeForMonth).
    const resolvedSalary = resolveSalaryTypeForMonth({ ...(userData as unknown as EmployeeConfigInput), uid, role }, monthKey);
    const attendanceSettings = await getAttendanceSettings();
    const salaryData = salarySnap.exists ? (salarySnap.data() as {
      advertisingCost?: number;
      additionalCosts?: number;
      adjustments?: Record<string, SalaryAdjustment>;
      finalized?: boolean;
      totalMonthRevenue?: number;
      designerPayouts?: Record<string, UserPayout>;
      moderatorPayouts?: Record<string, UserPayout>;
    }) : null;

    // كل مهام الشهر المدفوعة (للمقام: إجمالي الإيراد) + مهام الموظف
    type Row = PayrollTask & { paid: number; createdAtMs: number; taskId: string; clientName: string; serviceNames: string[] };
    const allPaid: Row[] = [];
    const userTasks: Row[] = [];
    tasksSnap.forEach(d => {
      const t = d.data() as Record<string, unknown>;
      const paid = Number(t.financialPaid) || 0;
      // countsAsRevenue: يستبعد غير المدفوع والمهام الملغية (فلوسها رجعت للعميل)
      if (!countsAsRevenue({ financialPaid: paid, status: t.status as string | undefined })) return;
      const services = (t.services as unknown[]) || [];
      const row: Row = {
        paid,
        financialPaid: paid,
        services,
        clientFeedback: (t.clientFeedback as { rating?: number }) || null,
        createdAtMs: (t.createdAt as Timestamp | undefined)?.toMillis?.() ?? 0,
        taskId: (t.taskId as string) || d.id,
        clientName: (t.clientName as string) || '—',
        serviceNames: services.map(s => (s as { type?: string })?.type || '').filter(Boolean),
      };
      allPaid.push(row);
      if (t[joinKey] === uid) userTasks.push(row);
    });

    const totalMonthRevenue = allPaid.reduce((s, t) => s + t.paid, 0);
    const totalTasks = allPaid.length;

    // تكلفة الإعلان = اللي الأدمن حافظها بالضبط (غياب الحقل = 0، يطابق صفحة المحاسبة `advertisingCost ?? 0`).
    // مفيش fallback من فيسبوك: عشان رقم الموظف يساوي رقم المدير في كل الحالات — الشهر المفتوح يبدأ
    // بصفر إعلان (ومكتوب "تقديري") لحد ما الأدمن يدخّل التكلفة (يدوي أو بزر السحب من فيسبوك في المحاسبة).
    const adCostRaw = salaryData ? (Number(salaryData.advertisingCost) || 0) : 0;
    const adSource: 'saved' | 'none' = salaryData ? 'saved' : 'none';
    const additionalCosts = Math.max(0, salaryData?.additionalCosts || 0);
    const totalCostPool = adCostRaw * (1 + model.vatRate) + additionalCosts;
    const isLoss = totalMonthRevenue - totalCostPool < 0;
    const adCostPerTask = totalTasks > 0 ? totalCostPool / totalTasks : 0;

    const agg: MonthAggregates = { totalMonthRevenue, totalCostPool, adCostPerTask, isLoss, model };

    // لو الشهر مُعتمَد (مجمّد) نستخدم الأساس المحفوظ من اللقطة — نفس ما تعمله صفحة المحاسبة بالضبط
    // (useSnapshot)، فلا يتغيّر رقم الموظف "المعتمد" لو اتعدّلت مهمة بعد الاعتماد. وإلا نحسبه حيًّا.
    // التعديل اليدوي + السلف/الجزاءات بيتطبّقوا فوق الأساس في الحالتين.
    const frozenBase = salaryData?.finalized === true
      ? (role === 'designer' ? salaryData.designerPayouts?.[uid] : salaryData.moderatorPayouts?.[uid])
      : undefined;
    const base: UserPayout = frozenBase ?? buildUserPayout({
      userId: uid,
      userName: userData.name || op.name,
      role,
      userTasks,
      customPercentage: userData.customPercentage,
      salaryType: resolvedSalary.salaryType,
      fixedSalary: resolvedSalary.fixedSalary,
      commissionTiers: attendanceSettings.commissionTiers,
      commissionMode: attendanceSettings.commissionMode,
      agg,
    });

    // التعديل اليدوي الواحد (من مستند الشهر) ثم السلف/الجزاءات/المكافآت
    const adjustment = salaryData?.adjustments?.[uid];
    const entries: PayrollEntry[] = [];
    entriesSnap.forEach(d => {
      const e = d.data() as Omit<PayrollEntry, 'id'>;
      // ق38: approved V4 cycle maps to monthKey; applyEntries replaces the legacy salary.
      // البنود الملغية محفوظة للتاريخ بس مبلغها صفر — مابتظهرش للموظف كسطور «0 ج».
      if (e.monthKey === monthKey && isLivePayrollEntry(e)) entries.push({ id: d.id, ...e });
    });
    const withAdj = applyAdjustment(base, adjustment);
    const finalPayout: UserPayout = applyEntries(withAdj, entries);
    const finalSalary = Math.round(finalPayout.salary);

    // بنود الحضور التلقائية بتتفصل عن السلف/الجزاءات اليدوية.
    //
    // من غير الفصل ده كان نفس الخصم بيتعرض **تلاتة**: سطر «خصومات الحضور» المحسوب حيًّا،
    // وجوّه صافي السلف والجزاءات، وتالت مرة في قايمة البنود — والصافي مطروح منه مرة
    // واحدة بس، فالكشف ما كانش بيجمع على نفسه والموظف يفتكر إن فيه خصم مضاعف.
    const autoEntries = entries.filter((e) => e.source === 'attendance_auto');
    const manualEntries = entries.filter((e) => e.source !== 'attendance_auto');
    const entriesNet = computeEntriesNet(manualEntries);
    /** اللي **اتخصم فعلاً** من المرتب (البند المكتوب)، مش الحساب الحي. */
    const attendancePosted = autoEntries.reduce((s, e) => s + (e.amount || 0), 0);

    const isFixed = !!base.isFixedSalary;

    // دخل النهارده (إيراد مهام الموظف المُنشأة اليوم) + نصيبه التقديري منه
    const todayTasks = userTasks.filter(t => t.createdAtMs >= todayStartMs);
    const todayRevenue = todayTasks.reduce((s, t) => s + t.paid, 0);
    const marginRate = base.totalRevenue > 0 ? base.netProfit / base.totalRevenue : 1;
    const todayShare = isFixed ? null : Math.round(todayRevenue * marginRate * (base.percentage / 100));

    // الشهر السابق + اتجاه آخر 6 شهور — من مرآة المستخدم (الأرقام الرسمية المحفوظة)
    const mirror = userData.salaries || {};
    let py = y, pm = m - 1;
    if (pm === 0) { pm = 12; py -= 1; }
    const prevKey = ymKey(py, pm);
    const prevSalary = mirror[prevKey]?.salary ?? null;
    const momDeltaPct = (prevSalary != null && prevSalary > 0)
      ? ((finalSalary - prevSalary) / prevSalary) * 100
      : null;

    const trend: Array<{ monthKey: string; label: string; salary: number | null }> = [];
    for (let i = 5; i >= 0; i--) {
      let yy = y, mm = m - i;
      while (mm <= 0) { mm += 12; yy -= 1; }
      const key = ymKey(yy, mm);
      trend.push({
        monthKey: key,
        label: AR_MONTHS[mm - 1],
        salary: key === monthKey ? finalSalary : (mirror[key]?.salary ?? null),
      });
    }

    const perTask = userTasks
      .slice()
      .sort((a, b) => b.paid - a.paid)
      .map(t => ({ taskId: t.taskId, clientName: t.clientName, services: t.serviceNames, paid: Math.round(t.paid) }));
    // تصحيح فرق التقريب: تقريب كل مهمة لوحدها ممكن يخلي مجموع البنود يختلف جنيه/اتنين عن
    // «إجمالي الإيراد» المقرّب فوقه — فالكشف ما يجمعش على نفسه والموظف يستفسر. الفرق
    // بيتضاف لأكبر بند فالمجموع يطابق الإجمالي المعروض بالظبط.
    if (perTask.length > 0) {
      const residual = Math.round(base.totalRevenue) - perTask.reduce((s, t) => s + t.paid, 0);
      if (residual !== 0) perTask[0].paid += residual;
    }

    // ── حضور الشهر (مكتب/بيت/النصاب/الخصم) — نفس معادلة الكرون والمدير ──
    const statusByYmd: Record<string, EmployeeAttendanceStatus | undefined> = {};
    attSnaps.forEach((s) => {
      if (!s.exists) return;
      const dd = s.data() as { ymd?: string; status?: string };
      if (dd.ymd) statusByYmd[dd.ymd] = dd.status as EmployeeAttendanceStatus;
    });
    const attendancePolicy: AttendancePolicy = userData.attendanceProfile?.policy === 'office_only' ? 'office_only' : 'hybrid';
    const attendance = computeMonthlyAttendance({ monthKey, policy: attendancePolicy, statusByYmd });

    // ── خصومات الحضور بالتفصيل (تأخير/غياب/انصراف بدري/نقص ساعات) ──
    // نفس المحرّك اللي بيكتب بنود payroll_entries — الأرقام اللي الموظف يشوفها هنا
    // هي بالحرف اللي اتخصمت من مرتبه، مش حساب تاني موازي. المستندات متمرّرة من فوق
    // عشان ما نقراش نفس الـ31 مستند مرتين.
    const preloadedDays = attSnaps
      .filter((s) => s.exists)
      .map((s) => s.data() as Record<string, unknown>);
    const deductionSummary = await computeEmployeeMonthSummary({
      user: { ...(userData as unknown as EmployeeConfigInput), uid, role, name: userData.name },
      monthKey,
      settings: attendanceSettings,
      preloadedDays,
    });
    const deductionDays = deductionSummary.deductions.days
      .filter((d) => d.totalDays > 0 || d.excused || d.reasons.length > 0)
      .map((d) => ({
        ymd: d.ymd,
        status: d.status,
        days: d.totalDays,
        daysLabel: d.totalDays > 0 ? formatDayFraction(d.totalDays) : null,
        excused: d.excused,
        reasons: d.reasons,
        // صفر لو الخصم مقفول — عرض «− 200 ج» جنب يوم مش بيتخصم منه فعلاً بيخلّي
        // الموظف يفتكر إنه اتخصم، ويجي يسأل عن فلوس اتخصمتش.
        amount: deductionSummary.moneyOn ? Math.round(d.totalDays * deductionSummary.dayValue) : 0,
      }));

    return NextResponse.json({
      eligible: true,
      role,
      name: userData.name || op.name,
      monthKey,
      monthLabel: `${AR_MONTHS[m - 1]} ${y}`,
      isFixedSalary: isFixed,
      fixedSalary: isFixed ? Math.round(base.salary) : null,
      // ── نظام «مرتب ثابت + عمولة شرائح» ──
      salaryModel: resolvedSalary.salaryType,
      commission: base.isFixedPlusCommission
        ? {
            fixedBase: Math.round(base.fixedBase || 0),
            amount: Math.round(base.commission || 0),
            taskCount: base.commissionTaskCount || 0,
            freeTasks: base.commissionFreeTasks || 0,
            topPercent: base.percentage,
            breakdown: (base.commissionBreakdown || []).map((b) => ({
              label: b.toTask === null ? `من ${b.fromTask} وطالع` : `${b.fromTask} – ${b.toTask}`,
              percent: b.percent,
              tasks: b.tasks,
              amount: Math.round(b.amount),
            })),
          }
        : null,
      // ── خصومات الحضور ──
      attendanceDeductions: {
        enabled: deductionSummary.deductionsEnabled,
        dayValue: deductionSummary.dayValue,
        totalDays: deductionSummary.deductions.totals.totalDays,
        /** المبلغ اللي **اتخصم فعلاً** من المرتب — ده اللي الكشف بيجمع عليه. */
        postedAmount: Math.round(attendancePosted),
        /**
         * الحساب الحي لحد دلوقتي. بيسبق `postedAmount` بين تشغيلة الكرون والتانية،
         * فالفرق بينهم = خصم لسه ما اتقيّدش. بنعرضه «قيد الاعتماد» بدل ما نضيفه
         * للصافي — الصافي لازم يفضل مطابق للمرتب الحقيقي.
         */
        computedAmount: Math.round(deductionSummary.amounts.attendance + deductionSummary.amounts.sla),
        totalAmount: Math.round(deductionSummary.amounts.attendance),
        lateMinutes: deductionSummary.deductions.totals.lateMinutes,
        lateLabel: formatMinutes(deductionSummary.deductions.totals.lateMinutes),
        absentCount: deductionSummary.deductions.totals.absentCount,
        excusedCount: deductionSummary.deductions.totals.excusedCount,
        slaViolations: deductionSummary.slaViolations,
        slaAmount: Math.round(deductionSummary.amounts.sla),
        days: deductionDays,
      },
      hasSnapshot: !!salaryData,
      finalized: !!salaryData?.finalized,
      adSource,
      // حالة الخسارة على مستوى الشهر — من اللقطة للشهر المُعتمَد اللي مخزّن فيه الإيراد،
      // وإلا حيّة. كانت دايماً حيّة، فشهر مُعتمَد بربح كان ممكن يوري الموظف بانر أحمر
      // «الشهر ده طلع خسارة والنسبة بتتصفّر» فوق راتبه المعتمد اللي مش صفر.
      // مش من frozenBase (نسخة سابقة استنتجتها من netProfit/salary بتوع الموظف نفسه):
      // موظف من غير مهام في شهر مُعتمَد رابح كان netProfit=0 و salary=0 فيبان «خسارة»
      // بالغلط. الخسارة صفة للشهر كله، فبتتحسب من إيراد الشهر المجمّد ضد نفس مجمّع
      // التكاليف المحفوظ (totalCostPool محسوب أصلاً من اللقطة).
      isLoss: salaryData?.finalized === true && salaryData.totalMonthRevenue != null
        ? salaryData.totalMonthRevenue - totalCostPool < 0
        : isLoss,
      /** باقي الخصم/السلفة اللي الراتب مكفّاش لتغطيته — الموظف يشوفه (قرار المالك). */
      unrecovered: Math.round(finalPayout.unrecovered ?? 0),
      current: {
        totalRevenue: Math.round(base.totalRevenue),
        advertisingCost: Math.round(base.advertisingCost),
        netProfit: Math.round(base.netProfit),
        percentage: base.percentage,
        // راتب النسبة فقط (بدون مكافأة التقييم) — عشان بنود الكشف تجمع للصافي بالظبط
        // (المكافأة بتظهر سطر منفصل). للمرتب الثابت المكافأة = 0 فالقيمة = المرتب الثابت.
        baseSalary: Math.round(base.salary - (base.ratingBonus || 0)),
        ratingBonus: Math.round(base.ratingBonus || 0),
        ratingExcellent: base.ratingExcellent || 0,
        ratingNegative: base.ratingNegative || 0,
        adjustmentAmount: Math.round(withAdj.adjustmentAmount || 0),
        adjustmentMode: withAdj.adjustmentMode || null,
        adjustmentValue: withAdj.adjustmentValue ?? null,
        entriesNet: Math.round(entriesNet),
        finalSalary,
        servicesCount: base.servicesCount,
        tasksCount: userTasks.length,
      },
      // البنود اليدوية بس — بنود الحضور التلقائية ليها قسمها المفصّل فوق.
      entries: manualEntries
        .slice()
        .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0))
        .map(e => ({ type: e.type as PayrollEntryType, amount: Math.abs(Math.round(e.amount)), reason: e.reason || '' })),
      today: { revenue: Math.round(todayRevenue), estimatedShare: todayShare, isFixed },
      attendance,
      previous: prevSalary != null ? { monthKey: prevKey, monthLabel: `${AR_MONTHS[pm - 1]} ${py}`, salary: Math.round(prevSalary) } : null,
      momDeltaPct,
      trend,
      perTask,
    });
  } catch (error) {
    console.error('my-earnings error:', error);
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
