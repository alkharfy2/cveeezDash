'use client';

import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ds';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Calendar } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, where, Timestamp } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import type { Task, PaymentBreakdown } from '@/lib/types';
import {
  DollarSign,
  TrendingUp,
  TrendingDown,
  Users,
  FileText,
  Calendar as CalendarIcon,
  RefreshCw,
  AlertCircle,
  Wallet,
  PiggyBank,
  Percent,
} from 'lucide-react';
import {
  format,
  isWithinInterval,
} from 'date-fns';
import { ar } from 'date-fns/locale';
import { toDate } from '@/lib/date-utils';
import { businessYmd, businessStartOfDayMsForYmd, businessWeekday } from '@/lib/tz';
import {
  countsAsRevenue,
  buildUserPayout,
  getMonthModel,
  toPayrollTasks,
  type MonthAggregates,
} from '@/lib/payroll';
import { resolveSalaryTypeForMonth, type EmployeeConfigInput } from '@/lib/attendance/employee-config';
import { useAttendanceSettings } from '@/hooks/use-attendance-settings';
import type { User as AppUser } from '@/lib/types';
import { doc as fsDoc, getDoc } from 'firebase/firestore';
import { getAdSpendByDateRange } from '@/lib/facebook-ads-service';

function PageSkeleton() {
  return (
    <div className="min-w-0 space-y-6 text-text">
      <Skeleton className="h-12 w-full" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </div>
      <Skeleton className="h-96" />
    </div>
  );
}

type DateRangeType = 'today' | 'week' | 'month' | 'custom';

export default function DailyProfitsPage() {
  const { user, loading: userLoading } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  // State
  const [dateRangeType, setDateRangeType] = useState<DateRangeType>('today');
  const [customStartDate, setCustomStartDate] = useState<Date | undefined>(new Date());
  const [customEndDate, setCustomEndDate] = useState<Date | undefined>(new Date());
  const [manualAdSpend, setManualAdSpend] = useState<string>('');
  const [fbAdSpend, setFbAdSpend] = useState<number | null>(null);
  const [loadingAdSpend, setLoadingAdSpend] = useState(false);
  const [fbError, setFbError] = useState<string | null>(null);

  // التحقق من الصلاحيات - المدير فقط
  const hasAccess = user?.role === 'admin';

  // حساب نطاق التاريخ — مثبّت على توقيت القاهرة.
  //
  // كان بيستخدم حدود date-fns المحلية (startOfDay/startOfMonth… بتوقيت متصفّح المستخدم)
  // بينما صفحة المحاسبة اللي بتحتضن الصفحة دي كتاب بتحسب الشهر بـ businessYmd (القاهرة).
  // يعني لأدمن على جهاز مش بتوقيت القاهرة، مهمة اتعملت قرب منتصف الليل كانت بتقع في
  // يوم/شهر مختلف في التابين، وطلب مصروف فيسبوك كان بينزاح باليوم نفسه عند حدود الشهر.
  const dateRange = useMemo(() => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const startOfYmd = (ymd: string) => new Date(businessStartOfDayMsForYmd(ymd));
    // نهاية اليوم = بداية اليوم اللي بعده − 1ms.
    // مهم: بنجيب «اليوم اللي بعده» بالتقويم مش بإضافة 24 ساعة. مصر بتطبق توقيت صيفي،
    // فاليوم بيبقى 23 أو 25 ساعة مرتين في السنة — وإضافة 24 ساعة ثابتة كانت بتسرّب ساعة
    // من اليوم اللي بعده في يوم التقديم، وبتقص آخر ساعة في يوم التأخير. الإضافة 36 ساعة
    // بتقع دايماً وسط اليوم التالي مهما كان الإزاحة، فالتقويم بيطلع صح.
    const nextYmdOf = (ymd: string) => businessYmd(businessStartOfDayMsForYmd(ymd) + 36 * 60 * 60 * 1000);
    const endOfYmd = (ymd: string) => new Date(businessStartOfDayMsForYmd(nextYmdOf(ymd)) - 1);
    // التاريخ اللي المستخدم دوس عليه في التقويم يتقرا بحقوله المحلية عشان نحترم اليوم
    // اللي اختاره هو، وبعدين نحوّله لحدود القاهرة.
    const pickedYmd = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const nowMs = Date.now();
    const todayYmd = businessYmd(nowMs);

    switch (dateRangeType) {
      case 'today':
        return { start: startOfYmd(todayYmd), end: endOfYmd(todayYmd), startYmd: todayYmd, endYmd: todayYmd };
      case 'week': {
        // الأسبوع يبدأ من السبت (بتوقيت القاهرة)
        const ORDER = ['saturday', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
        const back = Math.max(0, ORDER.indexOf(businessWeekday(nowMs)));
        // نطرح/نضيف الأيام من منتصف اليوم (12 ظهراً) مش من منتصف الليل، عشان إزاحة
        // التوقيت الصيفي ما تنقلش الحساب ليوم قبله أو بعده.
        const noonToday = businessStartOfDayMsForYmd(todayYmd) + 12 * 60 * 60 * 1000;
        const startYmd = businessYmd(noonToday - back * DAY_MS);
        const startMs = businessStartOfDayMsForYmd(startYmd);
        const endYmd = businessYmd(startMs + 6 * DAY_MS + 12 * 60 * 60 * 1000);
        return { start: startOfYmd(startYmd), end: endOfYmd(endYmd), startYmd, endYmd };
      }
      case 'month': {
        const [y, m] = todayYmd.split('-').map(Number);
        const firstYmd = `${y}-${String(m).padStart(2, '0')}-01`;
        const nextY = m === 12 ? y + 1 : y;
        const nextM = m === 12 ? 1 : m + 1;
        const nextFirstYmd = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
        const endMs = businessStartOfDayMsForYmd(nextFirstYmd) - 1;
        return { start: startOfYmd(firstYmd), end: new Date(endMs), startYmd: firstYmd, endYmd: businessYmd(endMs) };
      }
      case 'custom': {
        const startYmd = customStartDate ? pickedYmd(customStartDate) : todayYmd;
        const endYmd = customEndDate ? pickedYmd(customEndDate) : todayYmd;
        return { start: startOfYmd(startYmd), end: endOfYmd(endYmd), startYmd, endYmd };
      }
    }
  }, [dateRangeType, customStartDate, customEndDate]);

  // جلب مهام الفترة المحددة فقط (نطاق createdAt) بدل تحميل المجموعة كلها — يقلّل قراءات Firestore بشدة.
  // نفلتر بـ createdAt (زي صفحة المحاسبة) فالخادم والعميل متطابقين ومفيش مهام بتتفلتر بالغلط.
  const tasksQuery = useMemo(() => {
    if (!firestore || !dateRange) return null;
    return query(
      collection(firestore, 'tasks'),
      where('createdAt', '>=', Timestamp.fromDate(dateRange.start)),
      where('createdAt', '<=', Timestamp.fromDate(dateRange.end)),
    );
  }, [firestore, dateRange]);

  const { data: allTasks, loading: tasksLoading } = useCollection<Task>(tasksQuery);

  // الموظفون (مصممين/مودريتورات) — مطلوبين لحساب الأنصبة الحقيقية بنسبة كل موظف
  // ومرتبه الثابت، بدل القسمة الثابتة 20/30/50 اللي كانت بتتجاهلهم.
  const usersQuery = useMemo(() => {
    if (!firestore || !hasAccess) return null;
    return query(collection(firestore, 'users'), where('role', 'in', ['designer', 'moderator']));
  }, [firestore, hasAccess]);
  const { data: staffUsers } = useCollection<AppUser>(usersQuery);

  // شرائح العمولة لنظام «ثابت + عمولة» — نفس مصدر صفحة المحاسبة وصفحة المرتب.
  const { settings: attendanceSettings } = useAttendanceSettings(hasAccess);

  // مصاريف الشهر الإضافية من مستند المحاسبة — المحاسبة بتحسبها ضمن التكاليف وهذا التاب
  // كان بيتجاهلها، فـ«صافي الربح» هنا كان دايماً أعلى منه في المحاسبة لنفس الشهر.
  // بتتقري لعرض «هذا الشهر» فقط: مبلغ شهري مالوش معنى ليوم/أسبوع.
  const [monthAdditionalCosts, setMonthAdditionalCosts] = useState(0);
  useEffect(() => {
    if (!firestore || !hasAccess || dateRangeType !== 'month') { setMonthAdditionalCosts(0); return; }
    let cancelled = false;
    const ymd = businessYmd(Date.now());
    const monthKey = ymd.slice(0, 7);
    getDoc(fsDoc(firestore, 'salaries', monthKey))
      .then(snap => {
        if (cancelled) return;
        const d = snap.exists() ? (snap.data() as { additionalCosts?: number }) : null;
        setMonthAdditionalCosts(Math.max(0, d?.additionalCosts || 0));
      })
      .catch(() => { if (!cancelled) setMonthAdditionalCosts(0); });
    return () => { cancelled = true; };
  }, [firestore, hasAccess, dateRangeType]);

  // جلب مصروفات الإعلان من Facebook (الـ route بيتعامل مع غياب الإعداد بأمان)
  const fetchFacebookAdSpend = useCallback(async () => {
    setLoadingAdSpend(true);
    setFbError(null);

    try {
      // نستخدم سلاسل القاهرة المحسوبة مع النطاق — `format` محلية وكانت بتزحلق
      // اليوم عند الحدود لو جهاز الأدمن مش على توقيت القاهرة.
      const result = await getAdSpendByDateRange(dateRange.startYmd, dateRange.endYmd);

      if (result) {
        setFbAdSpend(result.spend);
      } else {
        setFbError('فشل في جلب بيانات الإعلان من Facebook — استخدم الإدخال اليدوي');
      }
    } catch (error) {
      console.error('Error fetching FB ad spend:', error);
      setFbError('حدث خطأ أثناء جلب بيانات الإعلان');
    } finally {
      setLoadingAdSpend(false);
    }
  }, [dateRange]);

  // جلب مصروفات الإعلان عند تغيير النطاق
  useEffect(() => {
    if (hasAccess) {
      fetchFacebookAdSpend();
    }
  }, [hasAccess, dateRange, fetchFacebookAdSpend]);

  // تصفية المهام حسب النطاق الزمني
  const filteredTasks = useMemo(() => {
    if (!allTasks) return [];

    return allTasks.filter((task) => {
      // المصدر الموحّد (payroll.ts): يستبعد غير المدفوع، والقيم السالبة، والمهام الملغية.
      // الصفحة دي بتترندر جوه accounting كتاب «الأرباح اليومية»، فأي اختلاف في الشرط ده
      // بيدي رقمين مختلفين لنفس الشهر على نفس الشاشة.
      if (!countsAsRevenue(task)) return false;

      if (!task.createdAt) return false;

      const taskDate = toDate(task.createdAt);
      return isWithinInterval(taskDate, { start: dateRange.start, end: dateRange.end });
    });
  }, [allTasks, dateRange]);

  // المرتبات الثابتة شهرية — تدخل الحساب في عرض «هذا الشهر» فقط.
  const includeFixedSalaries = dateRangeType === 'month';

  // حساب الإحصائيات
  const stats = useMemo(() => {
    // إجمالي الإيرادات
    const totalRevenue = filteredTasks.reduce(
      (sum, task) => sum + (task.financialPaid || 0),
      0
    );

    // عدد العملاء الفريدين
    const uniqueClients = new Set(filteredTasks.map((t) => t.clientPhone || t.clientName));
    const clientsCount = uniqueClients.size;

    // عدد المهام
    const tasksCount = filteredTasks.length;

    // مصروف الإعلان (من Facebook أو يدوي)
    const adSpend = fbAdSpend !== null ? fbAdSpend : parseFloat(manualAdSpend) || 0;

    // مصروف الإعلان + 18% ضريبة
    const adSpendWithVAT = adSpend * 1.18;

    // مجمّع التكاليف = الإعلان شامل الضريبة + مصاريف الشهر الإضافية (لعرض الشهر) —
    // نفس تعريف المحاسبة، فـ«صافي الربح» بقى نفس الرقم في التابين.
    const totalCostPool = adSpendWithVAT + monthAdditionalCosts;

    // صافي الربح (يمكن أن يكون سالب = خسارة)
    const netProfit = totalRevenue - totalCostPool;
    const isLoss = netProfit < 0;

    // ✅ الأنصبة الحقيقية — نفس معادلة المحاسبة بالحرف (buildUserPayout):
    // نسبة كل موظف (المخصصة أو الافتراضية)، توزيع الإعلان بنسبة إيراد كل موظف،
    // التصفير في الخسارة، ومكافأة التقييم. القسمة الثابتة 20/30/50 القديمة كانت
    // بتتجاهل كل ده فبتدي «ربح مالك» مختلف عن المحاسبة على نفس الشاشة (قرار المالك:
    // التاب يعرض الأرقام الحقيقية).
    const model = getMonthModel(
      Number(businessYmd(Date.now()).slice(0, 4)),
      Number(businessYmd(Date.now()).slice(5, 7)),
    );
    const agg: MonthAggregates = {
      totalMonthRevenue: totalRevenue,
      totalCostPool,
      adCostPerTask: tasksCount > 0 ? totalCostPool / tasksCount : 0,
      isLoss,
      model,
    };

    let designerShare = 0;
    let moderatorShare = 0;
    let fixedSalariesTotal = 0;
    const monthKeyNow = businessYmd(Date.now()).slice(0, 7);
    const payrollTasks = toPayrollTasks(filteredTasks);
    for (const u of staffUsers || []) {
      const uid = u.uid || u.id;
      const role = u.role as 'designer' | 'moderator';
      const userTasks = payrollTasks.filter(t => (role === 'designer' ? t.designerId : t.moderatorId) === uid);
      const resolved = resolveSalaryTypeForMonth(u as unknown as EmployeeConfigInput, monthKeyNow);
      const payout = buildUserPayout({
        userId: uid,
        userName: u.name || '',
        role,
        userTasks,
        customPercentage: u.customPercentage,
        salaryType: resolved.salaryType,
        fixedSalary: resolved.fixedSalary,
        commissionTiers: attendanceSettings.commissionTiers,
        commissionMode: attendanceSettings.commissionMode,
        agg,
      });
      if (payout.isFixedSalary) {
        // مرتب شهري — بيتحسب في عرض «هذا الشهر» فقط؛ ليوم أو أسبوع مالوش نصيب يومي حقيقي.
        if (includeFixedSalaries) fixedSalariesTotal += payout.salary;
      } else if (payout.isFixedPlusCommission) {
        // ثابت + عمولة: الجزء الثابت شهري (زي المرتب الثابت)، والعمولة نصيب حقيقي
        // من ربح الفترة المعروضة — فبيتفصلوا، وإلا الشهري كان هيتحسب على اليوم.
        if (includeFixedSalaries) fixedSalariesTotal += payout.fixedBase || 0;
        const commission = payout.commission || 0;
        if (role === 'designer') designerShare += commission;
        else moderatorShare += commission;
      } else if (role === 'designer') {
        designerShare += payout.salary;
      } else {
        moderatorShare += payout.salary;
      }
    }

    // ربح المالك = الصافي − الأنصبة الفعلية (مش نسبة ثابتة) — أو الخسارة كاملة
    const ownerProfit = isLoss
      ? netProfit
      : netProfit - designerShare - moderatorShare - fixedSalariesTotal;

    return {
      totalRevenue,
      clientsCount,
      tasksCount,
      adSpend,
      adSpendWithVAT,
      additionalCosts: monthAdditionalCosts,
      netProfit,
      isLoss,
      moderatorShare,
      designerShare,
      fixedSalariesTotal,
      includeFixedSalaries,
      ownerProfit,
    };
  }, [filteredTasks, fbAdSpend, manualAdSpend, staffUsers, monthAdditionalCosts, includeFixedSalaries, attendanceSettings]);

  // تفصيل طرق الدفع
  const paymentBreakdown = useMemo((): PaymentBreakdown[] => {
    const breakdown: Record<string, { amount: number; count: number }> = {};

    filteredTasks.forEach((task) => {
      if (!task.financialPaid) return;

      // مبلغ الطريقة التانية: الفعلي المخزّن (paymentAmount2) لو موجود — التقسيم نص-نص
      // يفضل fallback للمهام الأقدم من الحقل بس. القسمة العمياء كانت بتخلي مراجعة الخزنة
      // تطارد فروقات وهمية (1000 كاش + 500 فودافون كانت بتظهر 750/750).
      const method2Amount = task.paymentMethod2
        ? Math.min(
            task.financialPaid,
            task.paymentAmount2 != null ? Math.max(0, task.paymentAmount2) : task.financialPaid / 2,
          )
        : 0;
      const method1Amount = task.financialPaid - method2Amount;

      // الدفعة الأولى
      if (task.paymentMethod && method1Amount > 0) {
        const method = task.paymentMethod;
        if (!breakdown[method]) {
          breakdown[method] = { amount: 0, count: 0 };
        }
        breakdown[method].amount += method1Amount;
        breakdown[method].count += 1;
      }

      // الدفعة الثانية
      if (task.paymentMethod2 && method2Amount > 0) {
        const method = task.paymentMethod2;
        if (!breakdown[method]) {
          breakdown[method] = { amount: 0, count: 0 };
        }
        breakdown[method].amount += method2Amount;
        breakdown[method].count += 1;
      }
    });

    return Object.entries(breakdown)
      .map(([method, data]) => ({
        method,
        amount: data.amount,
        count: data.count,
      }))
      .sort((a, b) => b.amount - a.amount);
  }, [filteredTasks]);

  // إعادة التوجيه إذا لم يكن لديه صلاحية
  useEffect(() => {
    if (!userLoading && user && !hasAccess) {
      router.push('/dashboard');
    }
  }, [userLoading, user, hasAccess, router]);

  if (userLoading || tasksLoading) {
    return <PageSkeleton />;
  }

  if (!user || !hasAccess) {
    return <PageSkeleton />;
  }

  const currentAdSpend = fbAdSpend !== null ? fbAdSpend : parseFloat(manualAdSpend) || 0;

  return (
    <div className="min-w-0 space-y-6 text-text">
      {/* Header */}
      <PageHeader
        title="الأرباح اليومية"
        description="تتبع الإيرادات والأرباح حسب الفترة الزمنية"
        actions={
          /* فلاتر الفترة */
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={dateRangeType}
              onValueChange={(v: DateRangeType) => setDateRangeType(v)}
            >
              <SelectTrigger className="min-w-0 border-border bg-surface text-text focus-visible:ring-primary w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="border-border bg-surface text-text">
                <SelectItem value="today">اليوم</SelectItem>
                <SelectItem value="week">هذا الأسبوع</SelectItem>
                <SelectItem value="month">هذا الشهر</SelectItem>
                <SelectItem value="custom">مدة محددة</SelectItem>
              </SelectContent>
            </Select>

            {dateRangeType === 'custom' && (
              <div className="flex flex-wrap items-center gap-2">
                <Popover>
                  <PopoverTrigger asChild>
                    <Button className="border-border bg-surface text-text hover:bg-surface/80 hover:text-text" variant="outline" size="sm">
                      <CalendarIcon className="h-4 w-4 ms-2" />
                      {customStartDate
                        ? format(customStartDate, 'dd/MM/yyyy')
                        : 'من'}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="border-border bg-surface text-text w-auto p-0">
                    <Calendar
                      mode="single"
                      selected={customStartDate}
                      onSelect={setCustomStartDate}
                      locale={ar}
                    />
                  </PopoverContent>
                </Popover>

                <span className="text-text-muted">إلى</span>

                <Popover>
                  <PopoverTrigger asChild>
                    <Button className="border-border bg-surface text-text hover:bg-surface/80 hover:text-text" variant="outline" size="sm">
                      <CalendarIcon className="h-4 w-4 ms-2" />
                      {customEndDate
                        ? format(customEndDate, 'dd/MM/yyyy')
                        : 'إلى'}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="border-border bg-surface text-text w-auto p-0">
                    <Calendar
                      mode="single"
                      selected={customEndDate}
                      onSelect={setCustomEndDate}
                      locale={ar}
                    />
                  </PopoverContent>
                </Popover>
              </div>
            )}
          </div>
        }
      />

      {/* عرض الفترة المحددة */}
      <div className="text-sm text-text-muted border border-border bg-surface/50 px-4 py-3 rounded-xl">
        الفترة: من{' '}
        <span className="font-medium text-text">
          {format(dateRange.start, 'dd MMMM yyyy', { locale: ar })}
        </span>{' '}
        إلى{' '}
        <span className="font-medium text-text">
          {format(dateRange.end, 'dd MMMM yyyy', { locale: ar })}
        </span>
      </div>

      {/* إدخال مصروف الإعلان */}
      <Card className="min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm">
        <CardHeader className="p-5">
          <CardTitle className="flex items-center gap-2">
            <TrendingDown className="h-5 w-5 text-danger" />
            مصروف الإعلان
          </CardTitle>
        </CardHeader>
        <CardContent className="p-5 pt-0">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Facebook API */}
            <div className="space-y-2">
              <Label>من Facebook (تلقائي)</Label>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  value={fbAdSpend !== null ? fbAdSpend.toString() : ''}
                  readOnly
                  placeholder="غير متاح"
                  className="min-w-0 border-border bg-surface text-text focus-visible:ring-primary bg-surface/50"
                />
                <Button className="border-border bg-surface text-text hover:bg-surface/80 hover:text-text"
                  variant="outline"
                  size="icon"
                  onClick={fetchFacebookAdSpend}
                  disabled={loadingAdSpend}
                >
                  <RefreshCw
                    className={`h-4 w-4 ${loadingAdSpend ? 'animate-spin' : ''} `}
                  />
                </Button>
              </div>
              {fbError && (
                <p className="text-xs text-warning flex items-center gap-1">
                  <AlertCircle className="h-3 w-3" />
                  {fbError}
                </p>
              )}
            </div>

            {/* إدخال يدوي */}
            <div className="space-y-2">
              <Label>إدخال يدوي (جنيه)</Label>
              <Input className="min-w-0 border-border bg-surface text-text focus-visible:ring-primary"
                type="number"
                value={manualAdSpend}
                onChange={(e) => setManualAdSpend(e.target.value)}
                placeholder="أدخل مصروف الإعلان"
                disabled={fbAdSpend !== null}
              />
              {fbAdSpend !== null && (
                <p className="text-xs text-text-muted">
                  يتم استخدام قيمة Facebook تلقائياً
                </p>
              )}
            </div>
          </div>

          {/* حساب الضريبة */}
          {currentAdSpend > 0 && (
            <div className="mt-4 p-3.5 rounded-xl border border-border bg-surface/70 space-y-2 text-text text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>مصروف الإعلان</span>
                <span className="font-medium">
                  {currentAdSpend.toLocaleString()} جنيه
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm mt-1">
                <span>+ ضريبة القيمة المضافة (18%)</span>
                <span className="font-medium">
                  {Math.round(currentAdSpend * 0.18).toLocaleString()} جنيه
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm mt-2 pt-2 border-t border-border">
                <span className="font-bold">إجمالي المصروف</span>
                <span className="font-bold text-danger">
                  {Math.round(stats.adSpendWithVAT).toLocaleString()} جنيه
                </span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* KPI Cards الرئيسية */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* إجمالي الإيراد */}
        <Card className="min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm">
          <CardContent className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm text-text-muted">إجمالي الإيراد</p>
                <p className="text-2xl tabular-nums font-bold mt-1">
                  {stats.totalRevenue.toLocaleString()}
                </p>
                <p className="text-xs text-text-muted">جنيه</p>
              </div>
              <div className="p-3 rounded-full bg-success text-primary-foreground">
                <DollarSign className="h-6 w-6" />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* مصروف الإعلان */}
        <Card className="min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm">
          <CardContent className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm text-text-muted">مصروف الإعلان</p>
                <p className="text-2xl tabular-nums font-bold mt-1 text-danger">
                  {Math.round(stats.adSpendWithVAT).toLocaleString()}
                </p>
                <p className="text-xs text-text-muted">شامل الضريبة</p>
              </div>
              <div className="p-3 rounded-full bg-danger text-primary-foreground">
                <TrendingDown className="h-6 w-6" />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* صافي الربح / الخسارة */}
        <Card className={`min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm ${stats.isLoss ? 'ring-1 ring-danger/20' : ''}`}>
          <CardContent className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm text-text-muted">
                  {stats.isLoss ? 'صافي الخسارة' : 'صافي الربح'}
                </p>
                <p className={`text-2xl tabular-nums font-bold mt-1 ${stats.isLoss ? 'text-danger' : 'text-success'} `}>
                  {stats.isLoss ? '-' : ''}{Math.abs(Math.round(stats.netProfit)).toLocaleString()}
                </p>
                <p className="text-xs text-text-muted">جنيه</p>
              </div>
              <div className={`p-3 rounded-full text-primary-foreground ${stats.isLoss ? 'bg-danger' : 'bg-success'}`}>
                {stats.isLoss ? <TrendingDown className="h-6 w-6" /> : <TrendingUp className="h-6 w-6" />}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* عدد العملاء */}
        <Card className="min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm">
          <CardContent className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm text-text-muted">عدد العملاء</p>
                <p className="text-2xl tabular-nums font-bold mt-1">{stats.clientsCount}</p>
                <p className="text-xs text-text-muted">
                  {stats.tasksCount} مهمة
                </p>
              </div>
              <div className="p-3 rounded-full bg-primary text-primary-foreground">
                <Users className="h-6 w-6" />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* توزيع الأرباح */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* نسبة المودريتور */}
        <Card className="min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm">
          <CardContent className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm text-text-muted flex items-center gap-1">
                  <Percent className="h-3 w-3" />
                  نسبة المودريتور
                </p>
                <p className="text-2xl tabular-nums font-bold mt-1 text-warning">
                  {Math.round(stats.moderatorShare).toLocaleString()}
                </p>
                <p className="text-xs text-text-muted">بنسبة كل مودريتور الفعلية — نفس حساب المحاسبة</p>
              </div>
              <div className="p-3 rounded-full bg-warning text-primary-foreground">
                <Wallet className="h-6 w-6" />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* نسبة المصمم */}
        <Card className="min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm">
          <CardContent className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm text-text-muted flex items-center gap-1">
                  <Percent className="h-3 w-3" />
                  نسبة المصمم
                </p>
                <p className="text-2xl tabular-nums font-bold mt-1 text-primary">
                  {Math.round(stats.designerShare).toLocaleString()}
                </p>
                <p className="text-xs text-text-muted">بنسبة كل مصمم الفعلية — نفس حساب المحاسبة</p>
              </div>
              <div className="p-3 rounded-full bg-primary text-primary-foreground">
                <Wallet className="h-6 w-6" />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ربح/خسارة المالك */}
        <Card className={`min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm ${stats.isLoss ? 'ring-1 ring-danger/20' : 'ring-1 ring-success/20'}`}>
          <CardContent className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm text-text-muted flex items-center gap-1">
                  <PiggyBank className="h-3 w-3" />
                  {stats.isLoss ? 'خسارة المالك' : 'ربح المالك'}
                </p>
                <p className={`text-2xl tabular-nums font-bold mt-1 ${stats.isLoss ? 'text-danger' : 'text-success'} `}>
                  {stats.isLoss ? '-' : ''}{Math.abs(Math.round(stats.ownerProfit)).toLocaleString()}
                </p>
                <p className="text-xs text-text-muted">
                  {stats.isLoss
                    ? 'الخسارة الكاملة'
                    : stats.includeFixedSalaries
                      ? `الصافي بعد الأنصبة الفعلية${stats.fixedSalariesTotal > 0 ? ` والمرتبات الثابتة (${Math.round(stats.fixedSalariesTotal).toLocaleString()})` : ''}`
                      : 'الصافي بعد الأنصبة الفعلية — غير شامل المرتبات الثابتة (شهرية)'}
                </p>
              </div>
              <div className={`p-3 rounded-full text-primary-foreground ${stats.isLoss ? 'bg-danger' : 'bg-success'}`}>
                <PiggyBank className="h-6 w-6" />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* جدول طرق الدفع */}
      <Card className="min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm">
        <CardHeader className="p-5">
          <CardTitle className="flex items-center gap-2">
            <FileText className="h-5 w-5" />
            تفصيل طرق الدفع
          </CardTitle>
        </CardHeader>
        <CardContent className="p-5 pt-0">
          {paymentBreakdown.length === 0 ? (
            <div className="text-center py-8 text-text-muted">
              <Wallet className="h-12 w-12 mx-auto mb-4 opacity-50" />
              <p>لا توجد معاملات في هذه الفترة</p>
            </div>
          ) : (
            <div className="min-w-0 max-w-full overflow-x-auto rounded-xl border border-border bg-surface shadow-sm">
            <Table className="w-full text-start tabular-nums">
              <TableHeader className="bg-surface/80 [&_tr]:border-border">
                <TableRow className="border-border hover:bg-surface/80">
                  <TableHead className="text-start font-semibold text-text-muted text-xs border-border py-3 px-4">طريقة الدفع</TableHead>
                  <TableHead className="text-start font-semibold text-text-muted text-xs border-border py-3 px-4 text-center">عدد المعاملات</TableHead>
                  <TableHead className="text-start font-semibold text-text-muted text-xs border-border py-3 px-4 text-end">المبلغ</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paymentBreakdown.map((item) => (
                  <TableRow className="border-border hover:bg-surface/80" key={item.method}>
                    <TableCell className="py-3 px-4 text-text border-border tabular-nums text-sm font-medium">{item.method}</TableCell>
                    <TableCell className="py-3 px-4 text-text border-border tabular-nums text-sm text-center">{item.count}</TableCell>
                    <TableCell className="py-3 px-4 text-text border-border tabular-nums text-sm text-end font-bold">
                      {Math.round(item.amount).toLocaleString()} جنيه
                    </TableCell>
                  </TableRow>
                ))}
                {/* الإجمالي */}
                <TableRow className="border-border hover:bg-surface/80 bg-surface font-bold border-t-2 border-border">
                  <TableCell className="py-3 px-4 text-text border-border tabular-nums text-sm">الإجمالي</TableCell>
                  <TableCell className="py-3 px-4 text-text border-border tabular-nums text-sm text-center">
                    {paymentBreakdown.reduce((sum, item) => sum + item.count, 0)}
                  </TableCell>
                  <TableCell className="py-3 px-4 text-text border-border tabular-nums text-sm text-end">
                    {stats.totalRevenue.toLocaleString()} جنيه
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ملخص الحسابات */}
      <Card className="min-w-0 rounded-2xl border-border bg-surface text-text shadow-sm">
        <CardHeader className="p-5">
          <CardTitle>ملخص الحسابات</CardTitle>
          <p className="text-xs text-text-muted mt-1">
            ملاحظة: ده صافي بعد مصروف الإعلان بس. صفحة المحاسبة ممكن تخصم "مصاريف إضافية" كمان، فالأرقام هناك ممكن تختلف.
          </p>
        </CardHeader>
        <CardContent className="p-5 pt-0">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-border">
              <span className="text-text-muted">إجمالي الإيراد</span>
              <span className="font-bold text-success">
                +{stats.totalRevenue.toLocaleString()} جنيه
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-border">
              <span className="text-text-muted">
                مصروف الإعلان (شامل 18% ضريبة)
              </span>
              <span className="font-bold text-danger">
                -{Math.round(stats.adSpendWithVAT).toLocaleString()} جنيه
              </span>
            </div>
            <div className={`flex flex-wrap items-center justify-between gap-2 py-2 border-b border-border ${stats.isLoss ? 'bg-surface -mx-3 px-3 rounded' : ''} `}>
              <span className="text-text-muted">
                {stats.isLoss ? 'صافي الخسارة' : 'صافي الربح'}
              </span>
              <span className={`font-bold ${stats.isLoss ? 'text-danger' : 'text-success'} `}>
                {stats.isLoss ? '-' : ''}{Math.abs(Math.round(stats.netProfit)).toLocaleString()} جنيه
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-border ps-4">
              <span className="text-text-muted">← نسبة المودريتور (20%)</span>
              <span className="font-medium text-warning">
                {Math.round(stats.moderatorShare).toLocaleString()} جنيه
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-border ps-4">
              <span className="text-text-muted">← نسبة المصمم (30%)</span>
              <span className="font-medium text-primary">
                {Math.round(stats.designerShare).toLocaleString()} جنيه
              </span>
            </div>
            <div className={`flex flex-wrap items-center justify-between gap-2 py-3 rounded-lg px-3 -mx-3 ${stats.isLoss ? 'bg-surface' : 'bg-surface'} `}>
              <span className="font-bold">
                {stats.isLoss ? '← خسارة المالك' : '← ربح المالك (50%)'}
              </span>
              <span className={`font-bold text-xl tabular-nums ${stats.isLoss ? 'text-danger' : 'text-success'} `}>
                {stats.isLoss ? '-' : ''}{Math.abs(Math.round(stats.ownerProfit)).toLocaleString()} جنيه
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}



