'use client';

import { fmtNumber } from '@/components/ds';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useLanguage } from '@/contexts/LanguageContext';
import { statusLabelKey } from '@/lib/status-labels';
import { apiFetch } from '@/lib/api-client';
import type { User as UserType } from '@/lib/types';
import type { AdminOverview } from '@/lib/server/admin-overview';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Progress } from '@/components/ui/progress';
import { Input } from '@/components/ui/input';
import {
  Users,
  Briefcase,
  DollarSign,
  TrendingUp,
  UserCheck,
  Palette,
  UserCircle,
  CheckCircle,
  Clock,
  AlertCircle,
  Activity,
  FileText,
  Settings,
  Target,
  CalendarDays,
  BarChart3,
  Megaphone,
  ArrowUp,
  ArrowDown,
  RefreshCw,
} from 'lucide-react';
import Link from 'next/link';
import { formatDistanceToNow } from 'date-fns';
import { ar } from 'date-fns/locale';
import { getDate, getDaysInMonth } from 'date-fns';
import { businessYmd, formatBusinessTime } from '@/lib/tz';
const TasksStatusChart = dynamic(() => import('@/components/charts/TasksStatusChart').then(m => m.TasksStatusChart), { ssr: false });
const MonthlyRevenueChart = dynamic(() => import('@/components/charts/MonthlyRevenueChart').then(m => m.MonthlyRevenueChart), { ssr: false });
const DesignersPerformanceChart = dynamic(() => import('@/components/charts/DesignersPerformanceChart').then(m => m.DesignersPerformanceChart), { ssr: false });
const GrowthChart = dynamic(() => import('@/components/charts/GrowthChart').then(m => m.GrowthChart), { ssr: false });

interface StatCardProps {
  title: string;
  value: string | number;
  icon: React.ElementType;
  color: string;
  trend?: string;
  trendUp?: boolean;
}

function StatCard({ title, value, icon: Icon, color, trend, trendUp }: StatCardProps) {
  return (
    <Card>
      <CardContent className="p-4 sm:p-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs sm:text-sm font-medium text-muted-foreground">{title}</p>
            <p className="text-xl sm:text-2xl md:text-3xl font-bold mt-1 sm:mt-2">{value}</p>
            {trend && (
              <p className={`text-xs mt-1 sm:mt-2 flex items-center gap-1 ${trendUp ? 'text-green-600' : 'text-red-600'}`}>
                <TrendingUp className={`h-3 w-3 ${!trendUp && 'rotate-180'}`} />
                {trend}
              </p>
            )}
          </div>
          <div className={`p-2 sm:p-3 rounded-full ${color}`}>
            <Icon className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </div>
    </div>
  );
}

// ─── Trend Card (مقارنة بالأمس) ─────────────────────────────
interface TrendCardProps {
  title: string;
  value: string | number;
  icon: React.ElementType;
  color: string;
  previousValue?: number;
  currentValue?: number;
  suffix?: string;
  isCritical?: boolean;
}

function TrendCard({ title, value, icon: Icon, color, previousValue, currentValue, suffix = '', isCritical }: TrendCardProps) {
  const diff = (currentValue !== undefined && previousValue !== undefined) ? currentValue - previousValue : null;
  const isUp = diff !== null && diff > 0;
  const isDown = diff !== null && diff < 0;

  return (
    <Card className={isCritical ? 'border-red-300 dark:border-red-800' : ''}>
      <CardContent className="p-4 sm:p-6">
        <div className="flex items-center justify-between">
          <div className="flex-1 min-w-0">
            <p className="text-xs sm:text-sm font-medium text-muted-foreground">{title}</p>
            <p className="text-xl sm:text-2xl font-bold mt-1">{value}</p>
            {diff !== null && (
              <div className={`flex items-center gap-1 mt-1 text-xs ${isUp ? 'text-green-600' : isDown ? 'text-red-600' : 'text-muted-foreground'}`}>
                {isUp && <ArrowUp className="h-3 w-3" />}
                {isDown && <ArrowDown className="h-3 w-3" />}
                <span>
                  {isUp ? '+' : ''}{diff.toLocaleString('en-US')}{suffix} عن أمبارح
                </span>
              </div>
            )}
          </div>
          <div className={`p-2 sm:p-3 rounded-full shrink-0 ${color}`}>
            <Icon className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── MONTHLY_TARGET ─────────────────────────────────────────
const MONTHLY_TASK_TARGET = 500;

/**
 * الأرقام كلها بتيجي من /api/dashboard/admin-overview (aggregates + استعلامات محدودة، كاش 60 ث)
 * بدل 4 listeners حيّة كانت بتقرا كل المهام (2,600) والعملاء (8,500) والفواتير والمستخدمين مع كل فتح.
 * نفس التعريفات القديمة بالظبط — مكتوبة على كل رقم تحت.
 */
export default function AdminDashboard({ user }: { user: UserType }) {
  const { t } = useLanguage();
  const [adSpend, setAdSpend] = useState<number>(0);
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (fresh: boolean) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRefreshing(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/dashboard/admin-overview${fresh ? '?fresh=1' : ''}`, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const overview = (await res.json()) as AdminOverview;
      if (!controller.signal.aborted) setData(overview);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setRefreshing(false);
    }
  }, []);

  // الصفحة كانت حيّة (listeners) — التاب بيفضل مفتوح ساعات. تحديث كل 5 دقايق + لما التاب يرجع
  // للواجهة (الكاش على السيرفر 60 ثانية فالتكلفة قراءة واحدة تقريبًا).
  useEffect(() => {
    void load(false);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        if (document.visibilityState === 'visible') await load(false);
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!stopped) timer = setTimeout(poll, 5 * 60_000);
      }
    };
    timer = setTimeout(poll, 5 * 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void load(false); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  // حساب الإحصائيات
  const statistics = useMemo(() => {
    if (!data) {
      return {
        totalUsers: 0,
        designers: 0,
        moderators: 0,
        clients: 0,
        totalTasks: 0,
        newTasks: 0,
        inProgressTasks: 0,
        completedTasks: 0,
        totalRevenue: 0,
        monthlyRevenue: 0,
        completionRate: 0,
        overdueTasks: 0,
        feedbackAvg: 0,
        feedbackCount: 0,
        feedbackExcellent: 0,
        feedbackGood: 0,
        feedbackPoor: 0,
        moderatorFeedback: [] as { name: string; avg: number; count: number }[],
      };
    }

    const now = Date.now();

    // الإيرادات من المهام بس — الفاتورة مش إيراد إضافي.
    const totalRevenue = data.tasks.revenueDoneAllTime;

    const monthlyRevenue = data.tasks.completedThisMonth.paid;

    const completedTasks = data.tasks.byStatus.done;
    const completionRate = data.tasks.total > 0 ? Math.round((completedTasks / data.tasks.total) * 100) : 0;

    // المهام المتأخرة: مفتوحة وموعدها الفعلي فات
    const overdueTasks = data.openTasks.filter((tk) => tk.dueDateMs > 0 && tk.dueDateMs < now).length;

    return {
      totalUsers: data.users.total,
      designers: data.users.designers,
      moderators: data.users.moderators,
      clients: data.users.clients,
      totalTasks: data.tasks.total,
      newTasks: data.tasks.byStatus.new,
      inProgressTasks: data.tasks.byStatus.in_progress,
      completedTasks,
      totalRevenue,
      monthlyRevenue,
      completionRate,
      overdueTasks,
      feedbackAvg: data.feedback.avg,
      feedbackCount: data.feedback.count,
      feedbackExcellent: data.feedback.excellent,
      feedbackGood: data.feedback.good,
      feedbackPoor: data.feedback.poor,
      moderatorFeedback: data.feedback.byModerator,
    };
  }, [data]);

  // ─── Revenue Forecasting Data ─────────────────────────────
  const forecastData = useMemo(() => {
    if (!data) return null;

    const now = new Date();
    const { monthStartMs, todayStartMs, yesterdayStartMs } = data.bounds;

    // حساب أيام العمل المتبقية (بدون الجمعة)
    const daysInMonth = getDaysInMonth(now);
    const dayOfMonth = getDate(now);
    const daysPassed = dayOfMonth;
    const daysRemaining = daysInMonth - dayOfMonth;

    // أيام العمل (نحسب بدون الجمعة تقريبياً)
    const workDaysPassed = Math.max(1, Math.round(daysPassed * (6 / 7)));
    const workDaysRemaining = Math.max(0, Math.round(daysRemaining * (6 / 7)));
    const totalWorkDays = workDaysPassed + workDaysRemaining;

    // تاسكات الشهر الحالي (حسب createdAt، حدود القاهرة من السيرفر)
    const monthTasks = data.windowTasks.filter((tk) => tk.createdAtMs >= monthStartMs);

    const monthCompleted = monthTasks.filter((tk) => tk.status === 'done').length;
    const monthTotal = monthTasks.length;

    // المعدلات
    const currentRate = workDaysPassed > 0 ? Math.round((monthTotal / workDaysPassed) * 10) / 10 : 0;
    const requiredRate = workDaysRemaining > 0 ? Math.round(((MONTHLY_TASK_TARGET - monthTotal) / workDaysRemaining) * 10) / 10 : 0;
    const forecast = Math.round(currentRate * totalWorkDays);
    const progressPercent = Math.min(100, Math.round((monthTotal / MONTHLY_TASK_TARGET) * 100));

    // لون التقدم
    let progressColor: 'green' | 'yellow' | 'red' = 'green';
    if (forecast < MONTHLY_TASK_TARGET * 0.7) progressColor = 'red';
    else if (forecast < MONTHLY_TASK_TARGET * 0.9) progressColor = 'yellow';

    // تاسكات اليوم
    const todayTasks = data.windowTasks.filter((tk) => tk.createdAtMs >= todayStartMs);
    const todayCompleted = todayTasks.filter((tk) => tk.status === 'done').length;
    const todayRevenue = todayTasks.reduce((sum, tk) => sum + tk.financialTotal, 0);

    // تاسكات أمبارح
    const yesterdayTasks = data.windowTasks.filter((tk) => tk.createdAtMs >= yesterdayStartMs && tk.createdAtMs < todayStartMs);
    const yesterdayCompleted = yesterdayTasks.filter((tk) => tk.status === 'done').length;
    const yesterdayRevenue = yesterdayTasks.reduce((sum, tk) => sum + tk.financialTotal, 0);

    // إيرادات الشهر
    const monthRevenue = monthTasks.reduce((sum, tk) => sum + tk.financialTotal, 0);

    // مهام الشهر بمبلغ مدفوع غير مربوطة برسالة دفع (الشهر بس — الكل = 1,740 مهمة قديمة قبل الربط، مش قابلة للتصرّف)
    const unlinked = monthTasks.filter((tk) => tk.financialPaid > 0 && !tk.hasLinkedPayment).length;

    // ROI
    const costPerTask = adSpend > 0 && monthTotal > 0 ? Math.round(adSpend / monthTotal) : 0;
    const avgRevenuePerTask = monthTotal > 0 ? Math.round(monthRevenue / monthTotal) : 0;
    const netProfit = monthRevenue - adSpend;
    const roi = adSpend > 0 ? Math.round((monthRevenue / adSpend) * 100) : 0;

    return {
      monthTotal,
      monthCompleted,
      currentRate,
      requiredRate,
      forecast,
      progressPercent,
      progressColor,
      workDaysRemaining,
      todayTasksCount: todayTasks.length,
      todayCompleted,
      todayRevenue,
      todayOverdue: statistics.overdueTasks,
      yesterdayTasksCount: yesterdayTasks.length,
      yesterdayCompleted,
      yesterdayRevenue,
      monthRevenue,
      unlinked,
      costPerTask,
      avgRevenuePerTask,
      netProfit,
      roi,
    };
  }, [data, adSpend, statistics.overdueTasks]);

  // صلاحيات الـ Widgets
  const showROI = user?.role === 'admin' || user?.role === 'team_leader';

  const getStatusColor = (status: string) => {
    const colors: Record<string, string> = {
      new: 'bg-teal-100 text-teal-800',
      in_progress: 'bg-amber-100 text-amber-800',
      submitted: 'bg-cyan-100 text-cyan-800',
      to_review: 'bg-emerald-100 text-emerald-800',
      done: 'bg-green-100 text-green-800',
      cancelled: 'bg-red-100 text-red-800',
    };
    return colors[status] || 'bg-gray-100 text-gray-800';
  };

  const getStatusText = (status: string) => t(statusLabelKey(status));

  const getRoleText = (role: string) => t(`role.${role}`);

  const getRoleColor = (role: string) => {
    const colors: Record<string, string> = {
      admin: 'bg-red-100 text-red-800',
      moderator: 'bg-teal-100 text-teal-800',
      designer: 'bg-emerald-100 text-emerald-800',
      client: 'bg-green-100 text-green-800',
      team_leader: 'bg-cyan-100 text-cyan-800',
      designer_manager: 'bg-indigo-100 text-indigo-800',
      moderator_manager: 'bg-amber-100 text-amber-800',
    };
    return colors[role] || 'bg-gray-100 text-gray-800';
  };

  if (!data) {
    if (error) {
      return (
        <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-6 text-center space-y-3">
          <p className="text-sm text-red-800 dark:text-red-300">{t('dashboard.load_failed')} — {error}</p>
          <Button variant="outline" size="sm" onClick={() => void load(true)} disabled={refreshing}>
            <RefreshCw className={`h-4 w-4 mr-2 ${refreshing ? 'animate-spin' : ''}`} />
            {t('common.retry')}
          </Button>
        </div>
      );
    }
    return <DashboardSkeleton />;
  }

  const recentTasks = data.recentTasks;
  const recentUsers = data.users.recent;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold">{t('dashboard.admin')}</h1>
          <p className="text-sm sm:text-base text-muted-foreground">{t('common.welcome')} {user?.name}. {t('dashboard.system_overview')}</p>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void load(true)}
            disabled={refreshing}
            title={`${t('dashboard.last_updated')} ${formatBusinessTime(data.generatedAt)}`}
            className="text-muted-foreground"
          >
            <RefreshCw className={`h-4 w-4 mr-1 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="text-xs">{formatBusinessTime(data.generatedAt)}</span>
          </Button>
          <Link href="/dashboard/users" className="flex-1 sm:flex-none">
            <Button className="w-full sm:w-auto">
              <Settings className="h-4 w-4 mr-2" />
              {t('users.title')}
            </Button>
          </Link>
        </div>
      </div>

      {/* تنبيه: مهام الشهر بمبلغ مدفوع غير مربوطة برسالة دفع */}
      {forecastData && forecastData.unlinked > 0 && (
        <Link href={`/dashboard/tasks?unlinked=1&createdFrom=${businessYmd(data.bounds.monthStartMs)}`} className="block">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-4 py-3 hover:bg-red-100 dark:hover:bg-red-950/50 transition-colors">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-5 w-5 text-red-600 shrink-0" />
              <span className="text-sm font-medium text-red-800 dark:text-red-300">
                {forecastData.unlinked} {t('dashboard.unlinked_payments')} — {t('dashboard.unlinked_payments_month')}
              </span>
            </div>
            <span className="text-xs text-red-700 dark:text-red-300 underline whitespace-nowrap">{t('common.view')}</span>
          </div>
        </Link>
      )}

      {/* ═══ Revenue Forecasting Widgets ═══ */}
      {forecastData && (
        <>
          {/* Widget 1 — Target Progress */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                <Target className="h-5 w-5 text-primary" />
                🎯 هدف الشهر: {MONTHLY_TASK_TARGET} تاسك
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span>{forecastData.monthTotal} / {MONTHLY_TASK_TARGET}</span>
                  <span className="font-bold">{forecastData.progressPercent}%</span>
                </div>
                <Progress
                  value={forecastData.progressPercent}
                  className={`h-3 ${
                    forecastData.progressColor === 'red' ? '[&>div]:bg-red-500' :
                    forecastData.progressColor === 'yellow' ? '[&>div]:bg-yellow-500' :
                    '[&>div]:bg-green-500'
                  }`}
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                <div className="flex items-center gap-2">
                  <CalendarDays className="h-4 w-4 text-muted-foreground" />
                  <span>متبقي: <strong>{forecastData.workDaysRemaining}</strong> يوم عمل</span>
                </div>
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-muted-foreground" />
                  <span>المعدل الحالي: <strong>{forecastData.currentRate}</strong> تاسك/يوم</span>
                </div>
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-muted-foreground" />
                  <span>المعدل المطلوب: <strong>{forecastData.requiredRate}</strong> تاسك/يوم</span>
                </div>
                <div className={`flex items-center gap-2 font-medium ${
                  forecastData.progressColor === 'red' ? 'text-red-600' :
                  forecastData.progressColor === 'yellow' ? 'text-yellow-600' :
                  'text-green-600'
                }`}>
                  {forecastData.progressColor === 'red' ? <AlertCircle className="h-4 w-4" /> :
                   forecastData.progressColor === 'yellow' ? <Clock className="h-4 w-4" /> :
                   <CheckCircle className="h-4 w-4" />}
                  <span>
                    {forecastData.forecast >= MONTHLY_TASK_TARGET
                      ? `التوقع: ${forecastData.forecast} ✅`
                      : `بالمعدل الحالي هتوصل لـ ${forecastData.forecast} — محتاج تزود ${Math.round(((forecastData.requiredRate / Math.max(forecastData.currentRate, 1)) - 1) * 100)}%`
                    }
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Widget 2 — أرقام اليوم + Widget 3 — Campaign ROI */}
          <div className={`grid gap-3 sm:gap-4 ${showROI ? 'grid-cols-1 lg:grid-cols-3' : 'grid-cols-1'}`}>
            {/* أرقام اليوم */}
            <div className={`grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 ${showROI ? 'lg:col-span-2' : ''}`}>
              <TrendCard
                title="تاسكات اليوم"
                value={forecastData.todayTasksCount}
                icon={FileText}
                color="bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-400"
                currentValue={forecastData.todayTasksCount}
                previousValue={forecastData.yesterdayTasksCount}
              />
              <TrendCard
                title="مكتملة اليوم"
                value={forecastData.todayCompleted}
                icon={CheckCircle}
                color="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400"
                currentValue={forecastData.todayCompleted}
                previousValue={forecastData.yesterdayCompleted}
              />
              <TrendCard
                title="إيراد اليوم"
                value={`${forecastData.todayRevenue.toLocaleString('en-US')} ج`}
                icon={DollarSign}
                color="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400"
                currentValue={forecastData.todayRevenue}
                previousValue={forecastData.yesterdayRevenue}
                suffix=" ج"
              />
              <TrendCard
                title="متأخرة"
                value={forecastData.todayOverdue}
                icon={AlertCircle}
                color="bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400"
                isCritical={forecastData.todayOverdue > 5}
              />
            </div>

            {/* Campaign ROI — admin + team_leader فقط */}
            {showROI && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Megaphone className="h-4 w-4" />
                    📢 عائد الإعلانات
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">المصروف:</span>
                    <Input
                      type="number"
                      value={adSpend || ''}
                      onChange={(e) => setAdSpend(Number(e.target.value) || 0)}
                      placeholder="مصروف الإعلانات"
                      className="h-8 w-32 text-sm"
                    />
                    <span className="text-muted-foreground">ج</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="p-2 bg-green-50 dark:bg-green-900/20 rounded">
                      <p className="text-xs text-muted-foreground">الإيراد</p>
                      <p className="font-bold text-green-700 dark:text-green-400">{forecastData.monthRevenue.toLocaleString('en-US')} ج</p>
                    </div>
                    <div className={`p-2 rounded ${forecastData.netProfit >= 0 ? 'bg-green-50 dark:bg-green-900/20' : 'bg-red-50 dark:bg-red-900/20'}`}>
                      <p className="text-xs text-muted-foreground">الصافي</p>
                      <p className={`font-bold ${forecastData.netProfit >= 0 ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>
                        {forecastData.netProfit >= 0 ? '+' : ''}{forecastData.netProfit.toLocaleString('en-US')} ج
                      </p>
                    </div>
                    <div className="p-2 bg-blue-50 dark:bg-blue-900/20 rounded">
                      <p className="text-xs text-muted-foreground">ROI</p>
                      <p className="font-bold text-blue-700 dark:text-blue-400">{forecastData.roi}%</p>
                    </div>
                    <div className="p-2 bg-purple-50 dark:bg-purple-900/20 rounded">
                      <p className="text-xs text-muted-foreground">تكلفة التاسك</p>
                      <p className="font-bold text-purple-700 dark:text-purple-400">{forecastData.costPerTask.toLocaleString('en-US')} ج</p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        </>
      )}

      {/* الإحصائيات الرئيسية */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 sm:gap-3 md:gap-4">
        <StatCard
          title="إجمالي المستخدمين"
          value={statistics.totalUsers}
          icon={Users}
          color="bg-teal-100 text-teal-800"
        />
        <StatCard
          title="إجمالي المهام"
          value={statistics.totalTasks}
          icon={Briefcase}
          color="bg-emerald-100 text-emerald-800"
        />
        <StatCard
          title="الإيرادات الكلية"
          value={`${statistics.totalRevenue.toLocaleString('en-US')} جنيه`}
          icon={DollarSign}
          color="bg-green-100 text-green-800"
        />
        <StatCard
          title="معدل الإكمال"
          value={`${statistics.completionRate}%`}
          icon={Activity}
          color="bg-orange-100 text-orange-800"
        />
      </div>

      {/* إحصائيات ثانوية */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2 sm:gap-3 md:gap-4">
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <Palette className="h-4 w-4 text-emerald-600" />
              <div>
                <p className="text-xs text-muted-foreground">مصممين</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.designers}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-teal-600" />
              <div>
                <p className="text-xs text-muted-foreground">مشرفين</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.moderators}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <UserCircle className="h-4 w-4 text-green-600" />
              <div>
                <p className="text-xs text-muted-foreground">عملاء</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.clients}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-teal-600" />
              <div>
                <p className="text-xs text-muted-foreground">{t('tasks.new')}</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.newTasks}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-yellow-600" />
              <div>
                <p className="text-xs text-muted-foreground">{t('tasks.in_progress')}</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.inProgressTasks}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-red-600" />
              <div>
                <p className="text-xs text-muted-foreground">{t('tasks.overdue')}</p>
                <p className="text-xl font-bold">{statistics.overdueTasks}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* أحدث المهام والمستخدمين */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        {/* أحدث المهام */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>أحدث المهام</span>
              <Link href="/dashboard/tasks">
                <Button variant="ghost" size="sm">
                  عرض الكل
                </Button>
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {recentTasks.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">لا توجد مهام</p>
            ) : (
              <div className="space-y-4">
                {recentTasks.map((task) => (
                  <Link key={task.id} href={`/dashboard/tasks/${task.id}`}>
                    <div className="flex items-center justify-between p-3 rounded-lg hover:bg-muted/50 transition-colors border">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium truncate">{task.clientName}</p>
                        <p className="text-xs text-muted-foreground">
                          رقم المهمة: #{task.taskId.slice(-8)}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {task.createdAtMs > 0 && formatDistanceToNow(new Date(task.createdAtMs), { addSuffix: true, locale: ar })}
                        </p>
                      </div>
                      <Badge className={getStatusColor(task.status)}>
                        {getStatusText(task.status)}
                      </Badge>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* أحدث المستخدمين */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>أحدث المستخدمين</span>
              <Link href="/dashboard/users">
                <Button variant="ghost" size="sm">
                  عرض الكل
                </Button>
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {recentUsers.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">لا يوجد مستخدمين</p>
            ) : (
              <div className="space-y-4">
                {recentUsers.map((u) => (
                  <div
                    key={u.id}
                    className="flex items-center justify-between p-3 rounded-lg border"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center text-white font-bold">
                        {u.name.charAt(0)}
                      </div>
                      <div>
                        <p className="font-medium">{u.name}</p>
                        <p className="text-xs text-muted-foreground">{u.email}</p>
                      </div>
                    </div>
                    <Badge className={getRoleColor(u.role)}>{getRoleText(u.role)}</Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* الرسوم البيانية */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <TasksStatusChart byStatus={data.tasks.byStatus} />
        <MonthlyRevenueChart monthly={data.monthly} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <DesignersPerformanceChart designers={data.designers} />
        <GrowthChart monthly={data.monthly} />
      </div>

      {/* إيرادات الشهر */}
      <Card>
        <CardHeader>
          <CardTitle>ملخص الإيرادات</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
            <div className="p-4 bg-green-50 rounded-lg">
              <p className="text-sm text-muted-foreground mb-1">إيرادات الشهر الحالي</p>
              <p className="text-2xl font-bold text-green-700">
                {statistics.monthlyRevenue.toLocaleString('en-US')} جنيه
              </p>
            </div>
            <div className="p-4 bg-emerald-50 rounded-lg">
              <p className="text-sm text-muted-foreground mb-1">المهام المكتملة</p>
              <p className="text-2xl font-bold text-emerald-700">{statistics.completedTasks}</p>
            </div>
            <div className="p-4 bg-orange-50 rounded-lg">
              <p className="text-sm text-muted-foreground mb-1">متوسط قيمة المهمة</p>
              <p className="text-2xl font-bold text-orange-700">
                {statistics.completedTasks > 0
                  ? fmtNumber(Math.round(statistics.totalRevenue / statistics.completedTasks))
                  : 0}{' '}
                جنيه
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* تقييمات العملاء */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            ⭐ تقييمات العملاء
            {statistics.feedbackCount > 0 && (
              <Badge variant="outline" className="text-xs">
                {statistics.feedbackCount} تقييم
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {statistics.feedbackCount === 0 ? (
            <p className="text-center text-muted-foreground py-6">لا توجد تقييمات بعد</p>
          ) : (
            <div className="space-y-6">
              {/* ملخص التقييمات */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-center">
                  <p className="text-sm text-muted-foreground mb-1">المتوسط العام</p>
                  <p className="text-3xl font-bold text-blue-700 dark:text-blue-400">{statistics.feedbackAvg}</p>
                  <p className="text-xs text-muted-foreground">من 5</p>
                </div>
                <div className="p-4 bg-green-50 dark:bg-green-900/20 rounded-lg text-center">
                  <p className="text-sm text-muted-foreground mb-1">⭐ ممتاز</p>
                  <p className="text-3xl font-bold text-green-700 dark:text-green-400">{statistics.feedbackExcellent}</p>
                </div>
                <div className="p-4 bg-amber-50 dark:bg-amber-900/20 rounded-lg text-center">
                  <p className="text-sm text-muted-foreground mb-1">👍 جيد</p>
                  <p className="text-3xl font-bold text-amber-700 dark:text-amber-400">{statistics.feedbackGood}</p>
                </div>
                <div className="p-4 bg-red-50 dark:bg-red-900/20 rounded-lg text-center">
                  <p className="text-sm text-muted-foreground mb-1">👎 ضعيف</p>
                  <p className="text-3xl font-bold text-red-700 dark:text-red-400">{statistics.feedbackPoor}</p>
                </div>
              </div>

              {/* تقييمات حسب المشرف */}
              {statistics.moderatorFeedback.length > 0 && (
                <div>
                  <h4 className="text-sm font-medium mb-3">متوسط التقييم حسب المشرف</h4>
                  <div className="space-y-2">
                    {statistics.moderatorFeedback.map((mod) => (
                      <div key={mod.name} className="flex items-center justify-between p-3 rounded-lg border">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center text-white text-xs font-bold">
                            {mod.name.charAt(0)}
                          </div>
                          <div>
                            <p className="text-sm font-medium">{mod.name}</p>
                            <p className="text-xs text-muted-foreground">{mod.count} تقييم</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className={`w-16 h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden`}>
                            <div
                              className={`h-full rounded-full ${
                                mod.avg >= 4 ? 'bg-green-500' : mod.avg >= 3 ? 'bg-amber-500' : 'bg-red-500'
                              }`}
                              style={{ width: `${(mod.avg / 5) * 100}%` }}
                            />
                          </div>
                          <span className={`text-sm font-bold ${
                            mod.avg >= 4 ? 'text-green-600' : mod.avg >= 3 ? 'text-amber-600' : 'text-red-600'
                          }`}>
                            {mod.avg}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
