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
import { Wallet, History, CreditCard, Target, BriefcaseBusiness, Clock, CalendarCheck, CheckCircle, TrendingUp, PlusCircle, Trophy, AlertTriangle } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/LanguageContext";
import { useCollection, useFirestore } from "@/firebase";
import { collection, query, where, Timestamp, doc, onSnapshot } from "firebase/firestore";
import { Skeleton } from "@/components/ui/skeleton";

const MONTHLY_TARGET = 10000;

// النسبة الافتراضية للمودريتور (20% من صافي الربح)
const DEFAULT_MODERATOR_PERCENTAGE = 20;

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


export default function ModeratorDashboard({ user }: { user: User }) {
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
      where('moderatorId', '==', user.uid)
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
  
  const moderatorTasks = useMemo(() => {
    if (!tasks) return [];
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
    if (!moderatorTasks) return { currentMonthNet: 0, previousMonthNet: 0, currentMonthTotalPaid: 0, targetProgress: 0, isEstimate: true };
    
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
    const currentMonthTasks = moderatorTasks.filter(task => {
      if (!task.financialPaid || task.financialPaid === 0) return false;
      const createdAt = task.createdAt;
      return createdAt.getFullYear() === currentYear && createdAt.getMonth() + 1 === currentMonth;
    });
    
    // المهام المدفوعة للشهر السابق
    const prevMonthTasks = moderatorTasks.filter(task => {
      if (!task.financialPaid || task.financialPaid === 0) return false;
      const createdAt = task.createdAt;
      return isWithinInterval(createdAt, { start: prevMonthStart, end: prevMonthEnd });
    });
    
    // حساب تقديري للشهر الحالي (إذا لم تكن هناك بيانات محفوظة)
    if (!currentMonthFromSaved && currentMonthTasks.length > 0) {
      const totalRevenue = currentMonthTasks.reduce((sum, t) => sum + (t.financialPaid || 0), 0);
      const percentage = user?.customPercentage ?? DEFAULT_MODERATOR_PERCENTAGE;
      currentMonthNet = totalRevenue * (percentage / 100);
    }
    
    // حساب تقديري للشهر السابق (إذا لم تكن هناك بيانات محفوظة)
    if (!previousMonthFromSaved && prevMonthTasks.length > 0) {
      const totalRevenue = prevMonthTasks.reduce((sum, t) => sum + (t.financialPaid || 0), 0);
      const percentage = user?.customPercentage ?? DEFAULT_MODERATOR_PERCENTAGE;
      previousMonthNet = totalRevenue * (percentage / 100);
    }

    // حساب إجمالي المدفوع للشهر الحالي
    const currentMonthTotalPaid = moderatorTasks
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
      targetProgress: (currentMonthNet / MONTHLY_TARGET) * 100,
      isEstimate,
    };
  }, [moderatorTasks, currentMonthSalary, previousMonthSalary, user]);

  const kpiCalculations = React.useMemo(() => {
    if (!moderatorTasks) return { openForReview: 0, overdue: 0, todayDeliveries: 0, doneLast7Days: 0, paidLast7Days: 0, unlinkedPayments: 0 };
    const now = new Date();
    const sevenDaysAgo = subDays(now, 7);
    const startOfToday = startOfDay(now);

    const openForReview = moderatorTasks.filter(t => ['submitted', 'to_review'].includes(t.status)).length;
    const overdue = moderatorTasks.filter(t => !['done', 'cancelled'].includes(t.status) && isBefore(new Date(t.dueDate), now)).length;
    const todayDeliveries = moderatorTasks.filter(t => t.completedAt && isSameDay(new Date(t.completedAt), startOfToday)).length;
    const doneLast7Days = moderatorTasks.filter(t => t.completedAt && isAfter(new Date(t.completedAt), sevenDaysAgo)).length;

    const paidLast7Days = moderatorTasks
      .filter(t => t.completedAt && isAfter(new Date(t.completedAt), sevenDaysAgo) && t.status === 'done')
      .reduce((sum, task) => sum + task.financialPaid, 0);

    // مهام بمبلغ مدفوع غير مربوطة برسالة دفع (يُحسب من المصدر لا من العلامة المخزّنة)
    const unlinkedPayments = moderatorTasks.filter(t => (Number(t.financialPaid) || 0) > 0 && !t.linkedSmsPaymentId).length;

    return { openForReview, overdue, todayDeliveries, doneLast7Days, paidLast7Days, unlinkedPayments };
  }, [moderatorTasks]);

  const dueSoonTasks = React.useMemo(() => {
    if (!moderatorTasks) return [];
    return moderatorTasks
      .filter(t => !['done', 'cancelled'].includes(t.status))
      .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime())
      .slice(0, 10);
  }, [moderatorTasks]);

  const recentTasks = React.useMemo(() => {
    if (!moderatorTasks) return [];
    return moderatorTasks
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 10);
  }, [moderatorTasks]);


  if (tasksLoading || salariesLoading) {
    return <TaskSkeleton />;
  }

  return (
    <div className="flex flex-col gap-4 sm:gap-8">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
            <h1 className="font-headline text-2xl sm:text-3xl font-bold text-foreground">{t('dashboard.moderator')}</h1>
            <p className="text-muted-foreground">{t('dashboard.welcome_back')}, {user?.name || 'Moderator'}. {t('dashboard.performance_overview')}.</p>
        </div>
        <Button>
          <PlusCircle />
          <span>{t('nav.create_task')}</span>
        </Button>
      </div>

      <section aria-labelledby="financials-title">
        <h2 id="financials-title" className="sr-only">{t('dashboard.financials')}</h2>
        {financialCalculations.isEstimate && (
          <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 rounded-lg text-amber-800 dark:text-amber-200 text-sm">
            ⚠️ الأرقام دي تقديرية <strong>قبل خصم تكلفة الإعلان</strong> — الراتب الفعلي بيكون أقل، وبيتحدّث عند اعتماد المحاسبة من الإدارة.
          </div>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          <FinancialCard
            title={t('dashboard.net_earnings_current')}
            value={financialCalculations.currentMonthNet}
            icon={Wallet}
            color="bg-emerald-100 text-emerald-800"
            isCurrency
          />
          <FinancialCard
            title={t('dashboard.net_earnings_previous')}
            value={financialCalculations.previousMonthNet}
            icon={History}
            color="bg-teal-100 text-teal-800"
            isCurrency
          />
          <FinancialCard
            title={t('dashboard.total_paid_current')}
            value={financialCalculations.currentMonthTotalPaid}
            icon={CreditCard}
            color="bg-cyan-100 text-cyan-800"
            isCurrency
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
        <h2 id="kpis-title" className="sr-only">{t('dashboard.kpis')}</h2>
        <div className="grid grid-cols-2 gap-2 sm:gap-3 md:gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <KpiCard title={t('dashboard.open_for_review')} value={kpiCalculations.openForReview} icon={BriefcaseBusiness} />
          <KpiCard title={t('dashboard.overdue')} value={kpiCalculations.overdue} icon={Clock} isCritical={kpiCalculations.overdue > 0} />
          <KpiCard title={t('dashboard.todays_deliveries')} value={kpiCalculations.todayDeliveries} icon={CalendarCheck} />
          <KpiCard title={t('dashboard.done_last_7')} value={kpiCalculations.doneLast7Days} icon={CheckCircle} />
          <KpiCard title={t('dashboard.paid_last_7')} value={`EGP ${kpiCalculations.paidLast7Days.toLocaleString()}`} icon={TrendingUp} />
          <Link href="/dashboard/tasks?unlinked=1" className="block">
            <KpiCard
              title={t('dashboard.unlinked_payments')}
              value={kpiCalculations.unlinkedPayments}
              icon={AlertTriangle}
              isCritical={kpiCalculations.unlinkedPayments > 0}
            />
          </Link>
        </div>
      </section>
      
      <section className="grid grid-cols-1 gap-4 sm:gap-8 lg:grid-cols-2">
        <div aria-labelledby="due-soon-title">
            <DueSoonTasks tasks={dueSoonTasks as unknown as Task[]} />
        </div>
        <div aria-labelledby="recent-tasks-title">
            <RecentTasks tasks={recentTasks as unknown as Task[]} />
        </div>
      </section>

      {/* بطاقة النقاط والمستوى */}
      <section aria-labelledby="points-title">
        <h2 id="points-title" className="text-xl font-bold mb-4 flex items-center gap-2">
          <Trophy className="h-5 w-5 text-yellow-500" />
          {t('dashboard.your_points')}
        </h2>
        <PointsCard user={user} />
      </section>
    </div>
  );
}
