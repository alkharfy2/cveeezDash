'use client'

import { isAfter, isBefore, isSameDay, isSameMonth, isWithinInterval, startOfDay, startOfMonth, subDays, subMonths, endOfMonth } from "date-fns";
import React, { useMemo, useState, useEffect } from 'react';
import type { Task, User } from "@/lib/types";

type ProcessedTask = Omit<Task, 'createdAt' | 'updatedAt' | 'dueDate' | 'completedAt' | 'taskDate'> & {
  createdAt: Date;
  updatedAt: Date;
  dueDate: Date;
  completedAt: Date | undefined;
  taskDate: Date;
};
import FinancialCard from "@/components/dashboard/financial-card";
import KpiCard from "@/components/dashboard/kpi-card";
import RecentTasks from "@/components/dashboard/recent-tasks";
import DueSoonTasks from "@/components/dashboard/due-soon-tasks";
import { PointsCard } from "@/components/dashboard/leaderboard";
import { Wallet, History, CreditCard, Target, BriefcaseBusiness, Clock, CalendarCheck, CheckCircle, TrendingUp, PlusCircle, Palette, Trophy, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCollection, useFirestore } from "@/firebase";
import { collection, query, where, Timestamp, doc, onSnapshot } from "firebase/firestore";
import { Skeleton } from "@/components/ui/skeleton";
import Link from "next/link";
import { useLanguage } from "@/contexts/LanguageContext";

const MONTHLY_TARGET = 15000; // Designer monthly target

// النسبة الافتراضية للمصمم (30% من صافي الربح)
const DEFAULT_DESIGNER_PERCENTAGE = 30;

function TaskSkeleton() {
  return (
    <div className="flex flex-col gap-4 sm:gap-8">
      <div className="flex justify-between items-center">
        <div>
          <Skeleton className="h-9 w-full sm:w-72 mb-2" />
          <Skeleton className="h-5 w-full sm:w-96" />
        </div>
        <Skeleton className="h-10 w-32" />
      </div>
       <section aria-labelledby="financials-title">
        <h2 id="financials-title" className="sr-only">Financials</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
        </div>
      </section>
      <section aria-labelledby="kpis-title">
        <h2 id="kpis-title" className="sr-only">Key Performance Indicators</h2>
        <div className="grid grid-cols-2 gap-2 sm:gap-3 md:gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      </section>
      <section className="grid grid-cols-1 gap-4 sm:gap-8 lg:grid-cols-2">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </section>
    </div>
  );
}


export default function DesignerDashboard({ user }: { user: User }) {
  const firestore = useFirestore();
  const { t } = useLanguage();

  // State للرواتب المحفوظة من collection salaries
  const [currentMonthSalary, setCurrentMonthSalary] = useState<number | null>(null);
  const [previousMonthSalary, setPreviousMonthSalary] = useState<number | null>(null);
  const [salariesLoading, setSalariesLoading] = useState(true);

  const tasksQuery = useMemo(() => {
    if (!firestore || !user) return null;
    return query(
      collection(firestore, 'tasks'),
      where('designerId', '==', user.uid)
    );
  }, [firestore, user]);

  const { data: tasks, loading: tasksLoading } = useCollection<Task>(tasksQuery);

  // جلب الرواتب من document المستخدم مباشرة (تم حفظها من صفحة المحاسبة)
  useEffect(() => {
    if (!firestore || !user) {
      setSalariesLoading(false);
      return;
    }

    // نستمع لتحديثات document المستخدم للحصول على الرواتب المحفوظة
    const userRef = doc(firestore, 'users', user.uid);
    
    const unsubscribe = onSnapshot(userRef, (docSnap) => {
      if (docSnap.exists()) {
        const userData = docSnap.data();
        const salaries = userData.salaries || {};
        
        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1;
        const prevMonth = currentMonth === 1 ? 12 : currentMonth - 1;
        const prevYear = currentMonth === 1 ? currentYear - 1 : currentYear;

        const currentSalaryId = `${currentYear}-${currentMonth.toString().padStart(2, '0')}`;
        const prevSalaryId = `${prevYear}-${prevMonth.toString().padStart(2, '0')}`;

        // راتب الشهر الحالي
        if (salaries[currentSalaryId]) {
          setCurrentMonthSalary(salaries[currentSalaryId].salary || 0);
        } else {
          setCurrentMonthSalary(null);
        }

        // راتب الشهر السابق
        if (salaries[prevSalaryId]) {
          setPreviousMonthSalary(salaries[prevSalaryId].salary || 0);
        } else {
          setPreviousMonthSalary(null);
        }
      }
      setSalariesLoading(false);
    }, (error) => {
      console.error('Error fetching user salaries:', error);
      setSalariesLoading(false);
    });

    return () => unsubscribe();
  }, [firestore, user]);

  const designerTasks = useMemo(() => {
    if (!tasks) return [];
    // The useCollection hook returns documents with Firestore Timestamps.
    // We convert them to JavaScript Date objects for easier manipulation with date-fns.
    return tasks.map(t => ({
      ...t,
      createdAt: t.createdAt instanceof Timestamp ? t.createdAt.toDate() : new Date(t.createdAt),
      updatedAt: t.updatedAt instanceof Timestamp ? t.updatedAt.toDate() : new Date(t.updatedAt),
      dueDate: t.dueDate instanceof Timestamp ? t.dueDate.toDate() : new Date(t.dueDate),
      completedAt: t.completedAt ? (t.completedAt instanceof Timestamp ? t.completedAt.toDate() : new Date(t.completedAt)) : undefined,
      taskDate: t.taskDate instanceof Timestamp ? t.taskDate.toDate() : new Date(t.taskDate),
    })) as ProcessedTask[];
  }, [tasks]);


  const financialCalculations = React.useMemo(() => {
    if (!designerTasks) return { currentMonthNet: 0, previousMonthNet: 0, currentMonthTotalPaid: 0, currentMonthCompleted: 0, targetProgress: 0, isEstimate: true };
    
    const now = new Date();
    const currentMonthStart = startOfMonth(now);
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const prevMonthStart = startOfMonth(subMonths(now, 1));
    const prevMonthEnd = endOfMonth(subMonths(now, 1));

    // استخدام الرواتب المحفوظة من collection salaries
    let currentMonthNet = currentMonthSalary ?? 0;
    let previousMonthNet = previousMonthSalary ?? 0;
    let currentMonthFromSaved = currentMonthSalary !== null;
    let previousMonthFromSaved = previousMonthSalary !== null;

    // حساب تقديري فقط للشهور التي ليس لها بيانات محفوظة
    // المهام المدفوعة للشهر الحالي
    const currentMonthTasks = designerTasks.filter(task => {
      if (!task.financialPaid || task.financialPaid === 0) return false;
      const createdAt = task.createdAt;
      return createdAt.getFullYear() === currentYear && createdAt.getMonth() + 1 === currentMonth;
    });
    
    // المهام المدفوعة للشهر السابق
    const prevMonthTasks = designerTasks.filter(task => {
      if (!task.financialPaid || task.financialPaid === 0) return false;
      const createdAt = task.createdAt;
      return isWithinInterval(createdAt, { start: prevMonthStart, end: prevMonthEnd });
    });
    
    // حساب تقديري للشهر الحالي (إذا لم تكن هناك بيانات محفوظة)
    if (!currentMonthFromSaved && currentMonthTasks.length > 0) {
      const totalRevenue = currentMonthTasks.reduce((sum, t) => sum + (t.financialPaid || 0), 0);
      const percentage = user?.customPercentage ?? DEFAULT_DESIGNER_PERCENTAGE;
      // ⚠️ هذا حساب تقديري بدون خصم الإعلان - سيتم تحديثه عند حفظ المحاسبة
      currentMonthNet = totalRevenue * (percentage / 100);
    }
    
    // حساب تقديري للشهر السابق (إذا لم تكن هناك بيانات محفوظة)
    if (!previousMonthFromSaved && prevMonthTasks.length > 0) {
      const totalRevenue = prevMonthTasks.reduce((sum, t) => sum + (t.financialPaid || 0), 0);
      const percentage = user?.customPercentage ?? DEFAULT_DESIGNER_PERCENTAGE;
      // ⚠️ هذا حساب تقديري بدون خصم الإعلان - سيتم تحديثه عند حفظ المحاسبة
      previousMonthNet = totalRevenue * (percentage / 100);
    }

    // حساب عدد المهام المكتملة للشهر الحالي
    const currentMonthCompleted = designerTasks.filter(t => {
      if (t.status !== 'done' || !t.completedAt) return false;
      return isSameMonth(t.completedAt, currentMonthStart);
    }).length;

    // حساب إجمالي المدفوع للشهر الحالي
    const currentMonthTotalPaid = designerTasks
      .filter(task => {
        if (!task.financialPaid) return false;
        const createdAt = task.createdAt;
        return createdAt.getFullYear() === currentYear && createdAt.getMonth() + 1 === currentMonth;
      })
      .reduce((sum, t) => sum + (t.financialPaid || 0), 0);

    // هل البيانات تقديرية أم من المحاسبة
    const isEstimate = !currentMonthFromSaved || !previousMonthFromSaved;

    return {
      currentMonthNet,
      previousMonthNet,
      currentMonthTotalPaid,
      currentMonthCompleted,
      targetProgress: (currentMonthNet / MONTHLY_TARGET) * 100,
      isEstimate,
    };
  }, [designerTasks, currentMonthSalary, previousMonthSalary, user]);

  const kpiCalculations = React.useMemo(() => {
    if (!designerTasks) return { inProgress: 0, overdue: 0, todayDeliveries: 0, doneLast7Days: 0, totalAssigned: 0 };
    const now = new Date();
    const sevenDaysAgo = subDays(now, 7);
    const startOfToday = startOfDay(now);

    const inProgress = designerTasks.filter(t => t.status === 'in_progress').length;
    const overdue = designerTasks.filter(t => !['done', 'cancelled'].includes(t.status) && isBefore(new Date(t.dueDate), now)).length;
    const todayDeliveries = designerTasks.filter(t => t.completedAt && isSameDay(new Date(t.completedAt), startOfToday)).length;
    const doneLast7Days = designerTasks.filter(t => t.completedAt && isAfter(new Date(t.completedAt), sevenDaysAgo)).length;
    const totalAssigned = designerTasks.length;

    return { inProgress, overdue, todayDeliveries, doneLast7Days, totalAssigned };
  }, [designerTasks]);

  const dueSoonTasks = React.useMemo(() => {
    if (!designerTasks) return [];
    return designerTasks
      .filter(t => !['done', 'cancelled'].includes(t.status))
      .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime())
      .slice(0, 10);
  }, [designerTasks]);

  const recentTasks = React.useMemo(() => {
    if (!designerTasks) return [];
    return designerTasks
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 10);
  }, [designerTasks]);

  // مهام تحتاج إعادة عمل (مرفوضة / مطلوب تعديل) — أولوية قصوى للمصمم
  const reworkTasks = React.useMemo(() => {
    if (!designerTasks) return [];
    return designerTasks
      .filter(t => t.status === 'revision' || t.status === 'rejected')
      .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime());
  }, [designerTasks]);


  if (tasksLoading || salariesLoading) {
    return <TaskSkeleton />;
  }

  return (
    <div className="flex flex-col gap-4 sm:gap-8">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
            <h1 className="font-headline text-2xl sm:text-3xl font-bold text-foreground">{t('dashboard.designer')}</h1>
            <p className="text-muted-foreground">{t('dashboard.welcome_back')}, {user?.name || 'Designer'}. {t('dashboard.performance_overview')}.</p>
        </div>
        <Link href="/dashboard/my-tasks">
          <Button>
            <Palette />
            <span>مهامي</span>
          </Button>
        </Link>
      </div>

      {/* مهام تحتاج إعادة عمل — أعلى أولوية للمصمم */}
      {reworkTasks.length > 0 && (
        <section className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4">
          <h2 className="text-base font-bold text-red-700 dark:text-red-400 flex items-center gap-2 mb-3">
            <AlertTriangle className="h-5 w-5" />
            مهام تحتاج إعادة عمل ({reworkTasks.length})
          </h2>
          <div className="flex flex-col gap-2">
            {reworkTasks.slice(0, 5).map((task) => (
              <Link
                key={task.id}
                href={`/dashboard/tasks/${task.id}`}
                className="flex items-center justify-between rounded-lg bg-white dark:bg-slate-900 border border-red-100 dark:border-red-900/50 px-3 py-2 hover:shadow-sm transition-shadow"
              >
                <span className="font-medium">{task.clientName}</span>
                <span className="text-xs font-medium text-red-600 dark:text-red-400">
                  {task.status === 'rejected' ? 'مرفوض' : 'مطلوب تعديل'}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* طابور العمل أولاً (work-first) */}
      <section className="grid grid-cols-1 gap-4 sm:gap-8 lg:grid-cols-2">
        <div aria-labelledby="due-soon-title">
            <DueSoonTasks tasks={dueSoonTasks as unknown as Task[]} />
        </div>
        <div aria-labelledby="recent-tasks-title">
            <RecentTasks tasks={recentTasks as unknown as Task[]} />
        </div>
      </section>

      <section aria-labelledby="financials-title">
        <h2 id="financials-title" className="sr-only">Financials</h2>
        {financialCalculations.isEstimate && (
          <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 rounded-lg text-amber-800 dark:text-amber-200 text-sm">
            ⚠️ الأرقام دي تقديرية <strong>قبل خصم تكلفة الإعلان</strong> — الراتب الفعلي بيكون أقل، وبيتحدّث عند اعتماد المحاسبة من الإدارة.
          </div>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          <FinancialCard
            title={financialCalculations.isEstimate ? "Net Earnings (Estimate)" : "Net Earnings (Current Month)"}
            value={financialCalculations.currentMonthNet}
            icon={Wallet}
            color={financialCalculations.isEstimate ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}
            isCurrency
          />
          <FinancialCard
            title={financialCalculations.isEstimate ? "Previous Month (Estimate)" : "Net Earnings (Previous Month)"}
            value={financialCalculations.previousMonthNet}
            icon={History}
            color={financialCalculations.isEstimate ? "bg-amber-100 text-amber-800" : "bg-teal-100 text-teal-800"}
            isCurrency
          />
          <FinancialCard
            title={t('dashboard.completed_current_month')}
            value={financialCalculations.currentMonthCompleted}
            icon={CheckCircle}
            color="bg-green-100 text-green-800"
          />
          <FinancialCard
            title={t('dashboard.monthly_target')}
            value={financialCalculations.targetProgress}
            icon={Target}
            color="bg-orange-100 text-orange-800"
            isPercentage
            target={MONTHLY_TARGET}
            current={financialCalculations.currentMonthNet}
          />
        </div>
      </section>

      <section aria-labelledby="kpis-title">
        <h2 id="kpis-title" className="sr-only">Key Performance Indicators</h2>
        <div className="grid grid-cols-2 gap-2 sm:gap-3 md:gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <KpiCard title={t('dashboard.in_progress')} value={kpiCalculations.inProgress} icon={Palette} />
          <KpiCard title={t('dashboard.overdue')} value={kpiCalculations.overdue} icon={Clock} isCritical={kpiCalculations.overdue > 0} />
          <KpiCard title={t('dashboard.todays_deliveries')} value={kpiCalculations.todayDeliveries} icon={CalendarCheck} />
          <KpiCard title={t('dashboard.done_last_7')} value={kpiCalculations.doneLast7Days} icon={CheckCircle} />
          <KpiCard title="Total Assigned" value={kpiCalculations.totalAssigned} icon={BriefcaseBusiness} />
        </div>
      </section>

      {/* بطاقة النقاط والمستوى */}
      <section aria-labelledby="points-title">
        <h2 id="points-title" className="text-xl font-bold mb-4 flex items-center gap-2">
          <Trophy className="h-5 w-5 text-yellow-500" />
          نقاطك ومستواك
        </h2>
        <PointsCard user={user} />
      </section>
    </div>
  );
}
