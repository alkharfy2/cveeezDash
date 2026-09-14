'use client';

/**
 * لوحة المودريتورز — صفحة واحدة بدل ست صفحات تقارير (أداء المودريتورز، المشرف،
 * تحليلات واتساب، أداء الـAI، التقارير التلقائية، سجل النشاط — سبتمبر 2026).
 *
 * كل الأرقام من /api/moderators/cockpit (شهر واحد، حدود القاهرة) — نفس المصادر
 * اللي المحاسبة والحضور بيصرفوا منها. الصفحة ما بتلمسش Firestore مباشرة.
 *
 * المرتبات والصافي بيوصلوا للأدمن بس (السيرفر بيشيلهم لغيره — نفس صلاحيات صفحة
 * المحاسبة). المدراء بيشوفوا الرسايل والردود والمهام والإيراد والحضور.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, Cell, ReferenceLine,
} from 'recharts';
import {
  ChevronRight, ChevronLeft, RefreshCw, Settings2, TrendingUp, TrendingDown, MessageSquare,
  Wallet, Users, AlertTriangle, Clock, CalendarCheck, Briefcase, Loader2,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import type { CockpitResponse, ModeratorCockpitRow } from '@/lib/server/moderator-cockpit';

const VIEWER_ROLES = new Set(['admin', 'team_leader', 'moderator_manager']);
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const PALETTE = ['#2563eb', '#16a34a', '#f59e0b', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5'];

const egp = (n: number) => (Number.isFinite(n) ? `${Math.round(n).toLocaleString('en-US')} ج` : '—');
const CHANNEL_LABEL: Record<string, string> = { official: 'واتساب رسمي', gateway: 'البوابة', messenger: 'ماسنجر' };
// نفس حد الـ API (24 شهر لورا) — الزرار بيتقفل بدل ما يرجّع 400.
const MAX_MONTHS_BACK = 24;
const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 100) : 0);
// زمن الرد جاي من التجميع الليلي كسلال (≈ منتصف السلة) — مش رقم دقيق للثانية.
const mins = (sec: number) => (sec <= 0 ? '—' : sec < 60 ? `≈${sec} ث` : `≈${Math.round(sec / 60)} د`);
const monthLabel = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${AR_MONTHS[m - 1]} ${y}`; };
const shiftMonth = (ym: string, delta: number) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const cairoYm = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
const monthsBack = (ym: string) => { const [y, m] = ym.split('-').map(Number); const [ny, nm] = cairoYm().split('-').map(Number); return (ny - y) * 12 + (nm - m); };

// ─── Small building blocks ──────────────────────────────────────────────────

function Kpi({ label, value, sub, tone, icon: Icon }: {
  label: string; value: string; sub?: string; tone?: 'good' | 'bad' | 'neutral'; icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <Card className={cn('border-r-4', tone === 'good' && 'border-r-emerald-500', tone === 'bad' && 'border-r-red-500', (!tone || tone === 'neutral') && 'border-r-slate-300 dark:border-r-slate-700')}>
      <CardContent className="p-4">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{label}</span>
          {Icon && <Icon className="h-4 w-4 opacity-60" />}
        </div>
        <div className={cn('mt-1 text-2xl font-bold tabular-nums', tone === 'good' && 'text-emerald-600', tone === 'bad' && 'text-red-600')}>{value}</div>
        {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
      </CardContent>
    </Card>
  );
}

function Delta({ now, prev, money, lowerIsBetter }: { now: number; prev?: number | null; money?: boolean; lowerIsBetter?: boolean }) {
  if (prev == null) return null;
  const diff = now - prev;
  if (diff === 0) return <span className="text-xs text-muted-foreground">= الشهر اللي فات</span>;
  const up = diff > 0;
  const good = lowerIsBetter ? !up : up;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs', good ? 'text-emerald-600' : 'text-red-600')}>
      {up ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
      {up ? '+' : ''}{money ? egp(diff) : Math.round(diff).toLocaleString('en-US')} عن الشهر اللي فات
    </span>
  );
}

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────

export default function ModeratorsCockpitPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();

  const [month, setMonth] = useState<string>(() => cairoYm());
  const [data, setData] = useState<CockpitResponse | null>(null);
  const [prev, setPrev] = useState<CockpitResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>('');
  const [tab, setTab] = useState('company');
  // ضغطتين سريعتين على «الشهر اللي قبله» = طلبين متوازيين؛ لو الأقدم رجع آخر واحد كان
  // بيكتب فوق الأحدث والصفحة تعرض أرقام شهر تحت اسم شهر تاني.
  const reqSeq = useRef(0);

  const canView = !!user && VIEWER_ROLES.has(user.role ?? '');
  useEffect(() => {
    if (!userLoading && user && !canView) router.replace('/dashboard');
  }, [userLoading, user, canView, router]);

  const load = useCallback(async (ym: string, fresh = false) => {
    const seq = ++reqSeq.current;
    setLoading(true); setError(null);
    const q = fresh ? '&fresh=1' : '';
    try {
      const [cur, before] = await Promise.all([
        apiFetch(`/api/moderators/cockpit?month=${ym}${q}`).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j as CockpitResponse; }),
        apiFetch(`/api/moderators/cockpit?month=${shiftMonth(ym, -1)}${q}`).then(async (r) => (r.ok ? (await r.json()) as CockpitResponse : null)).catch(() => null),
      ]);
      if (seq !== reqSeq.current) return; // طلب أحدث سبقنا
      setData(cur); setPrev(before);
      setSelected((s) => (s && cur.moderators.some((m) => m.uid === s) ? s : (cur.moderators[0]?.uid ?? '')));
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setError(e instanceof Error ? e.message : 'تعذّر تحميل البيانات');
    } finally { if (seq === reqSeq.current) setLoading(false); }
  }, []);

  useEffect(() => { if (canView) void load(month); }, [canView, month, load]);

  const colorByUid = useMemo(() => Object.fromEntries((data?.moderators ?? []).map((m, i) => [m.uid, PALETTE[i % PALETTE.length]])), [data]);
  const prevByUid = useMemo(() => new Map((prev?.moderators ?? []).map((m) => [m.uid, m])), [prev]);
  const current = data?.moderators.find((m) => m.uid === selected) ?? null;
  const isCurrentMonth = month === cairoYm();
  // الاسم في الهيدر بيتغيّر فورًا، فالأرقام القديمة لازم تبان «قديمة» لحد ما الجديدة توصل.
  const stale = loading && !!data && data.monthKey !== month;

  if (userLoading || !user) return <div className="p-8"><Skeleton className="h-8 w-64" /></div>;
  if (!canView) return null;

  return (
    <div className="space-y-5" dir="rtl">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Users className="h-6 w-6 text-primary" /> لوحة المودريتورز</h1>
          <p className="text-sm text-muted-foreground">الرسايل والفلوس والحضور{data?.payVisible ? ' والمرتب' : ''} لكل مودريتور{data?.payVisible ? ' — وصافي الشركة' : ''} — في مكان واحد</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={() => setMonth((m) => shiftMonth(m, -1))} disabled={loading || monthsBack(month) >= MAX_MONTHS_BACK} title="الشهر اللي قبله"><ChevronRight className="h-4 w-4" /></Button>
          <div className="min-w-[130px] text-center font-semibold">{monthLabel(month)}{loading && <Loader2 className="inline h-3.5 w-3.5 mr-2 animate-spin text-muted-foreground" />}</div>
          <Button variant="outline" size="icon" disabled={isCurrentMonth || loading} onClick={() => setMonth((m) => shiftMonth(m, 1))} title="الشهر اللي بعده"><ChevronLeft className="h-4 w-4" /></Button>
          <Button variant="ghost" size="icon" onClick={() => load(month, true)} disabled={loading} title="تحديث (تجاهل الكاش)"><RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} /></Button>
          {user.role === 'admin' && data && <SettingsPopover settings={data.settings} onSaved={() => load(month, true)} />}
        </div>
      </div>

      {error && (
        <Card className="border-red-300"><CardContent className="p-4 text-sm text-red-700 flex items-center gap-2"><AlertTriangle className="h-4 w-4" /> {error}</CardContent></Card>
      )}

      {loading && !data ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> بنجمّع الشهر من المهام والمحادثات والحضور والمرتبات — ثواني…</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div>
        </div>
      ) : data && (
        <div className={cn(stale && 'opacity-40 pointer-events-none transition-opacity')}>
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="grid w-full grid-cols-3 sm:w-auto sm:inline-grid">
              <TabsTrigger value="company">الشركة</TabsTrigger>
              <TabsTrigger value="compare">المقارنة</TabsTrigger>
              <TabsTrigger value="one">مودريتور</TabsTrigger>
            </TabsList>

            <TabsContent value="company" className="space-y-4 mt-4">
              <CompanyTab data={data} prev={prev} />
            </TabsContent>

            <TabsContent value="compare" className="space-y-4 mt-4">
              <CompareTab data={data} colorByUid={colorByUid} onPick={(uid) => { setSelected(uid); setTab('one'); }} />
            </TabsContent>

            <TabsContent value="one" className="space-y-4 mt-4">
              <div className="flex items-center gap-3">
                <Label className="text-sm">المودريتور</Label>
                <Select value={selected} onValueChange={setSelected}>
                  <SelectTrigger className="w-64"><SelectValue placeholder="اختر مودريتور" /></SelectTrigger>
                  <SelectContent>
                    {data.moderators.map((m) => (
                      <SelectItem key={m.uid} value={m.uid}>{m.name}{!m.isActive && ' (متعطّل)'}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {current ? <OneTab row={current} prevRow={prevByUid.get(current.uid)} data={data} /> : <p className="text-sm text-muted-foreground">مفيش مودريتور عنده نشاط في الشهر ده.</p>}
            </TabsContent>
          </Tabs>
        </div>
      )}
    </div>
  );
}

// ─── Company tab ────────────────────────────────────────────────────────────

function CompanyTab({ data, prev }: { data: CockpitResponse; prev: CockpitResponse | null }) {
  const c = data.company;
  const admin = data.payVisible && c.net != null;
  const sumOf = (r: CockpitResponse | null, f: (m: ModeratorCockpitRow) => number) => (r ? r.moderators.reduce((s, m) => s + f(m), 0) : null);
  const lostAll = (sumOf(data, (m) => m.leads.lost) ?? 0) + data.unattributed.lost;
  const convAll = (sumOf(data, (m) => m.leads.converted) ?? 0) + data.unattributed.converted;
  const prevLost = prev ? (sumOf(prev, (m) => m.leads.lost) ?? 0) + prev.unattributed.lost : null;
  const prevConv = prev ? (sumOf(prev, (m) => m.leads.converted) ?? 0) + prev.unattributed.converted : null;
  const grossAfterLeads = c.revenue - c.leadCost;
  const inactivePaid = data.moderators.filter((m) => m.paidWhileInactive);

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="الإيراد المحصّل" value={egp(c.revenue)} icon={Wallet} tone="neutral" />
        <Kpi label={`تكلفة الرسايل (${c.leads} × ${data.settings.leadCostEgp} ج)`} value={egp(c.leadCost)} icon={MessageSquare} />
        {admin ? (
          <>
            <Kpi label="مرتبات المودريتورز + المصممين" value={egp((c.moderatorPay ?? 0) + (c.designerPay ?? 0))} icon={Users} sub={`مودريتورز ${egp(c.moderatorPay ?? 0)} · مصممين ${egp(c.designerPay ?? 0)}`} />
            <Kpi label="الصافي" value={egp(c.net!)} tone={c.net! >= 0 ? 'good' : 'bad'} icon={c.net! >= 0 ? TrendingUp : TrendingDown}
              sub={c.miscExpenses > 0 ? `بعد مصاريف نثرية ${egp(c.miscExpenses)}` : 'مفيش مصاريف نثرية مسجّلة للشهر (المحاسبة → المصاريف الإضافية)'} />
          </>
        ) : (
          <Kpi label="الإيراد بعد تكلفة الرسايل" value={egp(grossAfterLeads)} tone={grossAfterLeads >= 0 ? 'good' : 'bad'} icon={grossAfterLeads >= 0 ? TrendingUp : TrendingDown} sub="المرتبات والصافي للأدمن فقط" />
        )}
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
        <Delta now={c.revenue} prev={prev?.company.revenue} money />
        {admin && <Delta now={c.net!} prev={prev?.company.net} money />}
      </div>

      {admin && inactivePaid.length > 0 && (
        <Card className="border-amber-300 bg-amber-50/40 dark:bg-amber-950/20">
          <CardContent className="p-3 text-sm flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 text-amber-600 shrink-0" />
            <span>
              المرتبات بتشمل موظفين متعطّلين لسه في ملفهم مرتب ثابت (نفس ما المحاسبة بتحسبه):{' '}
              {inactivePaid.map((m) => `${m.name} (${egp(m.pay?.final ?? 0)})`).join('، ')}.
              لو ده مش مقصود، صفّر «المرتب الثابت» في ملف الموظف أو اعتمد الشهر بعد التعديل.
            </span>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <Stat label="رسايل جديدة" value={c.leads} hint={prev ? `الشهر اللي فات ${prev.company.leads}` : undefined} />
        <Stat label="اتحوّلت لبيع" value={<span className="text-emerald-600">{convAll} <span className="text-sm font-normal">({pct(convAll, c.leads)}%)</span></span>} hint={prevConv != null ? `الشهر اللي فات ${prevConv}` : undefined} />
        <Stat label={`ضاعت (بعد ${data.settings.lostAfterDays} أيام)`} value={<span className="text-red-600">{lostAll} <span className="text-sm font-normal">= {egp(lostAll * data.settings.leadCostEgp)}</span></span>} hint={prevLost != null ? `الشهر اللي فات ${prevLost}` : undefined} />
        <Stat label="غير منسوبة لمودريتور" value={data.unattributed.leads} hint={`تكلفتها ${egp(data.unattributed.leadCost)} — محدش استلمها`} />
        <Stat label="صادر بلا رد (حملات/متابعة)" value={data.campaignBlasts} hint="إحنا اللي بعتنا والعميل ما كتبش — مش رسالة" />
        <Stat label="نفس العميل أكتر من مرة" value={data.duplicateConversations} hint="رقم واحد فتح محادثتين — اتحسبت رسالة واحدة" />
      </div>

      {admin && c.adSpendSaved != null && (
        <Card>
          <CardContent className="p-4 text-sm flex flex-wrap items-center gap-x-6 gap-y-2">
            <span>الإعلان الفعلي المحفوظ في المحاسبة (شامل الضريبة): <b>{egp(c.adSpendSaved)}</b></span>
            <span>مقابل تقدير الرسايل: <b>{egp(c.leadCost)}</b></span>
            {c.netUsingActualAds != null && <span>الصافي بالإعلان الفعلي: <b className={c.netUsingActualAds >= 0 ? 'text-emerald-600' : 'text-red-600'}>{egp(c.netUsingActualAds)}</b></span>}
            {c.salariesFinalized && <Badge variant="outline">مرتبات الشهر معتمدة</Badge>}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{admin ? 'مين كسّب ومين خسّر' : 'الإيراد بعد تكلفة الرسايل — لكل مودريتور'}</CardTitle>
          <CardDescription>{admin ? `صافي كل مودريتور = إيراده − مرتبه − رسايله × ${data.settings.leadCostEgp} ج − نصيبه من المصاريف` : `إيراده − رسايله × ${data.settings.leadCostEgp} ج`}</CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={Math.max(200, data.moderators.length * 40)}>
            <BarChart data={data.moderators.map((m) => ({ name: m.name, v: admin ? (m.economics.net ?? 0) : m.tasks.revenue - m.economics.leadCost }))} layout="vertical" margin={{ left: 10, right: 30 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis type="number" tick={{ fontSize: 11 }} tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`} />
              <YAxis dataKey="name" type="category" tick={{ fontSize: 12 }} width={120} />
              <Tooltip formatter={(v) => egp(Number(v))} />
              <ReferenceLine x={0} stroke="#94a3b8" />
              <Bar dataKey="v" name={admin ? 'الصافي' : 'بعد الرسايل'} radius={[0, 4, 4, 0]}>
                {data.moderators.map((m) => { const v = admin ? (m.economics.net ?? 0) : m.tasks.revenue - m.economics.leadCost; return <Cell key={m.uid} fill={v >= 0 ? '#16a34a' : '#dc2626'} />; })}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </>
  );
}

// ─── Compare tab ────────────────────────────────────────────────────────────

function CompareTab({ data, colorByUid, onPick }: { data: CockpitResponse; colorByUid: Record<string, string>; onPick: (uid: string) => void }) {
  const rows = data.moderators;
  const admin = data.payVisible;
  const chart = (title: string, desc: string, key: string, fmt: (v: number) => string, dataset: Array<{ uid: string; name: string; v: number }>, good: 'high' | 'low' = 'high') => (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-sm">{title}</CardTitle><CardDescription className="text-xs">{desc}</CardDescription></CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={Math.max(160, dataset.length * 34)}>
          <BarChart data={[...dataset].sort((a, b) => (good === 'high' ? b.v - a.v : a.v - b.v))} layout="vertical" margin={{ left: 10, right: 30 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis type="number" tick={{ fontSize: 11 }} />
            <YAxis dataKey="name" type="category" tick={{ fontSize: 12 }} width={120} />
            <Tooltip formatter={(v) => fmt(Number(v))} />
            <Bar dataKey="v" name={key} radius={[0, 4, 4, 0]}>
              {dataset.map((d) => <Cell key={d.uid} fill={colorByUid[d.uid]} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
  const ds = (f: (m: ModeratorCockpitRow) => number) => rows.map((m) => ({ uid: m.uid, name: m.name, v: f(m) }));

  return (
    <>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">الترتيب</CardTitle><CardDescription>اضغط على الاسم لتفاصيل المودريتور{admin ? ' — مرتّب بالصافي' : ' — مرتّب بالإيراد بعد الرسايل'}</CardDescription></CardHeader>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>المودريتور</TableHead>
                <TableHead>رسايل</TableHead>
                <TableHead>باعت</TableHead>
                <TableHead>ضاعت</TableHead>
                <TableHead>ردود</TableHead>
                <TableHead>زمن الرد</TableHead>
                <TableHead>مهام</TableHead>
                <TableHead>حضور</TableHead>
                <TableHead>الإيراد</TableHead>
                {admin ? <><TableHead>المرتب</TableHead><TableHead>الصافي</TableHead></> : <TableHead>بعد الرسايل</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((m) => (
                <TableRow key={m.uid} className="cursor-pointer" onClick={() => onPick(m.uid)}>
                  <TableCell className="font-medium whitespace-nowrap"><span className="inline-block h-2.5 w-2.5 rounded-full ml-2" style={{ background: colorByUid[m.uid] }} />{m.name}{!m.isActive && <Badge variant="outline" className="mr-2 text-[10px]">متعطّل</Badge>}</TableCell>
                  <TableCell className="tabular-nums">{m.leads.total}</TableCell>
                  <TableCell className="tabular-nums text-emerald-600">{m.leads.converted} <span className="text-xs text-muted-foreground">({pct(m.leads.converted, m.leads.total)}%)</span></TableCell>
                  <TableCell className="tabular-nums text-red-600">{m.leads.lost}</TableCell>
                  <TableCell className="tabular-nums">{m.messages.replied}</TableCell>
                  <TableCell className="tabular-nums">{mins(m.messages.medianResponseSec)}</TableCell>
                  <TableCell className="tabular-nums">{m.tasks.count}</TableCell>
                  <TableCell className="tabular-nums">{m.attendance.presentDays}/{m.attendance.expectedDays}{m.attendance.absentDays > 0 && <span className="text-red-600 text-xs"> (غ {m.attendance.absentDays})</span>}</TableCell>
                  <TableCell className="tabular-nums">{egp(m.tasks.revenue)}</TableCell>
                  {admin ? (
                    <>
                      <TableCell className="tabular-nums">{egp(m.pay?.final ?? 0)}{m.paidWhileInactive && <span title="متعطّل ولسه مرتب في ملفه"> ⚠️</span>}</TableCell>
                      <TableCell className={cn('tabular-nums font-semibold', (m.economics.net ?? 0) >= 0 ? 'text-emerald-600' : 'text-red-600')}>{egp(m.economics.net ?? 0)}</TableCell>
                    </>
                  ) : (
                    <TableCell className={cn('tabular-nums font-semibold', m.tasks.revenue - m.economics.leadCost >= 0 ? 'text-emerald-600' : 'text-red-600')}>{egp(m.tasks.revenue - m.economics.leadCost)}</TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {chart('الإيراد المحصّل', 'فلوس دخلت من مهامه في الشهر', 'الإيراد', egp, ds((m) => m.tasks.revenue))}
        {chart('معدل التحويل %', 'رسايل اتحوّلت لبيع ÷ كل رسايله', 'التحويل', (v) => `${v}%`, ds((m) => pct(m.leads.converted, m.leads.total)))}
        {chart('الرسايل الضايعة', `بعد ${data.settings.lostAfterDays} أيام من غير بيع — التكلفة = العدد × ${data.settings.leadCostEgp} ج`, 'ضايعة', (v) => `${v} رسالة = ${egp(v * data.settings.leadCostEgp)}`, ds((m) => m.leads.lost), 'low')}
        {chart('زمن الرد (دقايق)', 'الوسيط التقريبي — الأقل أحسن (اللي مردّش مش ظاهر)', 'دقايق', (v) => `≈${v} د`, ds((m) => Math.round(m.messages.medianResponseSec / 60)).filter((d) => d.v > 0), 'low')}
        {chart('عدد الردود', 'رسايل بعتها للعملاء (رسمي + بوابة)', 'ردود', (v) => `${v}`, ds((m) => m.messages.replied))}
        {chart('ساعات الشاشة', 'إجمالي الأون سكرين في الشهر', 'ساعات', (v) => `${v} س`, ds((m) => Math.round(m.attendance.onScreenHours)))}
        {chart('أيام الغياب', 'أيام كان متوقّع يحضر ومحضرش', 'غياب', (v) => `${v} يوم`, ds((m) => m.attendance.absentDays), 'low')}
        {chart('الإيراد لكل رسالة', 'إيراده ÷ عدد رسايله — هل الرسالة بتجيب أكتر من تكلفتها؟', 'ج/رسالة', egp, ds((m) => m.economics.revenuePerLead))}
      </div>
    </>
  );
}

// ─── One moderator tab ──────────────────────────────────────────────────────

function OneTab({ row: m, prevRow, data }: { row: ModeratorCockpitRow; prevRow?: ModeratorCockpitRow; data: CockpitResponse }) {
  const team = data.moderators;
  const admin = data.payVisible && m.pay != null;
  const avg = (f: (r: ModeratorCockpitRow) => number) => (team.length ? team.reduce((s, r) => s + f(r), 0) / team.length : 0);
  // متوسط التحويل مرجّح (كل بيعات الفريق ÷ كل رسايله) — متوسط النسب البسيط كان بيتسحب لتحت
  // بالمودريتورز اللي ما وصلهمش رسايل أصلًا (0%). وزمن الرد بيستبعد اللي ما ردّش (صفر = مفيش بيانات).
  const teamConv = pct(team.reduce((s, r) => s + r.leads.converted, 0), team.reduce((s, r) => s + r.leads.total, 0));
  const replied = team.filter((r) => r.messages.medianResponseSec > 0);
  const teamRespMin = replied.length ? Math.round(replied.reduce((s, r) => s + r.messages.medianResponseSec, 0) / replied.length / 60) : 0;
  const lc = data.settings.leadCostEgp;
  const gross = m.tasks.revenue - m.economics.leadCost;
  return (
    <div className="space-y-4">
      {m.paidWhileInactive && admin && (
        <p className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> متعطّل ولسه في ملفه مرتب ثابت — المحاسبة بتحسبه {egp(m.pay?.final ?? 0)} للشهر ده.</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="دخّل فلوس" value={egp(m.tasks.revenue)} icon={Wallet} tone={m.tasks.revenue > 0 ? 'good' : 'neutral'} sub={prevRow ? `الشهر اللي فات ${egp(prevRow.tasks.revenue)}` : undefined} />
        <Kpi label={`رسايله كلّفت (${m.leads.total} × ${lc})`} value={egp(m.economics.leadCost)} icon={MessageSquare} sub={`منها ضايعة ${m.leads.lost} = ${egp(m.economics.lostLeadCost)}`} />
        {admin ? (
          <>
            <Kpi label="اتصرف له" value={egp(m.pay!.final)} icon={Users} sub={`ثابت ${egp(m.pay!.fixed)} · عمولة ${egp(m.pay!.commission)}${m.pay!.adjustments ? ` · تعديلات ${egp(m.pay!.adjustments)}` : ''}`} />
            <Kpi label="الصافي" value={egp(m.economics.net ?? 0)} tone={(m.economics.net ?? 0) >= 0 ? 'good' : 'bad'} icon={(m.economics.net ?? 0) >= 0 ? TrendingUp : TrendingDown}
              sub={m.economics.miscShare ? `بعد نصيبه من المصاريف ${egp(m.economics.miscShare)}` : undefined} />
          </>
        ) : (
          <Kpi label="الإيراد بعد الرسايل" value={egp(gross)} tone={gross >= 0 ? 'good' : 'bad'} icon={gross >= 0 ? TrendingUp : TrendingDown} sub="المرتب والصافي للأدمن فقط" />
        )}
      </div>
      <div className="flex flex-wrap gap-x-6">
        <Delta now={m.tasks.revenue} prev={prevRow?.tasks.revenue} money />
        <Delta now={m.leads.converted} prev={prevRow?.leads.converted} />
        <Delta now={m.leads.lost} prev={prevRow?.leads.lost} lowerIsBetter />
        {admin && <Delta now={m.economics.net ?? 0} prev={prevRow?.economics.net} money />}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><MessageSquare className="h-4 w-4" /> الرسايل</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-2 gap-2">
            <Stat label="وصلته" value={m.leads.total} hint={`رسمي ${m.leads.official} · بوابة ${m.leads.gateway}${m.leads.messenger ? ` · ماسنجر ${m.leads.messenger}` : ''}`} />
            <Stat label="باع منها" value={<span className="text-emerald-600">{m.leads.converted}</span>} hint={`${pct(m.leads.converted, m.leads.total)}% — متوسط الفريق ${teamConv}%`} />
            <Stat label="ضيّعها" value={<span className="text-red-600">{m.leads.lost}</span>} hint={`= ${egp(m.economics.lostLeadCost)} راحت`} />
            <Stat label="لسه معلّقة" value={m.leads.pending} hint={`أقل من ${data.settings.lostAfterDays} أيام`} />
            <Stat label="رد على" value={m.messages.replied} hint={m.messages.repliedGateway == null ? `رسمي ${m.messages.repliedOfficial} · البوابة محتاجة فهرس` : `رسمي ${m.messages.repliedOfficial} · بوابة ${m.messages.repliedGateway}`} />
            <Stat label="زمن الرد" value={mins(m.messages.medianResponseSec)} hint={`p90 ${mins(m.messages.p90ResponseSec)} · متأخر ${m.messages.lateRate}%`} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Briefcase className="h-4 w-4" /> المهام والخدمات</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-2 gap-2">
            <Stat label="مهام الشهر" value={m.tasks.count} hint={`مكتملة ${m.tasks.done}`} />
            <Stat label="خدمات اتعملت" value={m.tasks.services} />
            <Stat label="نفّذها بنفسه" value={m.tasks.selfExecuted} hint="مصمم = المودريتور" />
            <Stat label="الإيراد لكل رسالة" value={egp(m.economics.revenuePerLead)} hint={`التكلفة ${lc} ج — ${m.economics.revenuePerLead >= lc ? 'الرسالة بتكسب' : 'الرسالة بتخسر'}`} />
            {m.messages.ratingTotal > 0 && <Stat label="تقييمات العملاء" value={`${m.messages.ratingExcellent} ⭐ / ${m.messages.ratingPoor} ✗`} hint={`من ${m.messages.ratingTotal}`} />}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><CalendarCheck className="h-4 w-4" /> الحضور{admin ? ' والمرتب' : ''}</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-2 gap-2">
            <Stat label="حضر" value={`${m.attendance.presentDays} / ${m.attendance.expectedDays}`} hint={m.attendance.unmarkedDays > 0 ? `يوم من المتوقّع — ${m.attendance.unmarkedDays} يوم من غير تسجيل حضور ولا غياب` : "يوم من المتوقّع (حسب جدول الشيفت)"} />
            <Stat label="غاب" value={<span className={m.attendance.absentDays ? 'text-red-600' : ''}>{m.attendance.absentDays}</span>} hint="يوم" />
            <Stat label="أون سكرين" value={`${m.attendance.onScreenHours} س`} hint={`متوسط الفريق ${Math.round(avg((r) => r.attendance.onScreenHours))} س`} />
            {admin && (
              <>
                <Stat label="نوع المرتب" value={m.salaryType === 'fixed_plus_commission' ? 'ثابت + عمولة' : m.salaryType === 'fixed' ? 'ثابت' : 'نسبة'} />
                <Stat label="ثابت" value={egp(m.pay!.fixed)} />
                <Stat label="عمولة" value={egp(m.pay!.commission)} />
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">الرسايل جاية منين</CardTitle><CardDescription className="text-xs">الحملة الإعلانية أو رقم البوابة — وكام منها اتباع</CardDescription></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          {m.leads.sources.length === 0 ? <p className="p-4 text-sm text-muted-foreground">مفيش رسايل في الشهر ده.</p> : (
            <Table>
              <TableHeader><TableRow><TableHead>المصدر</TableHead><TableHead>القناة</TableHead><TableHead>رسايل</TableHead><TableHead>باعت</TableHead><TableHead>ضاعت</TableHead><TableHead>التكلفة</TableHead></TableRow></TableHeader>
              <TableBody>
                {m.leads.sources.map((s) => (
                  <TableRow key={`${s.channel}|${s.name}`}>
                    <TableCell className="font-medium">{s.name}</TableCell>
                    <TableCell><Badge variant="outline">{CHANNEL_LABEL[s.channel] ?? s.channel}</Badge></TableCell>
                    <TableCell className="tabular-nums">{s.leads}</TableCell>
                    <TableCell className="tabular-nums text-emerald-600">{s.converted} <span className="text-xs text-muted-foreground">({pct(s.converted, s.leads)}%)</span></TableCell>
                    <TableCell className="tabular-nums text-red-600">{s.lost}</TableCell>
                    <TableCell className="tabular-nums">{egp(s.leads * lc)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">هو فين من الفريق</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={[
              { k: 'التحويل %', هو: pct(m.leads.converted, m.leads.total), الفريق: teamConv },
              { k: 'الرد (د)', هو: Math.round(m.messages.medianResponseSec / 60), الفريق: teamRespMin },
              { k: 'مهام', هو: m.tasks.count, الفريق: Math.round(avg((r) => r.tasks.count)) },
              { k: 'ساعات شاشة', هو: Math.round(m.attendance.onScreenHours), الفريق: Math.round(avg((r) => r.attendance.onScreenHours)) },
              { k: 'الإيراد (÷100)', هو: Math.round(m.tasks.revenue / 100), الفريق: Math.round(avg((r) => r.tasks.revenue) / 100) },
            ]} margin={{ left: 0, right: 10 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="k" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} />
              <Tooltip />
              <Legend />
              <Bar dataKey="هو" fill="#2563eb" radius={[4, 4, 0, 0]} />
              <Bar dataKey="الفريق" fill="#cbd5e1" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
      <p className="text-[11px] text-muted-foreground flex items-center gap-1"><Clock className="h-3 w-3" /> الردود وزمن الرد: {data.statsSource === 'rollup' ? 'التجميع الليلي + اليوم الحالي مباشر (الزمن تقريبي بالسلال)' : 'حساب مباشر'}{admin ? ' · المرتب بنفس معادلة صفحة المحاسبة' : ''}.</p>
    </div>
  );
}

// ─── Settings (admin) ───────────────────────────────────────────────────────

function SettingsPopover({ settings, onSaved }: { settings: CockpitResponse['settings']; onSaved: () => void }) {
  const { toast } = useToast();
  const [leadCost, setLeadCost] = useState(String(settings.leadCostEgp));
  const [lostDays, setLostDays] = useState(String(settings.lostAfterDays));
  const [saving, setSaving] = useState(false);
  useEffect(() => { setLeadCost(String(settings.leadCostEgp)); setLostDays(String(settings.lostAfterDays)); }, [settings]);
  const save = async () => {
    setSaving(true);
    try {
      const r = await apiFetch('/api/moderators/cockpit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ leadCostEgp: Number(leadCost), lostAfterDays: Number(lostDays) }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
      toast({ title: 'اتحفظ ✅' }); onSaved();
    } catch (e) { toast({ variant: 'destructive', title: 'تعذّر الحفظ', description: e instanceof Error ? e.message : '' }); }
    finally { setSaving(false); }
  };
  return (
    <Popover>
      <PopoverTrigger asChild><Button variant="outline" size="icon" title="إعدادات الحساب"><Settings2 className="h-4 w-4" /></Button></PopoverTrigger>
      <PopoverContent className="w-72 space-y-3" dir="rtl">
        <div className="space-y-1"><Label>تكلفة الرسالة (جنيه)</Label><Input type="number" min={0} value={leadCost} onChange={(e) => setLeadCost(e.target.value)} /></div>
        <div className="space-y-1"><Label>تعتبر ضايعة بعد (أيام)</Label><Input type="number" min={1} max={90} value={lostDays} onChange={(e) => setLostDays(e.target.value)} /></div>
        <Button onClick={save} disabled={saving} className="w-full">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'حفظ'}</Button>
      </PopoverContent>
    </Popover>
  );
}
