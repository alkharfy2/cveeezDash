'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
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
  TrendingUp,
  DollarSign,
  BarChart3,
  ShieldAlert,
  Zap,
  UserCheck,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, where, getDocs, Timestamp } from 'firebase/firestore';
import { cn } from '@/lib/utils';

// ─── أنواع ───
type PeriodFilter = 'today' | 'this_week' | 'this_month' | 'last_30';

interface ModeratorRow {
  uid: string;
  name: string;
  tasksCreated: number;
  avgTaskValue: number;
  upsellingRate: number;
  pipelineLeads: number;
  convertedLeads: number;
  conversionRate: number;
  totalRevenue: number;
  avgResponseTimeSec: number;
}

function formatResponseTime(seconds: number): string {
  if (seconds <= 0) return '—';
  if (seconds < 60) return `${seconds} ث`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} د`;
  return `${(seconds / 3600).toFixed(1)} س`;
}

interface AlertItem {
  type: 'error' | 'warning';
  title: string;
  message: string;
}

// ─── ثوابت ───
const MODERATOR_COLORS = [
  '#8b5cf6', '#10b981', '#f59e0b', '#ef4444', '#3b82f6',
  '#ec4899', '#06b6d4', '#84cc16', '#f97316', '#6366f1',
];

const PACKAGE_COLORS: Record<string, string> = {
  'سيرة ذاتية (ATS)': '#3b82f6',
  'سيرة ذاتية (Standard)': '#10b981',
  'تحسين بروفايل لينكدإن': '#f59e0b',
  'سيرة ذاتية بنمط Europass': '#8b5cf6',
  'بورتفوليو أعمال': '#ec4899',
  'تنسيق وتجهيز 10 مواقع توظيف': '#06b6d4',
  'تعديل/تحسين السيرة': '#84cc16',
  'سيرة ذاتية بنمط الخليج': '#f97316',
  'أخرى': '#6366f1',
};

// ATS price threshold for upselling
const ATS_PRICE_THRESHOLD = 250;

// ─── المكون الرئيسي ───
export default function ModeratorPerformancePage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const [period, setPeriod] = useState<PeriodFilter>('this_month');
  const [loading, setLoading] = useState(true);
  const [moderators, setModerators] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [leads, setLeads] = useState<any[]>([]);
  const [waConversations, setWaConversations] = useState<any[]>([]);

  const hasAccess = user?.role === 'admin' || user?.role === 'team_leader' || user?.role === 'moderator_manager';

  useEffect(() => {
    if (user && !hasAccess) router.push('/dashboard');
  }, [user, hasAccess, router]);

  // ─── حساب نطاقات التواريخ ───
  const dateRanges = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekStart = new Date(todayStart);
    weekStart.setDate(weekStart.getDate() - weekStart.getDay());
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    let periodStart: Date;
    switch (period) {
      case 'today': periodStart = todayStart; break;
      case 'this_week': periodStart = weekStart; break;
      case 'this_month': periodStart = monthStart; break;
      case 'last_30': periodStart = thirtyDaysAgo; break;
      default: periodStart = monthStart;
    }

    return { todayStart, weekStart, monthStart, thirtyDaysAgo, periodStart, now };
  }, [period]);

  // ─── جلب البيانات ───
  useEffect(() => {
    if (!hasAccess || !firestore) return;

    const loadData = async () => {
      setLoading(true);
      try {
        const thirtyDaysTs = Timestamp.fromDate(dateRanges.thirtyDaysAgo);

        const [moderatorsSnap, tasksSnap, leadsSnap, waConvsSnap] = await Promise.all([
          getDocs(query(
            collection(firestore, 'users'),
            where('role', '==', 'moderator'),
            where('isActive', '==', true),
          )),
          getDocs(query(
            collection(firestore, 'tasks'),
            where('createdAt', '>=', thirtyDaysTs),
          )),
          getDocs(query(
            collection(firestore, 'leads'),
          )).catch(() => ({ docs: [] })),
          getDocs(query(
            collection(firestore, 'whatsapp_conversations'),
            where('responseTimeSeconds', '>', 0),
          )).catch(() => ({ docs: [] })),
        ]);

        setModerators(moderatorsSnap.docs.map(d => ({ id: d.id, ...d.data() })));
        setTasks(tasksSnap.docs.map(d => ({ id: d.id, ...d.data() })));
        setLeads(leadsSnap.docs.map(d => ({ id: d.id, ...d.data() })));
        setWaConversations(waConvsSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      } catch (error) {
        console.error('Error loading moderator data:', error);
      } finally {
        setLoading(false);
      }
    };

    loadData();
  }, [firestore, hasAccess, dateRanges.thirtyDaysAgo]);

  const toDateSafe = (ts: any): Date | null => {
    if (!ts) return null;
    return ts.toDate ? ts.toDate() : new Date(ts);
  };

  // ─── حساب بيانات الجدول ───
  const moderatorRows: ModeratorRow[] = useMemo(() => {
    if (!moderators.length) return [];

    return moderators.map(mod => {
      const uid = mod.uid || mod.id;

      // تاسكات المودريتور في الفترة المحددة
      const myTasks = tasks.filter(t => {
        const modId = t.moderatorId || t.createdBy;
        if (modId !== uid) return false;
        const d = toDateSafe(t.createdAt);
        return d && d >= dateRanges.periodStart;
      });

      const tasksCreated = myTasks.length;
      const totalRevenue = myTasks.reduce((sum, t) => sum + (t.financialTotal || 0), 0);
      const avgTaskValue = tasksCreated > 0 ? Math.round(totalRevenue / tasksCreated) : 0;

      // Upselling: تاسكات بسعر أعلى من ATS (250 جنيه)
      const upsellingTasks = myTasks.filter(t => (t.financialTotal || 0) > ATS_PRICE_THRESHOLD);
      const upsellingRate = tasksCreated > 0 ? Math.round((upsellingTasks.length / tasksCreated) * 100) : 0;

      // عملاء Pipeline
      const myLeads = leads.filter(l => l.assignedModerator === uid);
      const pipelineLeads = myLeads.length;
      const convertedLeads = myLeads.filter(l => l.stage === 'sold').length;
      const conversionRate = pipelineLeads > 0 ? Math.round((convertedLeads / pipelineLeads) * 100) : 0;

      // متوسط زمن الرد من WhatsApp
      const myConvs = waConversations.filter(c => c.assignedModerator === uid && c.responseTimeSeconds > 0);
      const avgResponseTimeSec = myConvs.length > 0
        ? Math.round(myConvs.reduce((sum: number, c: any) => sum + c.responseTimeSeconds, 0) / myConvs.length)
        : 0;

      return {
        uid,
        name: mod.name || mod.email || uid,
        tasksCreated,
        avgTaskValue,
        upsellingRate,
        pipelineLeads,
        convertedLeads,
        conversionRate,
        totalRevenue,
        avgResponseTimeSec,
      };
    }).sort((a, b) => b.tasksCreated - a.tasksCreated);
  }, [moderators, tasks, leads, waConversations, dateRanges.periodStart]);

  // ─── KPI Summary ───
  const summary = useMemo(() => {
    const totalTasks = moderatorRows.reduce((s, m) => s + m.tasksCreated, 0);
    const totalRevenue = moderatorRows.reduce((s, m) => s + m.totalRevenue, 0);
    const avgValue = totalTasks > 0 ? Math.round(totalRevenue / totalTasks) : 0;

    const allUpsellingTasks = tasks.filter(t => {
      const d = toDateSafe(t.createdAt);
      return d && d >= dateRanges.periodStart && (t.financialTotal || 0) > ATS_PRICE_THRESHOLD;
    }).length;
    const allPeriodTasks = tasks.filter(t => {
      const d = toDateSafe(t.createdAt);
      return d && d >= dateRanges.periodStart;
    }).length;
    const overallUpselling = allPeriodTasks > 0 ? Math.round((allUpsellingTasks / allPeriodTasks) * 100) : 0;

    const totalConverted = moderatorRows.reduce((s, m) => s + m.convertedLeads, 0);

    // متوسط زمن الرد الإجمالي
    const modsWithResponse = moderatorRows.filter(m => m.avgResponseTimeSec > 0);
    const overallAvgResponse = modsWithResponse.length > 0
      ? Math.round(modsWithResponse.reduce((s, m) => s + m.avgResponseTimeSec, 0) / modsWithResponse.length)
      : 0;

    return { totalTasks, avgValue, overallUpselling, totalConverted, activeModerators: moderatorRows.length, overallAvgResponse };
  }, [moderatorRows, tasks, dateRanges.periodStart]);

  // ─── تنبيهات أوتوماتيك ───
  const alerts: AlertItem[] = useMemo(() => {
    const list: AlertItem[] = [];
    for (const m of moderatorRows) {
      if (m.upsellingRate < 20 && m.tasksCreated >= 3) {
        list.push({
          type: 'warning',
          title: `${m.name} — معدل Upselling منخفض`,
          message: `معدل Upselling ${m.upsellingRate}% (الهدف 20%)`,
        });
      }
      if (m.conversionRate < 15 && m.pipelineLeads >= 5) {
        list.push({
          type: 'warning',
          title: `${m.name} — معدل تحويل منخفض`,
          message: `معدل التحويل ${m.conversionRate}% (الهدف 15%) — ${m.convertedLeads} من ${m.pipelineLeads}`,
        });
      }
      // تحقق لو المودريتور ما أنشأش تاسك اليوم
      if (period !== 'today') {
        const todayTasks = tasks.filter(t => {
          const modId = t.moderatorId || t.createdBy;
          if (modId !== m.uid) return false;
          const d = toDateSafe(t.createdAt);
          return d && d >= dateRanges.todayStart;
        }).length;
        if (todayTasks === 0 && dateRanges.now.getHours() >= 12) {
          list.push({
            type: 'error',
            title: `${m.name} — لم ينشئ أي تاسك اليوم`,
            message: 'الشيفت بدأ ولم يتم إنشاء أي تاسك حتى الآن',
          });
        }
      }
    }
    return list;
  }, [moderatorRows, tasks, dateRanges, period]);

  // ─── بيانات Bar Chart: مقارنة تاسكات لكل مودريتور ───
  const barChartData = useMemo(() => {
    return moderatorRows.map(m => ({
      name: m.name,
      'التاسكات': m.tasksCreated,
      'الإيراد': Math.round(m.totalRevenue / 100), // بالمئات لعرض أفضل
    }));
  }, [moderatorRows]);

  // ─── بيانات Pie Chart: توزيع الباقات ───
  const pieChartData = useMemo(() => {
    const packageMap: Record<string, number> = {};

    tasks.filter(t => {
      const d = toDateSafe(t.createdAt);
      return d && d >= dateRanges.periodStart;
    }).forEach(t => {
      const services = t.services || [];
      if (services.length === 0) {
        packageMap['أخرى'] = (packageMap['أخرى'] || 0) + 1;
      } else {
        services.forEach((s: any) => {
          const name = s.type || 'أخرى';
          packageMap[name] = (packageMap[name] || 0) + 1;
        });
      }
    });

    return Object.entries(packageMap)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);
  }, [tasks, dateRanges.periodStart]);

  if (!user || !hasAccess || loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          {[1, 2, 3, 4, 5].map(i => <Skeleton key={i} className="h-28" />)}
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
            <UserCheck className="h-6 w-6 text-teal-600" />
            أداء المودريتور
          </h1>
          <p className="text-muted-foreground mt-1">تحليل شامل لأداء فريق المبيعات والمودريتور</p>
        </div>
        <Select value={period} onValueChange={v => setPeriod(v as PeriodFilter)}>
          <SelectTrigger className="w-full sm:w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="today">اليوم</SelectItem>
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
              variant={alert.type === 'error' ? 'destructive' : 'default'}
              className={cn(
                alert.type === 'warning' && 'border-yellow-400 bg-yellow-50 dark:bg-yellow-950/20',
              )}
            >
              {alert.type === 'warning' ? (
                <AlertTriangle className="h-4 w-4 text-yellow-600" />
              ) : (
                <ShieldAlert className="h-4 w-4" />
              )}
              <AlertTitle>{alert.title}</AlertTitle>
              <AlertDescription>{alert.message}</AlertDescription>
            </Alert>
          ))}
        </div>
      )}

      {/* 5 KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-teal-100 dark:bg-teal-900/30">
                <BarChart3 className="h-5 w-5 text-teal-600" />
              </div>
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">إجمالي التاسكات</p>
                <p className="text-xl sm:text-2xl font-bold">{summary.totalTasks}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-green-100 dark:bg-green-900/30">
                <DollarSign className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">متوسط قيمة التاسك</p>
                <p className="text-xl sm:text-2xl font-bold">{summary.avgValue} ج</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className={cn(
                'p-3 rounded-xl',
                summary.overallUpselling < 20 ? 'bg-yellow-100 dark:bg-yellow-900/30' : 'bg-emerald-100 dark:bg-emerald-900/30',
              )}>
                <TrendingUp className={cn(
                  'h-5 w-5',
                  summary.overallUpselling < 20 ? 'text-yellow-600' : 'text-emerald-600',
                )} />
              </div>
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">نسبة Upselling</p>
                <p className="text-xl sm:text-2xl font-bold">{summary.overallUpselling}%</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-blue-100 dark:bg-blue-900/30">
                <Clock className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">متوسط زمن الرد</p>
                <p className="text-xl sm:text-2xl font-bold">
                  {summary.overallAvgResponse > 0 ? formatResponseTime(summary.overallAvgResponse) : '—'}
                </p>
                {summary.overallAvgResponse === 0 && (
                  <p className="text-[10px] text-muted-foreground">لا توجد بيانات</p>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-purple-100 dark:bg-purple-900/30">
                <CheckCircle2 className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">عملاء محوّلين</p>
                <p className="text-xl sm:text-2xl font-bold">{summary.totalConverted}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* جدول المودريتور التفصيلي */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">جدول أداء المودريتور التفصيلي</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table className="min-w-[700px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-[140px]">المودريتور</TableHead>
                  <TableHead className="text-center">التاسكات المنشأة</TableHead>
                  <TableHead className="text-center">متوسط القيمة</TableHead>
                  <TableHead className="text-center">% Upselling</TableHead>
                  <TableHead className="text-center">عملاء Pipeline</TableHead>
                  <TableHead className="text-center">محوّلين</TableHead>
                  <TableHead className="text-center">معدل التحويل</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {moderatorRows.map(m => (
                  <TableRow
                    key={m.uid}
                    className={cn(
                      m.upsellingRate < 20 && m.tasksCreated >= 3 && 'bg-yellow-50/50 dark:bg-yellow-950/10',
                      m.conversionRate < 15 && m.pipelineLeads >= 5 && 'bg-red-50/50 dark:bg-red-950/10',
                    )}
                  >
                    <TableCell className="font-medium">{m.name}</TableCell>
                    <TableCell className="text-center font-medium">{m.tasksCreated}</TableCell>
                    <TableCell className="text-center">{m.avgTaskValue.toLocaleString()} ج</TableCell>
                    <TableCell className="text-center">
                      <Badge
                        variant="outline"
                        className={cn(
                          'text-xs',
                          m.upsellingRate >= 20 ? 'text-green-600 border-green-300' : 'text-yellow-600 border-yellow-400',
                        )}
                      >
                        {m.upsellingRate}%
                      </Badge>
                    </TableCell>
                    <TableCell className="text-center">{m.pipelineLeads}</TableCell>
                    <TableCell className="text-center font-medium text-green-600">{m.convertedLeads}</TableCell>
                    <TableCell className="text-center">
                      <Badge
                        variant="outline"
                        className={cn(
                          'text-xs',
                          m.conversionRate >= 15 ? 'text-green-600 border-green-300' : 'text-red-600 border-red-400',
                        )}
                      >
                        {m.conversionRate}%
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
                {moderatorRows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                      لا يوجد مودريتور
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
        {/* Bar Chart: مقارنة التاسكات */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">مقارنة التاسكات لكل مودريتور</CardTitle>
            <CardDescription>عدد التاسكات المنشأة في الفترة المحددة</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={barChartData} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" tick={{ fontSize: 12 }} allowDecimals={false} />
                <YAxis dataKey="name" type="category" tick={{ fontSize: 12 }} width={80} />
                <Tooltip />
                <Legend />
                <Bar dataKey="التاسكات" fill="#0d9488" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Pie Chart: توزيع الباقات */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">توزيع الباقات المبيعة</CardTitle>
            <CardDescription>نسبة كل باقة من إجمالي المبيعات</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <PieChart>
                <Pie
                  data={pieChartData}
                  cx="50%"
                  cy="50%"
                  labelLine={false}
                  label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                  outerRadius={100}
                  fill="#8884d8"
                  dataKey="value"
                >
                  {pieChartData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={PACKAGE_COLORS[entry.name] || MODERATOR_COLORS[index % MODERATOR_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
