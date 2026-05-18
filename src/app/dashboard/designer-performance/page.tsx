'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
import {
  CheckCircle2,
  AlertTriangle,
  Clock,
  Users,
  TrendingDown,
  Zap,
  BarChart3,
  ShieldAlert,
  GraduationCap,
} from 'lucide-react';
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, where, getDocs, Timestamp } from 'firebase/firestore';
import { createNotification } from '@/lib/notifications';
import { cn } from '@/lib/utils';

// ─── أنواع ───
type PeriodFilter = 'this_week' | 'this_month' | 'last_30' | 'custom';

interface DesignerRow {
  uid: string;
  name: string;
  isTrainee: boolean;
  maxDailyTasks: number;
  todayTasks: number;
  weekTasks: number;
  monthTasks: number;
  weekRejections: number;
  weekDelivered: number;
  monthRejections: number;
  monthDelivered: number;
  weekRejRate: number;
  monthRejRate: number;
  avgDeliveryHours: number;
  avgAtsScore: number;
  hasCompletedBeforeNoon: boolean;
  status: 'active' | 'trainee' | 'late';
}

interface AlertItem {
  type: 'error' | 'warning' | 'urgent';
  title: string;
  message: string;
  designerId?: string;
}

// ─── ألوان المصممين للرسوم البيانية ───
const DESIGNER_COLORS = [
  '#8b5cf6', '#10b981', '#f59e0b', '#ef4444', '#3b82f6',
  '#ec4899', '#06b6d4', '#84cc16', '#f97316', '#6366f1',
  '#14b8a6', '#e11d48',
];

const SERVICE_COLORS: Record<string, string> = {
  'سيرة ذاتية (ATS)': '#3b82f6',
  'سيرة ذاتية (Standard)': '#10b981',
  'تحسين بروفايل لينكدإن': '#f59e0b',
  'سيرة ذاتية بنمط Europass': '#8b5cf6',
  'بورتفوليو أعمال': '#ec4899',
  'تنسيق وتجهيز 10 مواقع توظيف': '#06b6d4',
  'تعديل/تحسين السيرة': '#84cc16',
  'سيرة ذاتية بنمط الخليج': '#f97316',
};

// ─── المكون الرئيسي ───
export default function DesignerPerformancePage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const [period, setPeriod] = useState<PeriodFilter>('this_month');
  const [loading, setLoading] = useState(true);
  const [designers, setDesigners] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [rejections, setRejections] = useState<any[]>([]);
  const [alertsSent, setAlertsSent] = useState(false);

  const hasAccess = user?.role === 'admin' || user?.role === 'team_leader';

  useEffect(() => {
    if (user && !hasAccess) router.push('/dashboard');
  }, [user, hasAccess, router]);

  // ─── حساب نطاقات التواريخ ───
  const dateRanges = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const noon = new Date(todayStart);
    noon.setHours(13, 0, 0, 0);

    // بداية الأسبوع (الأحد)
    const weekStart = new Date(todayStart);
    weekStart.setDate(weekStart.getDate() - weekStart.getDay());

    // بداية الشهر
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    // آخر 30 يوم
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    // الفترة المحددة
    let periodStart: Date;
    switch (period) {
      case 'this_week':
        periodStart = weekStart;
        break;
      case 'this_month':
        periodStart = monthStart;
        break;
      case 'last_30':
        periodStart = thirtyDaysAgo;
        break;
      default:
        periodStart = monthStart;
    }

    return { todayStart, noon, weekStart, monthStart, thirtyDaysAgo, periodStart, now };
  }, [period]);

  // ─── جلب البيانات ───
  useEffect(() => {
    if (!hasAccess) return;

    const loadData = async () => {
      setLoading(true);
      try {
        const periodTs = Timestamp.fromDate(dateRanges.periodStart);
        const thirtyDaysTs = Timestamp.fromDate(dateRanges.thirtyDaysAgo);

        // 3 queries فقط
        const [designersSnap, tasksSnap, rejectionsSnap] = await Promise.all([
          getDocs(query(
            collection(firestore, 'users'),
            where('role', '==', 'designer'),
            where('isActive', '==', true),
          )),
          getDocs(query(
            collection(firestore, 'tasks'),
            where('createdAt', '>=', thirtyDaysTs),
          )),
          getDocs(query(
            collection(firestore, 'rejections'),
            where('createdAt', '>=', thirtyDaysTs),
          )).catch(() => ({ docs: [] })),
        ]);

        setDesigners(designersSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setTasks(tasksSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setRejections(rejectionsSnap.docs.map((d) => d.data()));
      } catch (error) {
        console.error('Error loading performance data:', error);
      } finally {
        setLoading(false);
      }
    };

    loadData();
  }, [firestore, hasAccess, dateRanges.periodStart, dateRanges.thirtyDaysAgo]);

  // ─── حساب بيانات الجدول ───
  const designerRows: DesignerRow[] = useMemo(() => {
    if (!designers.length) return [];

    return designers.map((d) => {
      const uid = d.uid;
      const isTrainee = d.isTrainee === true;
      const maxDaily = d.maxDailyTasks ?? (isTrainee ? 3 : 5);

      const myTasks = tasks.filter((t: any) => t.designerId === uid);
      const myRejections = rejections.filter((r: any) => r.designerId === uid);

      const toDateSafe = (ts: any): Date | null => {
        if (!ts) return null;
        return ts.toDate ? ts.toDate() : new Date(ts);
      };

      // تاسكات اليوم
      const todayTasks = myTasks.filter((t: any) => {
        const d = toDateSafe(t.createdAt);
        return d && d >= dateRanges.todayStart;
      }).length;

      // تاسكات الأسبوع (مكتملة)
      const weekDone = myTasks.filter((t: any) => {
        if (t.status !== 'done') return false;
        const d = toDateSafe(t.completedAt);
        return d && d >= dateRanges.weekStart;
      }).length;

      // تاسكات الشهر (مكتملة)
      const monthDone = myTasks.filter((t: any) => {
        if (t.status !== 'done') return false;
        const d = toDateSafe(t.completedAt);
        return d && d >= dateRanges.monthStart;
      }).length;

      // رفض الأسبوع
      const weekRej = myRejections.filter((r: any) => {
        const d = toDateSafe(r.createdAt);
        return d && d >= dateRanges.weekStart;
      }).length;

      // رفض الشهر
      const monthRej = myRejections.filter((r: any) => {
        const d = toDateSafe(r.createdAt);
        return d && d >= dateRanges.monthStart;
      }).length;

      const weekRejRate = (weekDone + weekRej) > 0 ? (weekRej / (weekDone + weekRej)) * 100 : 0;
      const monthRejRate = (monthDone + monthRej) > 0 ? (monthRej / (monthDone + monthRej)) * 100 : 0;

      // متوسط سرعة التسليم (بالساعات)
      const completedInPeriod = myTasks.filter((t: any) => {
        if (t.status !== 'done') return false;
        const d = toDateSafe(t.completedAt);
        return d && d >= dateRanges.periodStart;
      });

      let avgDeliveryHours = 0;
      if (completedInPeriod.length > 0) {
        const total = completedInPeriod.reduce((sum: number, t: any) => {
          const start = toDateSafe(t.createdAt);
          const end = toDateSafe(t.completedAt);
          if (!start || !end) return sum;
          return sum + (end.getTime() - start.getTime()) / (1000 * 60 * 60);
        }, 0);
        avgDeliveryHours = total / completedInPeriod.length;
      }

      // متوسط ATS Score (من autoQcResult)
      const qcTasks = completedInPeriod.filter((t: any) => t.autoQcResult?.score != null);
      const avgAtsScore = qcTasks.length > 0
        ? qcTasks.reduce((sum: number, t: any) => sum + (t.autoQcResult.score || 0), 0) / qcTasks.length
        : 0;

      // هل خلّص تاسك قبل الظهر؟
      const hasCompletedBeforeNoon = myTasks.some((t: any) => {
        if (t.status !== 'done') return false;
        const d = toDateSafe(t.completedAt);
        return d && d >= dateRanges.todayStart && d < dateRanges.noon;
      });

      let status: 'active' | 'trainee' | 'late' = 'active';
      if (isTrainee) status = 'trainee';
      else if (dateRanges.now.getHours() >= 13 && !hasCompletedBeforeNoon && todayTasks > 0) status = 'late';

      return {
        uid,
        name: d.name || d.email || uid,
        isTrainee,
        maxDailyTasks: maxDaily,
        todayTasks,
        weekTasks: weekDone,
        monthTasks: monthDone,
        weekRejections: weekRej,
        weekDelivered: weekDone,
        monthRejections: monthRej,
        monthDelivered: monthDone,
        weekRejRate,
        monthRejRate,
        avgDeliveryHours,
        avgAtsScore,
        hasCompletedBeforeNoon,
        status,
      };
    }).sort((a, b) => b.monthTasks - a.monthTasks);
  }, [designers, tasks, rejections, dateRanges]);

  // ─── تنبيهات أوتوماتيك ───
  const alerts: AlertItem[] = useMemo(() => {
    const list: AlertItem[] = [];
    for (const d of designerRows) {
      if (d.weekRejRate > 10 && !d.isTrainee) {
        list.push({
          type: 'error',
          title: `${d.name} — نسبة رفض عالية`,
          message: `نسبة الرفض هذا الأسبوع ${d.weekRejRate.toFixed(0)}% (${d.weekRejections} من ${d.weekDelivered + d.weekRejections})`,
          designerId: d.uid,
        });
      }
      if (d.isTrainee && d.monthRejRate > 25) {
        list.push({
          type: 'urgent',
          title: `⚠️ متدرب ${d.name} — نسبة رفض حرجة!`,
          message: `نسبة الرفض هذا الشهر ${d.monthRejRate.toFixed(0)}% — يحتاج متابعة فورية`,
          designerId: d.uid,
        });
      }
      if (dateRanges.now.getHours() >= 13 && !d.hasCompletedBeforeNoon && d.todayTasks > 0) {
        list.push({
          type: 'warning',
          title: `${d.name} — لم يُكمل أي تاسك قبل الظهر`,
          message: 'لديه تاسكات معينة لكن لم يُسلّم أي منها حتى الآن',
          designerId: d.uid,
        });
      }
    }
    // تنبيهات التأخر (delayed tasks from Cloud Function)
    const delayedTasks = tasks.filter((t: any) => t.isDelayed && t.status !== 'done' && t.status !== 'cancelled');
    for (const t of delayedTasks) {
      const designerName = designerRows.find((d) => d.uid === t.designerId)?.name || t.designerId;
      list.push({
        type: 'urgent',
        title: `🔴 مهمة متأخرة +24h — ${designerName}`,
        message: `"${t.clientName}" تجاوزت 24 ساعة بدون تسليم`,
        designerId: t.designerId,
      });
    }
    return list;
  }, [designerRows, dateRanges.now, tasks]);

  // ─── إرسال تنبيهات كـ notifications (مرة واحدة في اليوم) ───
  useEffect(() => {
    if (alertsSent || alerts.length === 0 || !firestore) return;

    // Deduplicate: send alerts only once per day
    const todayKey = `perf-alerts-${new Date().toISOString().slice(0, 10)}`;
    if (typeof window !== 'undefined' && localStorage.getItem(todayKey)) {
      setAlertsSent(true);
      return;
    }

    const sendAlerts = async () => {
      // البحث عن team_leader "رضوي"
      try {
        const leadersSnap = await getDocs(query(
          collection(firestore, 'users'),
          where('role', '==', 'team_leader'),
        ));
        const leaderIds = leadersSnap.docs.map((d) => d.data().uid);

        // إرسال التنبيهات العاجلة فقط (error + urgent)
        const urgentAlerts = alerts.filter((a) => a.type === 'error' || a.type === 'urgent');
        for (const leader of leaderIds) {
          for (const alert of urgentAlerts) {
            await createNotification({
              firestore,
              userId: leader,
              title: alert.title,
              message: alert.message,
              type: 'system',
              link: '/dashboard/designer-performance',
            });
          }
        }
      } catch (e) {
        console.error('Error sending performance alerts:', e);
      }
      if (typeof window !== 'undefined') {
        localStorage.setItem(todayKey, '1');
      }
      setAlertsSent(true);
    };

    sendAlerts();
  }, [alerts, alertsSent, firestore]);

  // ─── بيانات Summary Cards ───
  const summary = useMemo(() => {
    const totalCompleted = designerRows.reduce((s, d) => s + d.monthTasks, 0);
    const totalRej = designerRows.reduce((s, d) => s + d.monthRejections, 0);
    const totalDelivered = designerRows.reduce((s, d) => s + d.monthDelivered + d.monthRejections, 0);
    const overallRejRate = totalDelivered > 0 ? (totalRej / totalDelivered) * 100 : 0;
    const activeDesigners = designerRows.length;
    const avgHours = designerRows.filter((d) => d.avgDeliveryHours > 0);
    const teamAvgHours = avgHours.length > 0
      ? avgHours.reduce((s, d) => s + d.avgDeliveryHours, 0) / avgHours.length
      : 0;

    return { totalCompleted, overallRejRate, teamAvgHours, activeDesigners };
  }, [designerRows]);

  // ─── بيانات الرسوم البيانية ───

  // 1. Weekly Rejection Trend — Line Chart
  const rejectionTrendData = useMemo(() => {
    // آخر 4 أسابيع
    const weeks: { label: string; start: Date; end: Date }[] = [];
    const now = new Date();
    for (let i = 3; i >= 0; i--) {
      const wStart = new Date(now);
      wStart.setDate(wStart.getDate() - wStart.getDay() - i * 7);
      wStart.setHours(0, 0, 0, 0);
      const wEnd = new Date(wStart);
      wEnd.setDate(wEnd.getDate() + 7);
      weeks.push({
        label: `أسبوع ${4 - i}`,
        start: wStart,
        end: wEnd,
      });
    }

    return weeks.map((w) => {
      const point: any = { week: w.label };
      for (const d of designerRows) {
        const rej = rejections.filter((r: any) => {
          if (r.designerId !== d.uid) return false;
          const date = r.createdAt?.toDate ? r.createdAt.toDate() : null;
          return date && date >= w.start && date < w.end;
        }).length;
        point[d.name] = rej;
      }
      return point;
    });
  }, [designerRows, rejections]);

  // 2. Service Distribution — Stacked Bar Chart
  const serviceDistData = useMemo(() => {
    return designerRows.map((d) => {
      const myTasks = tasks.filter((t: any) => {
        if (t.designerId !== d.uid || t.status !== 'done') return false;
        const date = t.completedAt?.toDate ? t.completedAt.toDate() : null;
        return date && date >= dateRanges.periodStart;
      });

      const row: any = { name: d.name };
      const serviceTypes = new Set<string>();
      myTasks.forEach((t: any) => {
        const svcList = t.services || [];
        svcList.forEach((s: any) => {
          const sType = s.type || 'أخرى';
          serviceTypes.add(sType);
          row[sType] = (row[sType] || 0) + 1;
        });
        if (svcList.length === 0) {
          row['أخرى'] = (row['أخرى'] || 0) + 1;
        }
      });
      return row;
    });
  }, [designerRows, tasks, dateRanges.periodStart]);

  // Service types across all data
  const allServiceTypes = useMemo(() => {
    const types = new Set<string>();
    serviceDistData.forEach((row: any) => {
      Object.keys(row).forEach((k) => {
        if (k !== 'name') types.add(k);
      });
    });
    return Array.from(types);
  }, [serviceDistData]);

  // 3. Daily Completion Rate — Area Chart (آخر 14 يوم)
  const dailyCompletionData = useMemo(() => {
    const days: { label: string; date: Date }[] = [];
    const now = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      days.push({
        label: `${d.getDate()}/${d.getMonth() + 1}`,
        date: d,
      });
    }

    return days.map((day) => {
      const nextDay = new Date(day.date);
      nextDay.setDate(nextDay.getDate() + 1);

      const count = tasks.filter((t: any) => {
        if (t.status !== 'done') return false;
        const d = t.completedAt?.toDate ? t.completedAt.toDate() : null;
        return d && d >= day.date && d < nextDay;
      }).length;

      return { day: day.label, completed: count };
    });
  }, [tasks]);

  if (!user || !hasAccess || loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-28" />)}
        </div>
        <Skeleton className="h-96" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* العنوان + فلتر الفترة */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
            <BarChart3 className="h-6 w-6 text-purple-600" />
            أداء المصممين
          </h1>
          <p className="text-muted-foreground mt-1">تحليل شامل لأداء فريق التصميم</p>
        </div>
        <Select value={period} onValueChange={(v) => setPeriod(v as PeriodFilter)}>
          <SelectTrigger className="w-full sm:w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="this_week">هذا الأسبوع</SelectItem>
            <SelectItem value="this_month">هذا الشهر</SelectItem>
            <SelectItem value="last_30">آخر 30 يوم</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* تنبيهات أوتوماتيك */}
      {alerts.length > 0 && (
        <div className="space-y-2">
          {alerts.map((alert, i) => (
            <Alert
              key={i}
              variant={alert.type === 'warning' ? 'default' : 'destructive'}
              className={cn(
                alert.type === 'warning' && 'border-yellow-400 bg-yellow-50 dark:bg-yellow-950/20',
                alert.type === 'urgent' && 'border-red-600 bg-red-100 dark:bg-red-950/30',
              )}
            >
              {alert.type === 'warning' ? (
                <Clock className="h-4 w-4 text-yellow-600" />
              ) : (
                <ShieldAlert className="h-4 w-4" />
              )}
              <AlertTitle>{alert.title}</AlertTitle>
              <AlertDescription>{alert.message}</AlertDescription>
            </Alert>
          ))}
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-green-100 dark:bg-green-900/30">
                <CheckCircle2 className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">مكتملة هذا الشهر</p>
                <p className="text-2xl font-bold">{summary.totalCompleted}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className={cn(
                'p-3 rounded-xl',
                summary.overallRejRate > 10 ? 'bg-red-100 dark:bg-red-900/30' : 'bg-orange-100 dark:bg-orange-900/30',
              )}>
                <TrendingDown className={cn(
                  'h-5 w-5',
                  summary.overallRejRate > 10 ? 'text-red-600' : 'text-orange-600',
                )} />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">نسبة الرفض الشهرية</p>
                <p className={cn(
                  'text-2xl font-bold',
                  summary.overallRejRate > 10 && 'text-red-600',
                )}>
                  {summary.overallRejRate.toFixed(1)}%
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-blue-100 dark:bg-blue-900/30">
                <Zap className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">متوسط وقت التسليم</p>
                <p className="text-2xl font-bold">{summary.teamAvgHours.toFixed(1)}h</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-purple-100 dark:bg-purple-900/30">
                <Users className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">المصممين الفعالين</p>
                <p className="text-2xl font-bold">{summary.activeDesigners}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* جدول المصممين */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">جدول أداء المصممين التفصيلي</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table className="min-w-[800px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-[140px]">المصمم</TableHead>
                  <TableHead className="text-center">اليوم/الحد</TableHead>
                  <TableHead className="text-center">الأسبوع</TableHead>
                  <TableHead className="text-center">الشهر</TableHead>
                  <TableHead className="text-center">% رفض الأسبوع</TableHead>
                  <TableHead className="text-center">% رفض الشهر</TableHead>
                  <TableHead className="text-center">متوسط التسليم</TableHead>
                  <TableHead className="text-center">QC Score</TableHead>
                  <TableHead className="text-center">الحالة</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {designerRows.map((d) => (
                  <TableRow
                    key={d.uid}
                    className={cn(
                      d.monthRejRate > 10 && 'bg-red-50/50 dark:bg-red-950/10',
                      d.status === 'late' && 'bg-yellow-50/50 dark:bg-yellow-950/10',
                    )}
                  >
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-2">
                        {d.isTrainee && <span title="متدرب">🔵</span>}
                        <span>{d.name}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-center">
                      <span className={cn(
                        d.todayTasks >= d.maxDailyTasks && 'text-red-600 font-bold',
                      )}>
                        {d.todayTasks}/{d.maxDailyTasks}
                      </span>
                    </TableCell>
                    <TableCell className="text-center font-medium">{d.weekTasks}</TableCell>
                    <TableCell className="text-center font-medium">{d.monthTasks}</TableCell>
                    <TableCell className="text-center">
                      <span className={cn(
                        d.weekRejRate > 10 ? 'text-red-600 font-bold' : 'text-muted-foreground',
                      )}>
                        {d.weekRejRate.toFixed(0)}%
                      </span>
                    </TableCell>
                    <TableCell className="text-center">
                      <span className={cn(
                        d.monthRejRate > 10 ? 'text-red-600 font-bold' : 'text-muted-foreground',
                      )}>
                        {d.monthRejRate.toFixed(0)}%
                      </span>
                    </TableCell>
                    <TableCell className="text-center">
                      <span className={cn(
                        d.avgDeliveryHours < 12 ? 'text-green-600' : d.avgDeliveryHours > 24 ? 'text-red-600' : '',
                      )}>
                        {d.avgDeliveryHours > 0 ? `${d.avgDeliveryHours.toFixed(1)}h` : '—'}
                      </span>
                    </TableCell>
                    <TableCell className="text-center">
                      {d.avgAtsScore > 0 ? (
                        <Badge variant={d.avgAtsScore >= 80 ? 'default' : 'outline'} className={cn(
                          'text-xs',
                          d.avgAtsScore >= 80 ? 'bg-green-600' : d.avgAtsScore >= 60 ? 'bg-yellow-500' : 'bg-red-500 text-white',
                        )}>
                          {d.avgAtsScore.toFixed(0)}
                        </Badge>
                      ) : '—'}
                    </TableCell>
                    <TableCell className="text-center">
                      {d.status === 'trainee' && (
                        <Badge variant="outline" className="gap-1 text-xs text-blue-600 border-blue-300">
                          <GraduationCap className="h-3 w-3" /> متدرب
                        </Badge>
                      )}
                      {d.status === 'late' && (
                        <Badge variant="outline" className="gap-1 text-xs text-yellow-600 border-yellow-400 bg-yellow-50">
                          <AlertTriangle className="h-3 w-3" /> متأخر
                        </Badge>
                      )}
                      {d.status === 'active' && (
                        <Badge variant="outline" className="gap-1 text-xs text-green-600 border-green-300">
                          <CheckCircle2 className="h-3 w-3" /> فعال
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
                {designerRows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                      لا يوجد مصممين
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* الرسوم البيانية */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 1. Weekly Rejection Trend — Line Chart */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">اتجاه الرفض الأسبوعي</CardTitle>
            <CardDescription>عدد مرات الرفض لكل مصمم — آخر 4 أسابيع</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={rejectionTrendData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="week" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                {designerRows.map((d, i) => (
                  <Line
                    key={d.uid}
                    type="monotone"
                    dataKey={d.name}
                    stroke={DESIGNER_COLORS[i % DESIGNER_COLORS.length]}
                    strokeWidth={2}
                    dot={{ r: 3 }}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* 3. Daily Completion Rate — Area Chart */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">معدل الإنجاز اليومي</CardTitle>
            <CardDescription>عدد التاسكات المكتملة يومياً — آخر 14 يوم</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <AreaChart data={dailyCompletionData}>
                <defs>
                  <linearGradient id="completionGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.8} />
                    <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0.1} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
                <Tooltip />
                <Area
                  type="monotone"
                  dataKey="completed"
                  name="مكتملة"
                  stroke="#8b5cf6"
                  fill="url(#completionGrad)"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* 2. Service Distribution — Stacked Bar Chart (Full Width) */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">توزيع الخدمات حسب المصمم</CardTitle>
          <CardDescription>عدد التاسكات المكتملة من كل نوع خدمة لكل مصمم</CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={350}>
            <BarChart data={serviceDistData} margin={{ top: 20, right: 30, left: 20, bottom: 60 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis
                dataKey="name"
                angle={-15}
                textAnchor="end"
                height={80}
                tick={{ fontSize: 11 }}
              />
              <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
              <Tooltip />
              <Legend />
              {allServiceTypes.map((sType) => (
                <Bar
                  key={sType}
                  dataKey={sType}
                  stackId="services"
                  fill={SERVICE_COLORS[sType] || '#94a3b8'}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </div>
  );
}
