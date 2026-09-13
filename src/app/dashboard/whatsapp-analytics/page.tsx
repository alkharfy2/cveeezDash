'use client';
import { apiFetch } from '@/lib/api-client';

import React, { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useUser } from '@/firebase';
import {
  MessageCircle,
  TrendingUp,
  Clock,
  Users,
  Bot,
  Send,
  ArrowDownLeft,
  ArrowUpRight,
  Target,
  Loader2,
  Flame,
} from 'lucide-react';
import { format, startOfMonth, endOfMonth, startOfYear, endOfYear, subMonths } from 'date-fns';

const DailyMessagesChart = dynamic(
  () => import('@/components/charts/DailyMessagesChart').then(m => m.DailyMessagesChart),
  { ssr: false }
);
const ModeratorPerformanceChart = dynamic(
  () => import('@/components/charts/ModeratorPerformanceChart').then(m => m.ModeratorPerformanceChart),
  { ssr: false }
);
const PeakHoursHeatmap = dynamic(
  () => import('@/components/charts/PeakHoursHeatmap').then(m => m.PeakHoursHeatmap),
  { ssr: false }
);
const HourlyDistribution = dynamic(
  () => import('@/components/charts/HourlyDistribution').then(m => m.HourlyDistribution),
  { ssr: false }
);
const DailyDistribution = dynamic(
  () => import('@/components/charts/DailyDistribution').then(m => m.DailyDistribution),
  { ssr: false }
);

const ALLOWED_ROLES = ['admin', 'team_leader'];

type DateRange = 'this_month' | 'last_month' | 'this_year' | 'all_time';

interface AnalyticsData {
  totalConversations: number;
  activeConversations: number;
  resolvedConversations: number;
  totalMessages: number;
  inboundMessages: number;
  outboundMessages: number;
  avgResponseTimeSeconds: number;
  aiSuggestionsCount: number;
  aiAutoSentCount: number;
  leadsCreated: number;
  moderatorStats: Array<{
    moderatorId: string;
    moderatorName: string;
    conversationCount: number;
    messageCount: number;
    avgResponseTime: number;
  }>;
  dailyMessages: Array<{
    date: string;
    inbound: number;
    outbound: number;
  }>;
}

function formatResponseTime(seconds: number): string {
  if (seconds === 0) return '—';
  if (seconds < 60) return `${seconds} ثانية`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} دقيقة`;
  const hours = Math.floor(seconds / 3600);
  const mins = Math.round((seconds % 3600) / 60);
  return `${hours} ساعة ${mins > 0 ? `و ${mins} دقيقة` : ''}`;
}

function StatCard({
  title,
  value,
  description,
  icon: Icon,
  color,
}: {
  title: string;
  value: string | number;
  description?: string;
  icon: React.ElementType;
  color: string;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        <div className={`p-2 rounded-lg ${color}`}>
          <Icon className="h-4 w-4 text-white" />
        </div>
      </CardHeader>
      <CardContent>
        <div className="text-xl sm:text-2xl font-bold truncate">{value}</div>
        {description && (
          <p className="text-xs text-muted-foreground mt-1">{description}</p>
        )}
      </CardContent>
    </Card>
  );
}

export default function WhatsAppAnalyticsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();

  const [dateRange, setDateRange] = useState<DateRange>('this_month');
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [peakData, setPeakData] = useState<any>(null);
  const [peakPeriod, setPeakPeriod] = useState<'week' | 'month' | '3months'>('month');
  const [peakLoading, setPeakLoading] = useState(false);

  const userRole = (user as { role?: string })?.role;

  // Auth guard
  useEffect(() => {
    if (!userLoading && (!user || !ALLOWED_ROLES.includes(userRole || ''))) {
      router.push('/dashboard');
    }
  }, [user, userLoading, userRole, router]);

  const getDateParams = useCallback((range: DateRange) => {
    const now = new Date();
    switch (range) {
      case 'this_month':
        return { start: format(startOfMonth(now), 'yyyy-MM-dd'), end: format(endOfMonth(now), 'yyyy-MM-dd') };
      case 'last_month': {
        const lastMonth = subMonths(now, 1);
        return { start: format(startOfMonth(lastMonth), 'yyyy-MM-dd'), end: format(endOfMonth(lastMonth), 'yyyy-MM-dd') };
      }
      case 'this_year':
        return { start: format(startOfYear(now), 'yyyy-MM-dd'), end: format(endOfYear(now), 'yyyy-MM-dd') };
      case 'all_time':
        return {};
    }
  }, []);

  useEffect(() => {
    if (!user || !ALLOWED_ROLES.includes(userRole || '')) return;

    setLoading(true);
    const params = getDateParams(dateRange);
    const searchParams = new URLSearchParams();
    if (params.start) searchParams.set('start', params.start);
    if (params.end) searchParams.set('end', params.end);

    apiFetch(`/api/whatsapp/analytics?${searchParams.toString()}`)
      .then(r => {
        if (!r.ok) throw new Error('API error');
        return r.json();
      })
      .then(setData)
      .catch(err => {
        console.error('Analytics fetch error:', err);
        setData(null);
      })
      .finally(() => setLoading(false));
  }, [dateRange, user, userRole, getDateParams]);

  // Fetch peak hours data
  useEffect(() => {
    if (!user || !ALLOWED_ROLES.includes(userRole || '')) return;
    setPeakLoading(true);
    apiFetch(`/api/analytics/peak-hours?period=${peakPeriod}`)
      .then(r => r.json())
      .then(setPeakData)
      .catch(() => setPeakData(null))
      .finally(() => setPeakLoading(false));
  }, [peakPeriod, user, userRole]);

  if (userLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (!user || !ALLOWED_ROLES.includes(userRole || '')) {
    return null;
  }

  const dateRangeLabels: Record<DateRange, string> = {
    this_month: 'هذا الشهر',
    last_month: 'الشهر الماضي',
    this_year: 'هذا العام',
    all_time: 'كل الوقت',
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold">تحليلات واتساب</h1>
          <p className="text-muted-foreground text-sm">إحصائيات شاملة لمحادثات واتساب</p>
        </div>
        <Select value={dateRange} onValueChange={(v) => setDateRange(v as DateRange)}>
          <SelectTrigger className="w-full sm:w-[180px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="this_month">هذا الشهر</SelectItem>
            <SelectItem value="last_month">الشهر الماضي</SelectItem>
            <SelectItem value="this_year">هذا العام</SelectItem>
            <SelectItem value="all_time">كل الوقت</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
          <Skeleton className="h-96" />
        </div>
      ) : data ? (
        <>
          {/* Stat Cards - Row 1 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="إجمالي المحادثات"
              value={data.totalConversations}
              description={`${data.activeConversations} نشطة · ${data.resolvedConversations} محلولة`}
              icon={MessageCircle}
              color="bg-blue-500"
            />
            <StatCard
              title="إجمالي الرسائل"
              value={data.totalMessages}
              description={`${data.inboundMessages} واردة · ${data.outboundMessages} صادرة`}
              icon={Send}
              color="bg-green-500"
            />
            <StatCard
              title="متوسط وقت الرد"
              value={formatResponseTime(data.avgResponseTimeSeconds)}
              description="من أول رسالة للعميل حتى أول رد"
              icon={Clock}
              color="bg-amber-500"
            />
            <StatCard
              title="المشرفون النشطون"
              value={data.moderatorStats.length}
              description="مشرفون لديهم محادثات"
              icon={Users}
              color="bg-purple-500"
            />
          </div>

          {/* Stat Cards - Row 2 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="اقتراحات AI"
              value={data.aiSuggestionsCount}
              description={`${data.aiAutoSentCount} تم إرسالها تلقائياً`}
              icon={Bot}
              color="bg-indigo-500"
            />
            <StatCard
              title="عملاء محتملون"
              value={data.leadsCreated}
              description="تم إنشاؤهم من واتساب"
              icon={Target}
              color="bg-rose-500"
            />
            <StatCard
              title="رسائل واردة"
              value={data.inboundMessages}
              icon={ArrowDownLeft}
              color="bg-cyan-500"
            />
            <StatCard
              title="رسائل صادرة"
              value={data.outboundMessages}
              icon={ArrowUpRight}
              color="bg-teal-500"
            />
          </div>

          {/* Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <DailyMessagesChart data={data.dailyMessages} />
            <ModeratorPerformanceChart data={data.moderatorStats} />
          </div>

          {/* Peak Hours Section */}
          <div className="space-y-4 mt-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Flame className="h-5 w-5 text-orange-500" />
                <h2 className="text-lg font-bold">أوقات الذروة</h2>
              </div>
              <Select value={peakPeriod} onValueChange={(v) => setPeakPeriod(v as 'week' | 'month' | '3months')}>
                <SelectTrigger className="w-[140px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="week">آخر أسبوع</SelectItem>
                  <SelectItem value="month">آخر شهر</SelectItem>
                  <SelectItem value="3months">آخر 3 شهور</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {peakLoading ? (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Skeleton className="h-80" />
                <Skeleton className="h-80" />
              </div>
            ) : peakData ? (
              <>
                {/* Insights Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <StatCard title="أكثر ساعة" value={peakData.insights?.busiestHour || '—'} icon={Clock} color="bg-red-500" />
                  <StatCard title="أكثر يوم" value={peakData.insights?.busiestDay || '—'} icon={TrendingUp} color="bg-orange-500" />
                  <StatCard title="أهدأ ساعة" value={peakData.insights?.quietestHour || '—'} icon={Clock} color="bg-blue-500" />
                  <StatCard title="إجمالي رسائل الفترة" value={peakData.insights?.totalMessages || 0} icon={MessageCircle} color="bg-emerald-500" />
                </div>
                {peakData.insights?.recommendation && (
                  <Card>
                    <CardContent className="py-3 px-4">
                      <p className="text-sm text-amber-700 dark:text-amber-300">💡 {peakData.insights.recommendation}</p>
                    </CardContent>
                  </Card>
                )}
                <PeakHoursHeatmap data={peakData.heatmap || []} />
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <HourlyDistribution data={peakData.hourlyDistribution || []} peakHours={peakData.peakHours || []} />
                  <DailyDistribution data={peakData.dailyDistribution || []} peakDays={peakData.peakDays || []} />
                </div>
              </>
            ) : (
              <Card>
                <CardContent className="flex items-center justify-center h-40">
                  <p className="text-muted-foreground">لا توجد بيانات أوقات الذروة</p>
                </CardContent>
              </Card>
            )}
          </div>
        </>
      ) : (
        <Card>
          <CardContent className="flex items-center justify-center h-40">
            <p className="text-muted-foreground">فشل في تحميل البيانات</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
