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
  type PayrollTask,
  type MonthAggregates,
} from '@/lib/payroll';
import type { SalaryAdjustment, PayrollEntry, PayrollEntryType, UserPayout } from '@/lib/types';
import { computeMonthlyAttendance } from '@/lib/attendance/monthly';
import type { EmployeeAttendanceStatus } from '@/lib/attendance/employee-checkin';
import type { AttendancePolicy } from '@/lib/types/user';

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
      salaryType?: 'percentage' | 'fixed';
      fixedSalary?: number;
      salaries?: Record<string, { salary?: number }>;
      attendanceProfile?: { policy?: string };
    };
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
      salaryType: userData.salaryType,
      fixedSalary: userData.fixedSalary,
      agg,
    });

    // التعديل اليدوي الواحد (من مستند الشهر) ثم السلف/الجزاءات/المكافآت
    const adjustment = salaryData?.adjustments?.[uid];
    const entries: PayrollEntry[] = [];
    entriesSnap.forEach(d => {
      const e = d.data() as Omit<PayrollEntry, 'id'>;
      if (e.monthKey === monthKey) entries.push({ id: d.id, ...e });
    });
    const withAdj = applyAdjustment(base, adjustment);
    const finalPayout: UserPayout = applyEntries(withAdj, entries);
    const finalSalary = Math.round(finalPayout.salary);
    const entriesNet = computeEntriesNet(entries);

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

    return NextResponse.json({
      eligible: true,
      role,
      name: userData.name || op.name,
      monthKey,
      monthLabel: `${AR_MONTHS[m - 1]} ${y}`,
      isFixedSalary: isFixed,
      fixedSalary: isFixed ? Math.round(base.salary) : null,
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
      entries: entries
        .slice()
        .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0))
        .map(e => ({ type: e.type as PayrollEntryType, amount: Math.round(e.amount), reason: e.reason || '' })),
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
