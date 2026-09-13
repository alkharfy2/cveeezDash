'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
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
  TrendingDown,
  Clock,
  Users,
  AlertTriangle,
  BarChart3,
  FileText,
  CalendarDays,
  Sparkles,
  Loader2,
} from 'lucide-react';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, where, getDocs, orderBy, limit, doc, updateDoc } from 'firebase/firestore';
import { cn } from '@/lib/utils';
import { apiFetch } from '@/lib/api-client';

export default function DailyAutoReportsPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const [tab, setTab] = useState<'daily' | 'weekly'>('daily');
  const [loading, setLoading] = useState(true);
  const [dailyReports, setDailyReports] = useState<any[]>([]);
  const [weeklyReports, setWeeklyReports] = useState<any[]>([]);
  const [selectedReport, setSelectedReport] = useState<any>(null);
  const [filterDays, setFilterDays] = useState('7');

  const hasAccess = user?.role === 'admin' || user?.role === 'team_leader';

  useEffect(() => {
    if (user && !hasAccess) router.push('/dashboard');
  }, [user, hasAccess, router]);

  useEffect(() => {
    if (!hasAccess) return;

    const load = async () => {
      setLoading(true);
      try {
        const daysAgo = new Date();
        daysAgo.setDate(daysAgo.getDate() - parseInt(filterDays));

        const [dailySnap, weeklySnap] = await Promise.all([
          getDocs(query(
            collection(firestore, 'daily-reports'),
            where('type', '==', 'daily'),
            orderBy('createdAt', 'desc'),
            limit(parseInt(filterDays)),
          )).catch(() => ({ docs: [] })),
          getDocs(query(
            collection(firestore, 'daily-reports'),
            where('type', '==', 'weekly'),
            orderBy('createdAt', 'desc'),
            limit(12),
          )).catch(() => ({ docs: [] })),
        ]);

        const daily = dailySnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        const weekly = weeklySnap.docs.map((d) => ({ id: d.id, ...d.data() }));

        setDailyReports(daily);
        setWeeklyReports(weekly);

        if (daily.length > 0) setSelectedReport(daily[0]);
      } catch (error) {
        console.error('Error loading reports:', error);
      } finally {
        setLoading(false);
      }
    };

    load();
  }, [firestore, hasAccess, filterDays]);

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
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
            <FileText className="h-6 w-6 text-blue-600" />
            التقارير التلقائية
          </h1>
          <p className="text-muted-foreground mt-1">تقارير يومية وأسبوعية تلقائية لأداء الفريق</p>
        </div>
        <Select value={filterDays} onValueChange={setFilterDays}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="7">آخر 7 أيام</SelectItem>
            <SelectItem value="14">آخر 14 يوم</SelectItem>
            <SelectItem value="30">آخر 30 يوم</SelectItem>
            <SelectItem value="60">آخر 60 يوم</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as 'daily' | 'weekly')}>
        <TabsList>
          <TabsTrigger value="daily" className="gap-2">
            <CalendarDays className="h-4 w-4" /> يومي
          </TabsTrigger>
          <TabsTrigger value="weekly" className="gap-2">
            <Sparkles className="h-4 w-4" /> أسبوعي (AI)
          </TabsTrigger>
        </TabsList>

        {/* ─── Daily Tab ─── */}
        <TabsContent value="daily" className="space-y-6">
          {dailyReports.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center text-muted-foreground">
                <FileText className="h-12 w-12 mx-auto mb-3 opacity-30" />
                <p>لا توجد تقارير يومية بعد. يتم إنشاؤها تلقائياً الساعة 5:00 PM يومياً.</p>
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Report Date Selector */}
              <div className="flex gap-2 flex-wrap">
                {dailyReports.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => setSelectedReport(r)}
                    className={cn(
                      'px-3 py-1.5 rounded-lg text-sm border transition-all',
                      selectedReport?.id === r.id
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-background hover:bg-muted border-border',
                    )}
                  >
                    {r.date}
                  </button>
                ))}
              </div>

              {selectedReport && selectedReport.type === 'daily' && (
                <DailyReportView report={selectedReport} />
              )}
            </>
          )}
        </TabsContent>

        {/* ─── Weekly Tab ─── */}
        <TabsContent value="weekly" className="space-y-6">
          {weeklyReports.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center text-muted-foreground">
                <Sparkles className="h-12 w-12 mx-auto mb-3 opacity-30" />
                <p>لا توجد تقارير أسبوعية بعد. يتم إنشاؤها تلقائياً كل خميس الساعة 4:00 PM.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-6">
              {weeklyReports.map((r) => (
                <WeeklyReportView key={r.id} report={r} />
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ─── Daily Report View ───
function DailyReportView({ report }: { report: any }) {
  return (
    <div className="space-y-6">
      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-green-100 dark:bg-green-900/30">
                <CheckCircle2 className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">مكتملة اليوم</p>
                <p className="text-2xl font-bold">{report.totalCompleted}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className={cn(
                'p-3 rounded-xl',
                report.rejectionRate > 10 ? 'bg-red-100 dark:bg-red-900/30' : 'bg-orange-100 dark:bg-orange-900/30',
              )}>
                <TrendingDown className={cn(
                  'h-5 w-5',
                  report.rejectionRate > 10 ? 'text-red-600' : 'text-orange-600',
                )} />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">نسبة الرفض</p>
                <p className={cn(
                  'text-2xl font-bold',
                  report.rejectionRate > 10 && 'text-red-600',
                )}>
                  {report.rejectionRate}%
                </p>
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
                <p className="text-sm text-muted-foreground">متوسط التسليم</p>
                <p className="text-2xl font-bold">{report.avgDeliveryHours}h</p>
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
                <p className="text-sm text-muted-foreground">المصممين</p>
                <p className="text-2xl font-bold">{report.activeDesigners}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Extra info */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="pt-6 text-center">
            <p className="text-sm text-muted-foreground">تاسكات نشطة</p>
            <p className="text-xl font-bold">{report.activeTasks ?? '—'}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 text-center">
            <p className="text-sm text-muted-foreground">تاسكات متأخرة</p>
            <p className={cn('text-xl font-bold', (report.delayedTasks ?? 0) > 0 && 'text-red-600')}>
              {report.delayedTasks ?? 0}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 text-center">
            <p className="text-sm text-muted-foreground">أكتر سبب رفض</p>
            <p className="text-sm font-medium mt-1">
              {report.topRejectionReason
                ? `${report.topRejectionReason.reason} (${report.topRejectionReason.count})`
                : '—'}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Designer Performance Table */}
      {report.designerStats && report.designerStats.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">أداء المصممين — {report.date}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
            <Table className="min-w-[500px]">
              <TableHeader>
                <TableRow>
                  <TableHead>المصمم</TableHead>
                  <TableHead className="text-center">مكتملة</TableHead>
                  <TableHead className="text-center">مرفوضة</TableHead>
                  <TableHead className="text-center">نسبة رفض</TableHead>
                  <TableHead className="text-center">الحالة</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.designerStats.map((d: any) => (
                  <TableRow key={d.uid}>
                    <TableCell className="font-medium">
                      {d.isTrainee && <span title="متدرب">🔵 </span>}
                      {d.name}
                    </TableCell>
                    <TableCell className="text-center">{d.completed}</TableCell>
                    <TableCell className="text-center">{d.rejected}</TableCell>
                    <TableCell className="text-center">
                      <span className={cn(d.rejRate > 10 && 'text-red-600 font-bold')}>
                        {d.rejRate.toFixed(0)}%
                      </span>
                    </TableCell>
                    <TableCell className="text-center">
                      {d.isTrainee ? (
                        <Badge variant="outline" className="text-xs text-blue-600">متدرب</Badge>
                      ) : d.rejRate > 10 ? (
                        <Badge variant="destructive" className="text-xs">يحتاج متابعة</Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs text-green-600">جيد</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ─── Weekly Report View (AI) ───
function WeeklyReportView({ report }: { report: any }) {
  const [generating, setGenerating] = useState(false);
  const [aiText, setAiText] = useState(report.aiReport || '');
  const firestore = useFirestore();

  const handleGenerateAI = async () => {
    if (!report.stats) return;
    setGenerating(true);
    try {
      const res = await apiFetch('/api/weekly-comparison', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...report.stats,
          designerHighlights: report.designerHighlights || [],
        }),
      });
      const data = await res.json();
      const text = data.result?.report || data.result || '';
      setAiText(text);

      // Save to Firestore
      if (report.id && firestore) {
        const reportRef = doc(firestore, 'daily-reports', report.id);
        await updateDoc(reportRef, { aiReport: text });
      }
    } catch (err) {
      console.error('AI generation failed:', err);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-purple-500" />
            التقرير الأسبوعي — {report.weekLabel || report.date}
          </CardTitle>
          <Badge variant="outline" className="text-xs">AI Generated</Badge>
        </div>
        <CardDescription>
          {report.periodStart} → {report.periodEnd}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {/* Stats comparison */}
        {report.stats && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
            <StatCompare label="مكتملة" current={report.stats.completedThisWeek} prev={report.stats.completedLastWeek} />
            <StatCompare label="رفض" current={report.stats.rejectionsThisWeek} prev={report.stats.rejectionsLastWeek} inverse />
            <StatCompare label="متوسط تسليم" current={report.stats.avgDeliveryThisWeek} prev={report.stats.avgDeliveryLastWeek} suffix="h" inverse />
            <StatCompare label="متأخرة" current={report.stats.delayedThisWeek} prev={report.stats.delayedLastWeek} inverse />
          </div>
        )}

        {/* AI-generated text */}
        {aiText ? (
          <div className="prose dark:prose-invert max-w-none text-sm leading-relaxed whitespace-pre-line border rounded-lg p-4 bg-muted/30">
            {aiText}
          </div>
        ) : (
          <div className="text-center py-6 border rounded-lg bg-muted/30">
            <Sparkles className="h-8 w-8 mx-auto mb-3 text-purple-400 opacity-50" />
            <p className="text-muted-foreground mb-3">لم يتم إنشاء التحليل الذكي بعد</p>
            <Button onClick={handleGenerateAI} disabled={generating} size="sm" className="gap-2">
              {generating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  جاري التحليل...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  إنشاء تحليل AI
                </>
              )}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// Stat comparison mini-component
function StatCompare({
  label,
  current,
  prev,
  suffix = '',
  inverse = false,
}: {
  label: string;
  current: number;
  prev: number;
  suffix?: string;
  inverse?: boolean;
}) {
  const diff = current - prev;
  const improved = inverse ? diff < 0 : diff > 0;

  return (
    <div className="text-center p-2 rounded-lg bg-muted/50">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-bold">{current}{suffix}</p>
      {prev !== undefined && diff !== 0 && (
        <p className={cn(
          'text-xs',
          improved ? 'text-green-600' : 'text-red-600',
        )}>
          {diff > 0 ? '+' : ''}{diff}{suffix} vs الأسبوع الماضي
        </p>
      )}
    </div>
  );
}
