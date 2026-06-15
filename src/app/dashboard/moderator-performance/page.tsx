'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  BarChart, Bar, Cell, LineChart, Line, ComposedChart, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer,
} from 'recharts';
import {
  UserCheck, MessageSquare, DollarSign, Clock, TrendingUp, Star, Users,
  Download, RefreshCw, ChevronDown, AlertTriangle, ShoppingBag,
} from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { getAdSpendDailyByDateRange } from '@/lib/facebook-ads-service';
import { cn } from '@/lib/utils';
import { format, startOfWeek, startOfMonth } from 'date-fns';

// ── stable per-moderator colors; gray reserved for team average ──
const MOD_COLORS = [
  '#8b5cf6', '#10b981', '#f59e0b', '#ef4444', '#3b82f6',
  '#ec4899', '#06b6d4', '#84cc16', '#f97316', '#6366f1',
  '#14b8a6', '#e11d48',
];
const TEAM_COLOR = '#9ca3af';

type Period = 'today' | 'this_week' | 'this_month' | 'custom';
type RankMetric = 'msgsReplied' | 'converted' | 'revenue' | 'conversionRate' | 'upsellingRate';
type TrendMetric = 'msgs' | 'revenue' | 'converted';

interface ModRow {
  uid: string; name: string;
  tasks: number; revenue: number; avgTaskValue: number; buyers: number;
  upsellingRate: number; pipeline: number; converted: number; conversionRate: number;
  medianResponseSec: number; lateCount: number; lateRate: number;
  conversations: number; activeConvs: number; msgsReplied: number;
  ratingExcellent: number; ratingGood: number; ratingPoor: number; noRating: number;
  ratingTotal: number; ratingCoverage: number;
}
interface ApiData {
  range: { start: number; end: number };
  moderators: ModRow[];
  team: {
    tasks: number; revenue: number; buyers: number; converted: number; pipeline: number;
    msgsReplied: number; ratingExcellent: number; ratingTotal: number; conversations: number;
    activeModerators: number;
  };
  daily: Array<{ date: string; mods: Record<string, { msgs: number; revenue: number; tasks: number; converted: number }> }>;
}

const fmtTime = (s: number) => s <= 0 ? '—' : s < 60 ? `${s} ث` : s < 3600 ? `${Math.round(s / 60)} د` : `${(s / 3600).toFixed(1)} س`;
const fmtNum = (n: number) => Math.round(n).toLocaleString('en-US');

function rangeFor(period: Period, custom: { from: string; to: string }): { start: Date; end: Date } {
  const now = new Date();
  const end = now;
  if (period === 'today') return { start: new Date(now.getFullYear(), now.getMonth(), now.getDate()), end };
  if (period === 'this_week') return { start: startOfWeek(now, { weekStartsOn: 6 }), end };
  if (period === 'this_month') return { start: startOfMonth(now), end };
  // custom
  const s = custom.from ? new Date(custom.from + 'T00:00:00') : startOfMonth(now);
  const e = custom.to ? new Date(custom.to + 'T23:59:59') : now;
  return { start: s, end: e };
}

function Delta({ curr, prev, goodWhenUp = true }: { curr: number; prev?: number; goodWhenUp?: boolean }) {
  if (prev == null) return null;
  if (prev === 0) return curr > 0 ? <span className="text-[10px] font-medium text-emerald-600">جديد</span> : null;
  const d = Math.round(((curr - prev) / Math.abs(prev)) * 100);
  const up = d >= 0; const good = goodWhenUp ? up : !up;
  return <span className={cn('text-[11px] font-bold', good ? 'text-emerald-600' : 'text-red-600')}>{up ? '▲' : '▼'} {Math.abs(d)}%</span>;
}

function Kpi({ title, value, sub, icon: Icon, tone = 'default', estimate, delta }: {
  title: string; value: React.ReactNode; sub?: React.ReactNode; icon: React.ElementType;
  tone?: 'default' | 'good' | 'warn' | 'bad'; estimate?: boolean; delta?: React.ReactNode;
}) {
  const ic: Record<string, string> = {
    default: 'text-primary bg-primary/10', good: 'text-emerald-600 bg-emerald-100 dark:bg-emerald-900/30',
    warn: 'text-amber-600 bg-amber-100 dark:bg-amber-900/30', bad: 'text-red-600 bg-red-100 dark:bg-red-900/30',
  };
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs sm:text-sm text-muted-foreground flex items-center gap-1">
              {title}
              {estimate && <Badge variant="outline" className="text-[9px] h-4 px-1 text-amber-600 border-amber-400">تقديري</Badge>}
            </p>
            <p className="text-xl sm:text-2xl font-bold mt-1.5 flex items-center gap-2 flex-wrap">{value} {delta}</p>
            {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
          </div>
          <div className={cn('p-2.5 rounded-xl shrink-0', ic[tone])}><Icon className="h-5 w-5" /></div>
        </div>
      </CardContent>
    </Card>
  );
}

export default function ModeratorPerformancePage() {
  const { user } = useUser();
  const router = useRouter();
  const hasAccess = user?.role === 'admin' || user?.role === 'team_leader' || user?.role === 'moderator_manager';

  const [period, setPeriod] = useState<Period>('this_month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [selected, setSelected] = useState<Set<string>>(new Set()); // empty = all
  const [data, setData] = useState<ApiData | null>(null);
  const [prevData, setPrevData] = useState<ApiData | null>(null);
  const [adSpend, setAdSpend] = useState<number | null>(null);
  const [dailySpend, setDailySpend] = useState<Record<string, number>>({});
  const [compare, setCompare] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rankMetric, setRankMetric] = useState<RankMetric>('msgsReplied');
  const [trendMetric, setTrendMetric] = useState<TrendMetric>('msgs');

  useEffect(() => { if (user && !hasAccess) router.push('/dashboard'); }, [user, hasAccess, router]);

  const { start, end } = useMemo(() => rangeFor(period, custom), [period, custom]);

  const load = useCallback(async () => {
    if (!hasAccess) return;
    setLoading(true); setError(null);
    try {
      const res = await apiFetch(`/api/moderator-performance?start=${start.toISOString()}&end=${end.toISOString()}`);
      const json = await res.json();
      if (!res.ok) { setError(json.error || 'فشل التحميل'); setData(null); }
      else setData(json);

      // ad spend with daily breakdown (client-side; best-effort)
      const f = (d: Date) => format(d, 'yyyy-MM-dd');
      try {
        const ad = await getAdSpendDailyByDateRange(f(start), f(end));
        setAdSpend(ad?.total ?? null);
        const map: Record<string, number> = {};
        (ad?.daily || []).forEach(d => { map[d.date] = d.spend; });
        setDailySpend(map);
      } catch { setAdSpend(null); setDailySpend({}); }

      // previous equal-length period (for delta comparison)
      if (compare) {
        try {
          const len = end.getTime() - start.getTime();
          const pEnd = new Date(start.getTime() - 1);
          const pStart = new Date(start.getTime() - len);
          const pres = await apiFetch(`/api/moderator-performance?start=${pStart.toISOString()}&end=${pEnd.toISOString()}`);
          const pjson = await pres.json();
          setPrevData(pres.ok ? pjson : null);
        } catch { setPrevData(null); }
      } else {
        setPrevData(null);
      }
    } catch (e) {
      setError(String(e)); setData(null);
    } finally {
      setLoading(false);
    }
  }, [hasAccess, start, end, compare]);

  useEffect(() => { load(); }, [load]);

  const allMods = data?.moderators || [];
  // stable color per uid based on full sorted list
  const colorByUid = useMemo(() => {
    const m: Record<string, string> = {};
    allMods.forEach((mod, i) => { m[mod.uid] = MOD_COLORS[i % MOD_COLORS.length]; });
    return m;
  }, [allMods]);

  const visibleMods = useMemo(
    () => selected.size === 0 ? allMods : allMods.filter(m => selected.has(m.uid)),
    [allMods, selected]
  );

  // cost (team accurate, per-mod estimate)
  const adWithVat = adSpend != null ? adSpend * 1.18 : null;
  const team = data?.team;
  const blendedCostPerMsg = adWithVat != null && team && team.msgsReplied > 0 ? adWithVat / team.msgsReplied : null;
  const teamCPA = adWithVat != null && team && team.converted > 0 ? adWithVat / team.converted : null;
  const teamConvRate = team && team.pipeline > 0 ? Math.round((team.converted / team.pipeline) * 100) : 0;
  const teamCoverage = team && team.conversations > 0 ? Math.round((team.ratingTotal / team.conversations) * 100) : 0;
  const teamMedianResp = useMemo(() => {
    const v = visibleMods.map(m => m.medianResponseSec).filter(x => x > 0);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : 0;
  }, [visibleMods]);

  const toggleMod = (uid: string) => setSelected(prev => {
    const n = new Set(prev); if (n.has(uid)) n.delete(uid); else n.add(uid); return n;
  });

  // ── chart data ──
  const rankData = useMemo(() => {
    const get = (m: ModRow) => m[rankMetric] as number;
    return [...visibleMods].sort((a, b) => get(b) - get(a)).map(m => ({ name: m.name.split(' ')[0], uid: m.uid, value: get(m) }));
  }, [visibleMods, rankMetric]);

  const trendData = useMemo(() => {
    if (!data) return [];
    const uids = visibleMods.map(m => m.uid);
    return data.daily.map(d => {
      const row: Record<string, number | string> = { date: d.date.slice(5) };
      for (const uid of uids) row[uid] = d.mods[uid]?.[trendMetric] ?? 0;
      return row;
    });
  }, [data, visibleMods, trendMetric]);

  const ratingsData = useMemo(() => visibleMods.map(m => ({
    name: m.name.split(' ')[0],
    'ممتاز': m.ratingExcellent, 'جيد': m.ratingGood, 'ضعيف': m.ratingPoor, 'بدون تقييم': m.noRating,
  })), [visibleMods]);

  const costRevData = useMemo(() => {
    if (!data) return [];
    return data.daily.map(d => {
      const rev = Object.values(d.mods).reduce((s, x) => s + (x.revenue || 0), 0);
      return { date: d.date.slice(5), revenue: Math.round(rev), spend: Math.round((dailySpend[d.date] ?? 0) * 1.18) };
    });
  }, [data, dailySpend]);

  const exportCSV = () => {
    const head = ['المودريتور', 'رسائل مردودة', 'تكلفة الرسالة', 'محادثات', 'متوسط الرد', 'متأخر %', 'تحويل %', 'محوّلين', 'اشتروا', 'إيراد', 'Upselling %', 'ممتاز', 'تغطية %'];
    const rows = visibleMods.map(m => [
      m.name, m.msgsReplied, blendedCostPerMsg != null ? (blendedCostPerMsg).toFixed(2) : '—',
      m.conversations, fmtTime(m.medianResponseSec), m.lateRate, m.conversionRate, m.converted,
      m.buyers, m.revenue, m.upsellingRate, m.ratingExcellent, m.ratingCoverage,
    ]);
    const csv = [head, ...rows].map(r => r.join(',')).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `moderator_performance_${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
  };

  if (!user || !hasAccess) return <div className="p-6"><Skeleton className="h-10 w-64" /></div>;

  const rankMetricLabel: Record<RankMetric, string> = {
    msgsReplied: 'رسائل مردودة', converted: 'عملاء محوّلين', revenue: 'الإيراد',
    conversionRate: 'نسبة التحويل %', upsellingRate: 'Upselling %',
  };
  const trendMetricLabel: Record<TrendMetric, string> = { msgs: 'الرسائل', revenue: 'الإيراد', converted: 'التحويلات' };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
              <UserCheck className="h-6 w-6 text-teal-600" /> أداء المودريتور
            </h1>
            <p className="text-muted-foreground text-sm mt-1">مقارنة وتحليل أداء فريق المبيعات — اختر مودريتور أو أكتر وأي فترة</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={load} disabled={loading} className="gap-2">
              <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} /> تحديث
            </Button>
            <Button variant="outline" size="sm" onClick={exportCSV} className="gap-2">
              <Download className="h-4 w-4" /> CSV
            </Button>
          </div>
        </div>

        {/* Control bar */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Moderator multi-select */}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="gap-2">
                <Users className="h-4 w-4" />
                {selected.size === 0 ? 'كل المودريتور' : `${selected.size} مختار`}
                <ChevronDown className="h-3 w-3" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-64 p-2" align="start">
              <div className="flex items-center justify-between px-2 py-1.5 border-b mb-1">
                <span className="text-sm font-medium">المودريتور</span>
                {selected.size > 0 && (
                  <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => setSelected(new Set())}>الكل</Button>
                )}
              </div>
              <div className="max-h-64 overflow-y-auto space-y-0.5">
                {allMods.map(m => (
                  <label key={m.uid} className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted cursor-pointer">
                    <Checkbox checked={selected.has(m.uid)} onCheckedChange={() => toggleMod(m.uid)} />
                    <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: colorByUid[m.uid] }} />
                    <span className="text-sm truncate">{m.name}</span>
                  </label>
                ))}
                {allMods.length === 0 && <p className="text-xs text-muted-foreground px-2 py-2">لا يوجد مودريتور</p>}
              </div>
            </PopoverContent>
          </Popover>

          {/* Period */}
          <Tabs value={period} onValueChange={v => setPeriod(v as Period)}>
            <TabsList>
              <TabsTrigger value="today">يومي</TabsTrigger>
              <TabsTrigger value="this_week">أسبوعي</TabsTrigger>
              <TabsTrigger value="this_month">شهري</TabsTrigger>
              <TabsTrigger value="custom">مخصص</TabsTrigger>
            </TabsList>
          </Tabs>

          {period === 'custom' && (
            <div className="flex items-center gap-1">
              <input type="date" value={custom.from} onChange={e => setCustom(c => ({ ...c, from: e.target.value }))}
                className="h-9 rounded-md border bg-background px-2 text-sm" />
              <span className="text-muted-foreground text-xs">→</span>
              <input type="date" value={custom.to} onChange={e => setCustom(c => ({ ...c, to: e.target.value }))}
                className="h-9 rounded-md border bg-background px-2 text-sm" />
            </div>
          )}

          <label className="flex items-center gap-2 text-sm cursor-pointer select-none mr-auto">
            <Switch checked={compare} onCheckedChange={setCompare} />
            <span className="text-muted-foreground">مقارنة بالفترة السابقة</span>
          </label>
        </div>
      </div>

      {error && (
        <Card className="border-red-200 bg-red-50/60 dark:bg-red-950/20">
          <CardContent className="p-4 text-sm text-red-600 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" /> {error}
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[...Array(8)].map((_, i) => <Skeleton key={i} className="h-28" />)}
        </div>
      ) : data && (
        <>
          {/* KPI cards (team) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Kpi title="رسائل مردود عليها" icon={MessageSquare} value={fmtNum(team!.msgsReplied)}
              delta={prevData ? <Delta curr={team!.msgsReplied} prev={prevData.team.msgsReplied} /> : undefined}
              sub={`${team!.activeModerators} مودريتور نشط`} />
            <Kpi title="متوسط تكلفة الرسالة" icon={DollarSign} estimate tone="warn"
              value={blendedCostPerMsg != null ? `${blendedCostPerMsg.toFixed(2)} ج` : '—'}
              sub={adWithVat != null ? `إعلان ${fmtNum(adWithVat)} ج شامل الضريبة` : 'مصروف الإعلان غير متاح'} />
            <Kpi title="تكلفة العميل (CPA)" icon={ShoppingBag} estimate tone="warn"
              value={teamCPA != null ? `${fmtNum(teamCPA)} ج` : '—'}
              sub={`${team!.converted} عميل محوّل`} />
            <Kpi title="متوسط سرعة الرد" icon={Clock} tone={teamMedianResp > 1800 ? 'bad' : 'good'}
              value={fmtTime(teamMedianResp)} sub="الوسيط (median)" />
            <Kpi title="نسبة التحويل" icon={TrendingUp} tone={teamConvRate >= 15 ? 'good' : 'warn'}
              delta={prevData ? <Delta curr={team!.converted} prev={prevData.team.converted} /> : undefined}
              value={`${teamConvRate}%`} sub={`${team!.converted} من ${team!.pipeline}`} />
            <Kpi title="عملاء اشتروا" icon={ShoppingBag} tone="good"
              delta={prevData ? <Delta curr={team!.buyers} prev={prevData.team.buyers} /> : undefined}
              value={fmtNum(team!.buyers)} sub={`إيراد ${fmtNum(team!.revenue)} ج`} />
            <Kpi title="تقييمات ممتاز" icon={Star} tone="good"
              delta={prevData ? <Delta curr={team!.ratingExcellent} prev={prevData.team.ratingExcellent} /> : undefined}
              value={fmtNum(team!.ratingExcellent)} sub={`تغطية ${teamCoverage}% (${team!.ratingTotal} تقييم)`} />
            <Kpi title="بدون تقييم" icon={Star} tone="warn"
              value={fmtNum(Math.max(0, team!.conversations - team!.ratingTotal))}
              sub={`من ${team!.conversations} محادثة`} />
          </div>

          {/* Comparison table */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-lg">جدول المقارنة التفصيلي</CardTitle>
              <Badge variant="outline">{visibleMods.length} مودريتور</Badge>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <Table className="min-w-[900px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[150px]">المودريتور</TableHead>
                      <TableHead className="text-center">رسائل</TableHead>
                      <TableHead className="text-center">تكلفة/رسالة</TableHead>
                      <TableHead className="text-center">متوسط الرد</TableHead>
                      <TableHead className="text-center">متأخر %</TableHead>
                      <TableHead className="text-center">تحويل %</TableHead>
                      <TableHead className="text-center">اشتروا</TableHead>
                      <TableHead className="text-center">إيراد</TableHead>
                      <TableHead className="text-center">Upsell %</TableHead>
                      <TableHead className="text-center">ممتاز</TableHead>
                      <TableHead className="text-center">تغطية %</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleMods.map(m => (
                      <TableRow key={m.uid}>
                        <TableCell className="font-medium">
                          <span className="inline-flex items-center gap-2">
                            <span className="h-2.5 w-2.5 rounded-full" style={{ background: colorByUid[m.uid] }} />
                            {m.name}
                          </span>
                        </TableCell>
                        <TableCell className="text-center font-medium">{m.msgsReplied}</TableCell>
                        <TableCell className="text-center text-amber-600">
                          {blendedCostPerMsg != null ? `${(blendedCostPerMsg).toFixed(2)}` : '—'}
                        </TableCell>
                        <TableCell className="text-center">{fmtTime(m.medianResponseSec)}</TableCell>
                        <TableCell className="text-center">
                          <Badge variant="outline" className={cn('text-xs', m.lateRate > 30 ? 'text-red-600 border-red-400' : 'text-green-600 border-green-300')}>{m.lateRate}%</Badge>
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge variant="outline" className={cn('text-xs', m.conversionRate >= 15 ? 'text-green-600 border-green-300' : 'text-yellow-600 border-yellow-400')}>{m.conversionRate}%</Badge>
                        </TableCell>
                        <TableCell className="text-center font-medium text-green-600">{m.buyers}</TableCell>
                        <TableCell className="text-center">{fmtNum(m.revenue)}</TableCell>
                        <TableCell className="text-center">{m.upsellingRate}%</TableCell>
                        <TableCell className="text-center">{m.ratingExcellent}</TableCell>
                        <TableCell className="text-center">{m.ratingCoverage}%</TableCell>
                      </TableRow>
                    ))}
                    {visibleMods.length === 0 && (
                      <TableRow><TableCell colSpan={11} className="text-center py-8 text-muted-foreground">لا يوجد بيانات</TableCell></TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          {/* Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Ranking bar */}
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">ترتيب المودريتور</CardTitle>
                  <CardDescription>حسب المؤشر المختار</CardDescription>
                </div>
                <Select value={rankMetric} onValueChange={v => setRankMetric(v as RankMetric)}>
                  <SelectTrigger className="w-40 h-8 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(rankMetricLabel) as RankMetric[]).map(k => (
                      <SelectItem key={k} value={k}>{rankMetricLabel[k]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={Math.max(260, rankData.length * 38)}>
                  <BarChart data={rankData} layout="vertical" margin={{ left: 10, right: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis type="number" tick={{ fontSize: 12 }} allowDecimals={false} />
                    <YAxis dataKey="name" type="category" tick={{ fontSize: 12 }} width={90} />
                    <Tooltip />
                    <Bar dataKey="value" name={rankMetricLabel[rankMetric]} radius={[0, 4, 4, 0]}>
                      {rankData.map(d => <Cell key={d.uid} fill={colorByUid[d.uid]} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            {/* Trend line */}
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">الاتجاه عبر الوقت</CardTitle>
                  <CardDescription>كل مودريتور بلونه</CardDescription>
                </div>
                <Select value={trendMetric} onValueChange={v => setTrendMetric(v as TrendMetric)}>
                  <SelectTrigger className="w-32 h-8 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(trendMetricLabel) as TrendMetric[]).map(k => (
                      <SelectItem key={k} value={k}>{trendMetricLabel[k]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={300}>
                  <LineChart data={trendData} margin={{ left: 0, right: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                    <Tooltip />
                    {visibleMods.length <= 6 && <Legend />}
                    {visibleMods.map(m => (
                      <Line key={m.uid} type="monotone" dataKey={m.uid} name={m.name.split(' ')[0]}
                        stroke={colorByUid[m.uid]} dot={false} strokeWidth={2} />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </div>

          {/* Ratings distribution + Cost vs revenue */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">توزيع التقييمات لكل مودريتور</CardTitle>
                <CardDescription>ممتاز / جيد / ضعيف / بدون تقييم</CardDescription>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={Math.max(260, ratingsData.length * 38)}>
                  <BarChart data={ratingsData} layout="vertical" margin={{ left: 10, right: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis type="number" tick={{ fontSize: 12 }} allowDecimals={false} />
                    <YAxis dataKey="name" type="category" tick={{ fontSize: 12 }} width={90} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="ممتاز" stackId="r" fill="#10b981" />
                    <Bar dataKey="جيد" stackId="r" fill="#3b82f6" />
                    <Bar dataKey="ضعيف" stackId="r" fill="#ef4444" />
                    <Bar dataKey="بدون تقييم" stackId="r" fill="#9ca3af" />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">التكلفة مقابل الإيراد (يومي)</CardTitle>
                <CardDescription>الأعمدة = الإيراد · الخط = مصروف الإعلان شامل الضريبة</CardDescription>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={300}>
                  <ComposedChart data={costRevData} margin={{ left: 0, right: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis yAxisId="left" tick={{ fontSize: 11 }} />
                    <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend />
                    <Bar yAxisId="left" dataKey="revenue" name="الإيراد" fill="#10b981" radius={[4, 4, 0, 0]} />
                    <Line yAxisId="right" type="monotone" dataKey="spend" name="مصروف الإعلان" stroke="#ef4444" dot={false} strokeWidth={2} />
                  </ComposedChart>
                </ResponsiveContainer>
                {Object.keys(dailySpend).length === 0 && (
                  <p className="text-xs text-muted-foreground text-center mt-2">مصروف الإعلان اليومي غير متاح — الأعمدة تعرض الإيراد فقط</p>
                )}
              </CardContent>
            </Card>
          </div>

          <p className="text-xs text-muted-foreground text-center">
            التكلفة لكل مودريتور تقديرية (مصروف الإعلان على مستوى الحساب كله، موزّع حسب عدد الرسائل) — التكلفة على مستوى الفريق دقيقة. التقييم ممتاز = 5/'ممتاز'، والتأخير = رد بعد 30 دقيقة.
          </p>
        </>
      )}
    </div>
  );
}
