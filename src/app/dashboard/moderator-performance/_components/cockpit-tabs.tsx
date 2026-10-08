'use client';

/**
 * عناصر عرض لوحة المودريتورز — منفصلة عن الصفحة عشان تتعاين بداتا وهمية (تصميم) وتتعاد
 * في أي مكان تاني من غير ما تحتاج تسجيل دخول. الصفحة نفسها = هيكل + تحميل + تنقّل بين الشهور.
 */

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, Cell, ReferenceLine, LabelList,
} from 'recharts';
import {
  Settings2, TrendingUp, TrendingDown, MessageSquare,
  Wallet, Users, AlertTriangle, Clock, CalendarCheck, Briefcase, Loader2, Target, Trophy, Sparkles, ArrowUpRight, ArrowDownRight, Minus,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress } from '@/components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import type { CockpitResponse, ModeratorCockpitRow } from '@/lib/server/moderator-cockpit';
import { averageModeratorMedianMinutes, isMeasuredNumber, measuredPercent, percentLabel, responseLabel, responseMinutes } from '@/lib/moderator-metric-display';

export const VIEWER_ROLES = new Set(['admin', 'team_leader', 'moderator_manager']);
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
// ألوان الرسوم (hex لأن SVG ما بيقراش متغيرات CSS في الـ attributes): زمردي = مكسب، وردي = خسارة، سماوي = حجم/إيراد.
const C = { pos: '#10b981', neg: '#f43f5e', vol: '#0ea5e9', warn: '#f59e0b', muted: '#94a3b8', grid: 'rgba(148,163,184,0.25)' };

// \u200E حوالين الرقم عشان علامة السالب تفضل شماله (bidi جوّه نص عربي)، و\u00A0 عشان «ج» ما تنزلش سطر لوحدها في الرسوم
export const egp = (n: number) => (Number.isFinite(n) ? `\u200E${Math.round(n).toLocaleString('en-US')}\u200E\u00A0ج` : '—');
const num = (n: number) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—');
const CHANNEL_LABEL: Record<string, string> = { official: 'واتساب رسمي', gateway: 'البوابة', messenger: 'ماسنجر' };
// نفس حد الـ API (24 شهر لورا) — الزرار بيتقفل بدل ما يرجّع 400.
export const MAX_MONTHS_BACK = 24;
export const monthLabel = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${AR_MONTHS[m - 1]} ${y}`; };
export const shiftMonth = (ym: string, delta: number) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
export const cairoYm = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
export const monthsBack = (ym: string) => { const [y, m] = ym.split('-').map(Number); const [ny, nm] = cairoYm().split('-').map(Number); return (ny - y) * 12 + (nm - m); };
export const grossOf = (m: ModeratorCockpitRow) => m.tasks.revenue - m.economics.leadCost;

// ─── Small building blocks ──────────────────────────────────────────────────

type Tone = 'good' | 'bad' | 'neutral' | 'warn' | 'info';
const TONE = {
  good: { wrap: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400', text: 'text-emerald-700 dark:text-emerald-400' },
  bad: { wrap: 'bg-rose-500/10 text-rose-600 dark:text-rose-400', text: 'text-rose-700 dark:text-rose-400' },
  warn: { wrap: 'bg-amber-500/10 text-amber-600 dark:text-amber-400', text: 'text-foreground' },
  info: { wrap: 'bg-sky-500/10 text-sky-600 dark:text-sky-400', text: 'text-foreground' },
  neutral: { wrap: 'bg-muted text-muted-foreground', text: 'text-foreground' },
} as const;

function DeltaBadge({ now, prev, money, lowerIsBetter, compact }: { now: number; prev?: number | null; money?: boolean; lowerIsBetter?: boolean; compact?: boolean }) {
  if (prev == null) return null;
  const diff = now - prev;
  if (diff === 0) return <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground" title="زي الشهر اللي فات"><Minus className="h-3 w-3" />{compact ? '' : 'زي الشهر اللي فات'}</span>;
  const up = diff > 0;
  const good = lowerIsBetter ? !up : up;
  return (
    <span className={cn('inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums', good ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-700 dark:text-rose-400')} title="عن الشهر اللي فات">
      {up ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
      {up ? '+' : ''}{money ? egp(diff) : num(diff)}{compact ? '' : ' عن الشهر اللي فات'}
    </span>
  );
}

function Kpi({ label, value, sub, tone = 'neutral', icon: Icon, delta }: {
  label: string; value: string; sub?: string; tone?: Tone; icon: React.ComponentType<{ className?: string }>;
  delta?: { now: number; prev?: number | null; money?: boolean; lowerIsBetter?: boolean };
}) {
  return (
    <Card className="rounded-xl border-border/60">
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-start justify-between gap-2">
          <div className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-lg', TONE[tone].wrap)}><Icon className="h-5 w-5" /></div>
          {delta && <DeltaBadge {...delta} compact />}
        </div>
        <div className="mt-3 text-xs font-medium text-muted-foreground">{label}</div>
        <div className={cn('mt-0.5 text-2xl font-bold tabular-nums tracking-tight', TONE[tone].text)}>{value}</div>
        {sub && <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{sub}</div>}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: string; tone?: Tone }) {
  return (
    <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={cn('mt-0.5 text-lg font-semibold tabular-nums', tone && TONE[tone].text)}>{value}</div>
      {hint && <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** الخلاصة اللي المالك بيدوّر عليها: كسبان ولا خسران. */
export function Verdict({ amount, admin, size = 'md' }: { amount: number; admin: boolean; size?: 'sm' | 'md' }) {
  const good = amount >= 0;
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-semibold tabular-nums', size === 'md' ? 'px-3 py-1 text-sm' : 'px-2 py-0.5 text-xs',
      good ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-700 dark:text-rose-400')}>
      {good ? <TrendingUp className={size === 'md' ? 'h-4 w-4' : 'h-3 w-3'} /> : <TrendingDown className={size === 'md' ? 'h-4 w-4' : 'h-3 w-3'} />}
      {admin ? (good ? `كسبان ${egp(amount)}` : `خسران ${egp(-amount)}`) : (good ? `+${egp(amount)}` : `−${egp(-amount)}`)}
    </span>
  );
}

/** خلية رقم وراها شريط نسبي (الأكبر = أطول) — بيخلّي الجدول يتقري من غير ما تقارن أرقام. */
function BarCell({ value, max, color = 'bg-sky-500/15', children }: { value: number; max: number; color?: string; children: React.ReactNode }) {
  const w = max > 0 ? Math.max(2, Math.round((Math.max(0, value) / max) * 100)) : 0;
  return (
    <div className="relative min-w-[72px]">
      <div className={cn('absolute inset-y-0.5 right-0 rounded-sm', color)} style={{ width: `${w}%` }} />
      <span className="relative px-1.5 tabular-nums">{children}</span>
    </div>
  );
}

const RANK_STYLE = [
  'bg-amber-100 text-amber-800 ring-1 ring-amber-300 dark:bg-amber-900/40 dark:text-amber-300 dark:ring-amber-700',
  'bg-slate-200 text-slate-700 ring-1 ring-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-600',
  'bg-orange-100 text-orange-800 ring-1 ring-orange-300 dark:bg-orange-900/40 dark:text-orange-300 dark:ring-orange-700',
];
function Rank({ i }: { i: number }) {
  return <span className={cn('inline-flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold tabular-nums', RANK_STYLE[i] ?? 'bg-muted text-muted-foreground')}>{i + 1}</span>;
}

function ChartTip({ active, payload, label, fmt }: { active?: boolean; payload?: Array<{ name: string; value: number | null; color?: string }>; label?: string; fmt: (v: number, name: string) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border/60 bg-popover px-3 py-2 text-xs shadow-md" dir="rtl">
      <div className="mb-1 font-semibold">{label}</div>
      {payload.flatMap((p) => isMeasuredNumber(p.value) ? [<div key={p.name} className="flex items-center gap-2 tabular-nums"><span className="h-2 w-2 rounded-full" style={{ background: p.color }} />{p.name}: {fmt(p.value, p.name)}</div>] : [])}
    </div>
  );
}

const axisTick = { fontSize: 11, fill: C.muted };
// أسماء المودريتورز على المحور: لون النص الأساسي (مش الرمادي الباهت) + قصّ الطويل
const nameTick = { fontSize: 12, fill: 'currentColor' };
const shortName = (v: unknown) => { const t = String(v ?? ''); return t.length > 16 ? `${t.slice(0, 15)}…` : t; };
type ChartClick = { activePayload?: Array<{ payload: { uid?: string } }> } | null | undefined;
const pickFromChart = (s: unknown, onPick: (uid: string) => void) => { const uid = (s as ChartClick)?.activePayload?.[0]?.payload?.uid; if (uid) onPick(uid); };

// ─── Company tab ────────────────────────────────────────────────────────────

export function CompanyTab({ data, prev, onPick }: { data: CockpitResponse; prev: CockpitResponse | null; onPick: (uid: string) => void }) {
  const c = data.company;
  const admin = data.payVisible && c.net != null;
  const sumOf = (r: CockpitResponse | null, f: (m: ModeratorCockpitRow) => number) => (r ? r.moderators.reduce((s, m) => s + f(m), 0) : null);
  const lostAll = (sumOf(data, (m) => m.leads.lost) ?? 0) + data.unattributed.lost;
  const convAll = (sumOf(data, (m) => m.leads.converted) ?? 0) + data.unattributed.converted;
  const pendingAll = Math.max(0, c.leads - convAll - lostAll);
  const prevLost = prev ? (sumOf(prev, (m) => m.leads.lost) ?? 0) + prev.unattributed.lost : null;
  const prevConv = prev ? (sumOf(prev, (m) => m.leads.converted) ?? 0) + prev.unattributed.converted : null;
  const grossAfterLeads = c.revenue - c.leadCost;
  const lc = data.settings.leadCostEgp;
  const seg = (n: number) => (c.leads > 0 ? `${(n / c.leads) * 100}%` : '0%');
  const netKey = admin ? 'الصافي' : 'بعد الرسايل';
  const chartRows = data.moderators.map((m) => ({ uid: m.uid, name: m.name, revenue: m.tasks.revenue, net: admin ? (m.economics.net ?? 0) : grossOf(m) }));

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="الإيراد المحصّل" value={egp(c.revenue)} icon={Wallet} tone="info" delta={{ now: c.revenue, prev: prev?.company.revenue, money: true }} sub={`من ${num(c.leads)} رسالة جديدة`} />
        <Kpi label="تكلفة الرسايل" value={egp(c.leadCost)} icon={MessageSquare} tone="warn" sub={`${num(c.leads)} × ${lc} ج — منها ضايعة ${egp(lostAll * lc)}`} delta={{ now: c.leadCost, prev: prev?.company.leadCost, money: true, lowerIsBetter: true }} />
        {admin ? (
          <>
            <Kpi label="مرتبات المودريتورز + المصممين" value={egp((c.moderatorPay ?? 0) + (c.designerPay ?? 0))} icon={Users} sub={`مودريتورز ${egp(c.moderatorPay ?? 0)} · مصممين ${egp(c.designerPay ?? 0)}`} />
            <Kpi label="الصافي" value={egp(c.net!)} tone={c.net! >= 0 ? 'good' : 'bad'} icon={c.net! >= 0 ? TrendingUp : TrendingDown} delta={{ now: c.net!, prev: prev?.company.net, money: true }}
              sub={c.miscExpenses > 0 ? `بعد مصاريف نثرية ${egp(c.miscExpenses)}` : 'مفيش مصاريف نثرية مسجّلة للشهر (المحاسبة → المصاريف الإضافية)'} />
          </>
        ) : (
          <Kpi label="الإيراد بعد تكلفة الرسايل" value={egp(grossAfterLeads)} tone={grossAfterLeads >= 0 ? 'good' : 'bad'} icon={grossAfterLeads >= 0 ? TrendingUp : TrendingDown} sub="المرتبات والصافي للأدمن فقط" delta={{ now: grossAfterLeads, prev: prev ? prev.company.revenue - prev.company.leadCost : null, money: true }} />
        )}
      </div>

      {/* قمع الرسايل */}
      <Card className="rounded-xl border-border/60">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base"><Target className="h-4 w-4 text-primary" /> مسار الرسايل</CardTitle>
              <CardDescription>{num(c.leads)} عميل جديد الشهر ده — كل واحد بتكلفة تقديرية {lc} ج · اتحوّل للشراء {percentLabel(convAll, c.leads)}</CardDescription>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <DeltaBadge now={c.leads} prev={prev?.company.leads} />
              <DeltaBadge now={convAll} prev={prevConv} />
              <DeltaBadge now={lostAll} prev={prevLost} lowerIsBetter />
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
            <div className="bg-emerald-500 transition-all duration-500" style={{ width: seg(convAll) }} title={`باعت ${convAll}`} />
            <div className="bg-amber-400 transition-all duration-500" style={{ width: seg(pendingAll) }} title={`معلّقة ${pendingAll}`} />
            <div className="bg-rose-500 transition-all duration-500" style={{ width: seg(lostAll) }} title={`ضاعت ${lostAll}`} />
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="flex items-center gap-2 rounded-lg border border-border/60 p-2.5 text-sm"><span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-500" /><span className="text-muted-foreground">اشترت</span><b className="tabular-nums">{num(convAll)}</b><span className="text-xs text-muted-foreground">({percentLabel(convAll, c.leads)})</span></div>
            <div className="flex items-center gap-2 rounded-lg border border-border/60 p-2.5 text-sm"><span className="h-2.5 w-2.5 shrink-0 rounded-full bg-amber-400" /><span className="text-muted-foreground">لسه معلّقة</span><b className="tabular-nums">{num(pendingAll)}</b><span className="text-xs text-muted-foreground">أقل من {data.settings.lostAfterDays} أيام</span></div>
            <div className="flex items-center gap-2 rounded-lg border border-border/60 p-2.5 text-sm"><span className="h-2.5 w-2.5 shrink-0 rounded-full bg-rose-500" /><span className="text-muted-foreground">ضاعت</span><b className="tabular-nums">{num(lostAll)}</b><span className="text-xs text-rose-600 dark:text-rose-400">= {egp(lostAll * lc)} راحت</span></div>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-muted-foreground">
            <span>غير منسوبة لمودريتور: <b className="tabular-nums text-foreground">{num(data.unattributed.leads)}</b> (تكلفتها {egp(data.unattributed.leadCost)} — محدش استلمها)</span>
            <span>صادر بلا رد (حملات/متابعة): <b className="tabular-nums text-foreground">{num(data.campaignBlasts)}</b> — مش رسايل</span>
            <span>نفس العميل أكتر من مرة: <b className="tabular-nums text-foreground">{num(data.duplicateConversations)}</b> — اتحسبت رسالة واحدة</span>
          </div>
        </CardContent>
      </Card>

      {admin && c.adSpendSaved != null && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-xl border border-border/60 bg-muted/20 px-4 py-3 text-sm">
          <span>الإعلان الفعلي المحفوظ في المحاسبة (شامل الضريبة): <b className="tabular-nums">{egp(c.adSpendSaved)}</b></span>
          <span>مقابل تقدير الرسايل: <b className="tabular-nums">{egp(c.leadCost)}</b></span>
          {c.netUsingActualAds != null && <span>الصافي بالإعلان الفعلي: <b className={cn('tabular-nums', c.netUsingActualAds >= 0 ? 'text-emerald-600' : 'text-rose-600')}>{egp(c.netUsingActualAds)}</b></span>}
          {c.salariesFinalized && <Badge variant="outline">مرتبات الشهر معتمدة</Badge>}
        </div>
      )}

      <Card className="rounded-xl border-border/60">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{admin ? 'الصافي التجاري المنسوب لكل مودريتور' : 'الإيراد بعد تكلفة العملاء الجدد — لكل مودريتور'}</CardTitle>
          <CardDescription>{admin ? `صافي كل مودريتور = إيراده − مرتبه − رسايله × ${lc} ج − نصيبه من المصاريف · اضغط على الاسم لتفاصيله` : `إيراده − رسايله × ${lc} ج · اضغط على الاسم لتفاصيله`}</CardDescription>
        </CardHeader>
        <CardContent>
          {/* dir=ltr: SVG text-anchor بيتعكس جوّه RTL فالأسماء كانت بتدخل تحت الأعمدة. المحور معكوس + الأسماء يمين = قراءة عربي */}
          {chartRows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">مفيش مودريتور عنده نشاط في الشهر ده.</p> : (
            <div dir="ltr"><ResponsiveContainer width="100%" height={Math.max(220, chartRows.length * 44)}>
              <BarChart data={chartRows} layout="vertical" margin={{ left: 24, right: 8, top: 4, bottom: 4 }} barGap={2} barCategoryGap="28%" onClick={(s) => pickFromChart(s, onPick)}>
                <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke={C.grid} />
                <XAxis type="number" reversed domain={[(min: number) => Math.min(0, min), (max: number) => Math.max(0, max)]} tick={axisTick} tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`} axisLine={false} tickLine={false} />
                <YAxis dataKey="name" type="category" orientation="right" tick={nameTick} tickFormatter={shortName} width={140} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: 'rgba(148,163,184,0.08)' }} content={<ChartTip fmt={(v) => egp(v)} />} />
                <ReferenceLine x={0} stroke={C.muted} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="revenue" name="الإيراد" fill={C.vol} radius={[4, 0, 0, 4]} className="cursor-pointer" />
                <Bar dataKey="net" name={netKey} fill={C.pos} radius={[4, 0, 0, 4]} className="cursor-pointer">
                  {chartRows.map((r) => <Cell key={r.uid} fill={r.net >= 0 ? C.pos : C.neg} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer></div>
          )}
        </CardContent>
      </Card>
    </>
  );
}

// ─── Compare tab ────────────────────────────────────────────────────────────

type Metric = { key: string; label: string; desc: string; get: (m: ModeratorCockpitRow) => number | null; fmt: (v: number) => string; lowerIsBetter?: boolean };

export function CompareTab({ data, onPick }: { data: CockpitResponse; onPick: (uid: string) => void }) {
  const rows = data.moderators;
  const admin = data.payVisible;
  const lc = data.settings.leadCostEgp;
  const lostDays = data.settings.lostAfterDays;
  const METRICS: Metric[] = useMemo(() => [
    { key: 'revenue', label: 'الإيراد', desc: 'فلوس دخلت من مهامه في الشهر', get: (m) => m.tasks.revenue, fmt: egp },
    ...(admin ? [{ key: 'net', label: 'الصافي', desc: 'إيراده − مرتبه − رسايله − نصيبه من المصاريف', get: (m: ModeratorCockpitRow) => m.economics.net ?? 0, fmt: egp } as Metric] : []),
    { key: 'conv', label: 'التحويل %', desc: 'شراء من العملاء الجدد المنسوبين له ÷ عددهم، وليس مقياسًا لكل المحادثات التي عمل عليها', get: (m) => measuredPercent(m.leads.converted, m.leads.total), fmt: (v) => `${v}%` },
    { key: 'lost', label: 'الرسايل الضايعة', desc: `بعد ${lostDays} أيام من غير بيع — التكلفة = العدد × ${lc} ج`, get: (m) => m.leads.lost, fmt: (v) => `${v} رسالة = ${egp(v * lc)}`, lowerIsBetter: true },
    { key: 'resp', label: 'زمن الرد', desc: 'وسيط الردود ذات الزمن المسجل فقط، ولا تُحوّل الردود غير المقاسة إلى صفر', get: (m) => responseMinutes(m.messages.medianResponseSec, m.messages.responseSamples), fmt: (v) => responseLabel(v * 60, 1), lowerIsBetter: true },
    { key: 'replies', label: 'الردود البشرية', desc: 'رسائل بشرية منسوبة للمرسل في الرسمي والمبيعات والبوابة وماسنجر', get: (m) => m.messages.replied, fmt: (v) => `${num(v)} رد` },
    { key: 'worked', label: 'محادثات عمل عليها', desc: 'محادثات فريدة ردّ فيها بنفسه في الفترة، حتى لو لم يشتر العميل', get: (m) => m.messages.conversationsWorked, fmt: (v) => `${num(v)} محادثة` },
    { key: 'screen', label: 'ساعات الشاشة', desc: 'إجمالي الأون سكرين في الشهر', get: (m) => Math.round(m.attendance.onScreenHours), fmt: (v) => `${v} س` },
    { key: 'absent', label: 'الغياب', desc: 'أيام كان متوقّع يحضر ومحضرش', get: (m) => m.attendance.absentDays, fmt: (v) => `${v} يوم`, lowerIsBetter: true },
    { key: 'rpl', label: 'الإيراد لكل عميل جديد', desc: `إيراده ÷ العملاء الجدد المنسوبين له — تكلفة تقديرية ${lc} ج`, get: (m) => m.leads.total > 0 ? m.economics.revenuePerLead : null, fmt: egp },
  ], [admin, lostDays, lc]);
  const [metricKey, setMetricKey] = useState('revenue');
  const metric = METRICS.find((m) => m.key === metricKey) ?? METRICS[0];
  const dataset = rows.flatMap((m) => { const v = metric.get(m); return v !== null && Number.isFinite(v) ? [{ uid: m.uid, name: m.name, v }] : []; }).sort((a, b) => (metric.lowerIsBetter ? a.v - b.v : b.v - a.v));
  const maxRev = Math.max(0, ...rows.map((m) => m.tasks.revenue));
  const maxLeads = Math.max(0, ...rows.map((m) => m.leads.total));
  const barFill = (v: number, i: number) => {
    if (metric.key === 'net') return v >= 0 ? C.pos : C.neg;
    if (metric.lowerIsBetter) return i === 0 ? C.pos : C.warn;
    return i === 0 ? C.pos : C.vol;
  };

  return (
    <>
      <Card className="rounded-xl border-border/60">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base"><Trophy className="h-4 w-4 text-amber-500" /> جدول الصدارة</CardTitle>
          <CardDescription>{admin ? 'مرتّب بالصافي' : 'مرتّب بالإيراد بعد الرسايل'} · اضغط على أي صف لتفاصيل المودريتور</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto p-0">
          <Table className="min-w-[820px]">
            <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur">
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-10">#</TableHead>
                <TableHead>المودريتور</TableHead>
                <TableHead>عملاء جدد</TableHead>
                <TableHead>باعت</TableHead>
                <TableHead>ضاعت</TableHead>
                <TableHead>ردود</TableHead>
                <TableHead>عمل عليها</TableHead>
                <TableHead>زمن الرد</TableHead>
                <TableHead>مهام</TableHead>
                <TableHead>حضور</TableHead>
                <TableHead>الإيراد</TableHead>
                {admin && <TableHead>المرتب</TableHead>}
                <TableHead className="bg-emerald-500/5">{admin ? 'الصافي' : 'بعد الرسايل'}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && <TableRow><TableCell colSpan={admin ? 14 : 13} className="py-10 text-center text-muted-foreground">مفيش مودريتور عنده نشاط في الشهر ده.</TableCell></TableRow>}
              {rows.map((m, i) => {
                return (
                  <TableRow key={m.uid} className="cursor-pointer transition-colors duration-200 even:bg-muted/30 hover:bg-muted/50" onClick={() => onPick(m.uid)}>
                    <TableCell><Rank i={i} /></TableCell>
                    <TableCell className="whitespace-nowrap font-medium">{m.name}{!m.isActive && <Badge variant="outline" className="mr-2 text-[10px] text-muted-foreground">متعطّل</Badge>}</TableCell>
                    <TableCell><BarCell value={m.leads.total} max={maxLeads} color="bg-amber-500/15">{num(m.leads.total)}</BarCell></TableCell>
                    <TableCell className="tabular-nums"><span className="text-emerald-600 dark:text-emerald-400">{m.leads.converted}</span> <span className="text-xs text-muted-foreground">({percentLabel(m.leads.converted, m.leads.total)})</span></TableCell>
                    <TableCell className="tabular-nums text-rose-600 dark:text-rose-400">{m.leads.lost}</TableCell>
                    <TableCell className="tabular-nums">{num(m.messages.replied)}</TableCell>
                    <TableCell className="tabular-nums">{num(m.messages.conversationsWorked)}</TableCell>
                    <TableCell className="tabular-nums" title={`${m.messages.responseSamples} عينة · ${m.messages.responseUnmeasured} رد بلا زمن`}>{responseLabel(m.messages.medianResponseSec, m.messages.responseSamples)}</TableCell>
                    <TableCell className="tabular-nums">{m.tasks.count}</TableCell>
                    <TableCell className="tabular-nums">{m.attendance.presentDays}/{m.attendance.expectedDays}{m.attendance.absentDays > 0 && <span className="text-xs text-rose-600 dark:text-rose-400"> (غ {m.attendance.absentDays})</span>}</TableCell>
                    <TableCell className="whitespace-nowrap"><BarCell value={m.tasks.revenue} max={maxRev}><span className="font-medium">{egp(m.tasks.revenue)}</span></BarCell></TableCell>
                    {admin && <TableCell className="whitespace-nowrap tabular-nums">{egp(m.pay?.final ?? 0)}{m.paidWhileInactive && <span title="متعطّل ولسه مرتب في ملفه"> ⚠️</span>}</TableCell>}
                    <TableCell className="bg-emerald-500/5"><Verdict amount={admin ? (m.economics.net ?? 0) : grossOf(m)} admin={admin} size="sm" /></TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="rounded-xl border-border/60">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="text-base">{metric.label}</CardTitle>
              <CardDescription>{metric.desc}</CardDescription>
            </div>
            <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
              {METRICS.map((mt) => (
                <button key={mt.key} type="button" onClick={() => setMetricKey(mt.key)}
                  className={cn('rounded-md px-2.5 py-1 text-xs font-medium transition-colors', metric.key === mt.key ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                  {mt.label}
                </button>
              ))}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {dataset.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">مفيش بيانات للمقياس ده.</p> : (
            <div dir="ltr"><ResponsiveContainer width="100%" height={Math.max(200, dataset.length * 36)}>
              <BarChart data={dataset} layout="vertical" margin={{ left: 88, right: 8, top: 4, bottom: 4 }} barCategoryGap="30%" onClick={(s) => pickFromChart(s, onPick)}>
                <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke={C.grid} />
                <XAxis type="number" reversed tick={axisTick} axisLine={false} tickLine={false} />
                <YAxis dataKey="name" type="category" orientation="right" tick={nameTick} tickFormatter={shortName} width={140} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: 'rgba(148,163,184,0.08)' }} content={<ChartTip fmt={(v) => metric.fmt(v)} />} />
                {metric.key === 'net' && <ReferenceLine x={0} stroke={C.muted} />}
                <Bar dataKey="v" name={metric.label} radius={[4, 0, 0, 4]} className="cursor-pointer">
                  {dataset.map((d, i) => <Cell key={d.uid} fill={barFill(d.v, i)} />)}
                  <LabelList dataKey="v" position="right" formatter={(v: number) => (v ? metric.fmt(v) : '')} style={{ fontSize: 11, fill: 'currentColor' }} />
                </Bar>
              </BarChart>
            </ResponsiveContainer></div>
          )}
        </CardContent>
      </Card>
    </>
  );
}

// ─── One moderator tab ──────────────────────────────────────────────────────

function SectionCard({ title, icon: Icon, children, aside }: { title: string; icon: React.ComponentType<{ className?: string }>; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <Card className="rounded-xl border-border/60">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm"><span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary"><Icon className="h-4 w-4" /></span>{title}</CardTitle>
          {aside}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">{children}</CardContent>
    </Card>
  );
}

export function OneTab({ row: m, prevRow, data }: { row: ModeratorCockpitRow; prevRow?: ModeratorCockpitRow; data: CockpitResponse }) {
  const team = data.moderators;
  const admin = data.payVisible && m.pay != null;
  const avg = (f: (r: ModeratorCockpitRow) => number) => (team.length ? team.reduce((s, r) => s + f(r), 0) / team.length : 0);
  const teamConv = measuredPercent(team.reduce((s, r) => s + r.leads.converted, 0), team.reduce((s, r) => s + r.leads.total, 0));
  const teamRespMin = averageModeratorMedianMinutes(team.map((r) => r.messages));
  const lc = data.settings.leadCostEgp;
  const gross = grossOf(m);
  const conv = measuredPercent(m.leads.converted, m.leads.total);
  const attPct = measuredPercent(m.attendance.presentDays, m.attendance.expectedDays);
  const convGood = conv !== null && teamConv !== null && conv >= teamConv;
  const ownResponseMinutes = responseMinutes(m.messages.medianResponseSec, m.messages.responseSamples);
  const leadWins = m.economics.revenuePerLead >= lc;

  return (
    <div className="space-y-4">
      {m.paidWhileInactive && admin && (
        <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400"><AlertTriangle className="h-3.5 w-3.5" /> متعطّل ولسه في ملفه مرتب ثابت — المحاسبة بتحسبه {egp(m.pay?.final ?? 0)} للشهر ده.</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="دخّل فلوس" value={egp(m.tasks.revenue)} icon={Wallet} tone={m.tasks.revenue > 0 ? 'info' : 'neutral'} delta={{ now: m.tasks.revenue, prev: prevRow?.tasks.revenue, money: true }} sub={`${m.tasks.count} مهمة · ${m.tasks.services} خدمة`} />
        <Kpi label="رسايله كلّفت" value={egp(m.economics.leadCost)} icon={MessageSquare} tone="warn" sub={`${m.leads.total} × ${lc} ج — منها ضايعة ${m.leads.lost} = ${egp(m.economics.lostLeadCost)}`} delta={{ now: m.leads.lost, prev: prevRow?.leads.lost, lowerIsBetter: true }} />
        {admin ? (
          <>
            <Kpi label="اتصرف له" value={egp(m.pay!.final)} icon={Users} sub={`ثابت ${egp(m.pay!.fixed)} · عمولة ${egp(m.pay!.commission)}${m.pay!.adjustments ? ` · تعديلات ${egp(m.pay!.adjustments)}` : ''}`} />
            <Kpi label="الصافي للشركة" value={egp(m.economics.net ?? 0)} tone={(m.economics.net ?? 0) >= 0 ? 'good' : 'bad'} icon={(m.economics.net ?? 0) >= 0 ? TrendingUp : TrendingDown} delta={{ now: m.economics.net ?? 0, prev: prevRow?.economics.net, money: true }}
              sub={m.economics.miscShare ? `بعد نصيبه من المصاريف ${egp(m.economics.miscShare)}` : undefined} />
          </>
        ) : (
          <Kpi label="الإيراد بعد الرسايل" value={egp(gross)} tone={gross >= 0 ? 'good' : 'bad'} icon={gross >= 0 ? TrendingUp : TrendingDown} sub="المرتب والصافي للأدمن فقط" delta={{ now: gross, prev: prevRow ? grossOf(prevRow) : null, money: true }} />
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <SectionCard title="العملاء الجدد والشراء" icon={MessageSquare} aside={<DeltaBadge now={m.leads.converted} prev={prevRow?.leads.converted} compact />}>
          <p className="text-[11px] text-muted-foreground">هذه نتيجة العملاء الجدد المنسوبين له في الشهر. المحادثات التي عمل عليها وردوده تشمل أيضًا محادثات بدأت قبل الشهر ومشاركة أكثر من مودريتور.</p>
          <div>
            <div className="mb-1 flex items-center justify-between text-xs"><span className="text-muted-foreground">معدل التحويل</span><span className="tabular-nums"><b className={conv === null || teamConv === null ? '' : convGood ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>{conv === null ? 'غير متاح' : `${conv}%`}</b> <span className="text-muted-foreground">· الفريق {teamConv === null ? 'غير متاح' : `${teamConv}%`}</span></span></div>
            {conv !== null && <Progress value={conv} className={cn('h-2', convGood ? '[&>div]:bg-emerald-500' : '[&>div]:bg-rose-500')} />}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Stat label="وصلته" value={m.leads.total} hint={`رسمي ${m.leads.official} · بوابة ${m.leads.gateway}${m.leads.messenger ? ` · ماسنجر ${m.leads.messenger}` : ''}`} />
            <Stat label="باع منها" value={m.leads.converted} tone="good" />
            <Stat label="بلا شراء بعد المهلة" value={m.leads.lost} hint={`تكلفتها التقديرية ${egp(m.economics.lostLeadCost)} — لا تثبت التقصير وحدها`} />
            <Stat label="لسه معلّقة" value={m.leads.pending} hint={`أقل من ${data.settings.lostAfterDays} أيام`} />
            <Stat label="رسائل بشرية أرسلها" value={num(m.messages.replied)} hint={`CVeeez ${num(m.messages.repliedOfficial)} · المبيعات ${num(m.messages.repliedSales)} · البوابة ${m.messages.repliedGateway === null ? 'غير متاح' : num(m.messages.repliedGateway)} · ماسنجر ${num(m.messages.repliedMessenger)}`} />
            <Stat label="محادثات عمل عليها" value={num(m.messages.conversationsWorked)} hint="محادثات فريدة ردّ فيها بنفسه، سواء اشترى العميل أو لم يشترِ" />
            <Stat label="مسندة في الفترة" value={num(m.messages.assignedConversations)} hint={`منها ${num(m.messages.unansweredConversations)} بلا رد مودريتور مسجل في الشهر`} />
            <Stat label="وسيط زمن الرد" value={responseLabel(m.messages.medianResponseSec, m.messages.responseSamples)} hint={`من ${num(m.messages.responseSamples)} عينة · p90 ${responseLabel(m.messages.p90ResponseSec, m.messages.responseSamples)} · نسبة التأخر ${m.messages.responseSamples > 0 ? `${m.messages.lateRate}%` : 'غير متاحة'}`} />
            <Stat label="ردود بلا زمن مقاس" value={num(m.messages.responseUnmeasured)} hint="تُحتسب في النشاط، وتُستبعد من حساب الزمن" />
          </div>
        </SectionCard>

        <SectionCard title="الإنتاجية والتقييمات المسجلة" icon={Briefcase}>
          <div className="grid grid-cols-2 gap-2">
            <Stat label="مهام الشهر" value={m.tasks.count} hint={`مكتملة ${m.tasks.done} · متوسط الفريق ${Math.round(avg((r) => r.tasks.count))}`} />
            <Stat label="خدمات اتعملت" value={m.tasks.services} />
            <Stat label="نفّذها بنفسه" value={m.tasks.selfExecuted} hint="مصمم = المودريتور" />
            <Stat label="الإيراد لكل عميل جديد" value={m.leads.total ? egp(m.economics.revenuePerLead) : 'غير متاح'} tone={m.leads.total ? (leadWins ? 'good' : 'bad') : undefined} hint={m.leads.total ? `تكلفة تقديرية ${lc} ج` : 'لا يوجد عملاء جدد منسوبون له'} />
            <Stat label="تقييمات العملاء المسجلة" value={m.messages.ratingTotal > 0 ? `${m.messages.ratingExcellent} ⭐ / ${m.messages.ratingPoor} ✗` : 'لا توجد تقييمات'} hint={`من ${m.messages.ratingTotal} تقييم عميل، وليست تقييم جودة كل المحادثات`} />
          </div>
          <Link href={`/dashboard/quality?moderator=${encodeURIComponent(m.uid)}`} className="inline-block text-xs text-primary hover:underline">مراجعة جودة محادثاته وأدلة التقييم</Link>
        </SectionCard>

        <SectionCard title={admin ? 'الالتزام والمرتب' : 'الالتزام'} icon={CalendarCheck}>
          <div>
            <div className="mb-1 flex items-center justify-between text-xs"><span className="text-muted-foreground">الحضور</span><span className="tabular-nums"><b>{m.attendance.presentDays}</b> / {m.attendance.expectedDays} يوم</span></div>
            {attPct !== null && <Progress value={attPct} className={cn('h-2', attPct >= 90 ? '[&>div]:bg-emerald-500' : attPct >= 70 ? '[&>div]:bg-amber-400' : '[&>div]:bg-rose-500')} />}
            <div className="mt-1 text-[11px] text-muted-foreground">{m.attendance.unmarkedDays > 0 ? `${m.attendance.unmarkedDays} يوم من غير تسجيل حضور ولا غياب` : 'المتوقّع حسب جدول الشيفت'}</div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Stat label="غاب" value={m.attendance.absentDays} tone={m.attendance.absentDays ? 'bad' : undefined} hint="يوم" />
            <Stat label="أون سكرين" value={`${num(m.attendance.onScreenHours)} س`} hint={`متوسط الفريق ${Math.round(avg((r) => r.attendance.onScreenHours))} س`} />
            {admin && (
              <>
                <Stat label="نوع المرتب" value={m.salaryType === 'fixed_plus_commission' ? 'ثابت + عمولة' : m.salaryType === 'fixed' ? 'ثابت' : 'نسبة'} />
                <Stat label="ثابت / عمولة" value={`${egp(m.pay!.fixed)} / ${egp(m.pay!.commission)}`} hint={m.pay!.adjustments ? `تعديلات/خصومات ${egp(m.pay!.adjustments)}` : 'مفيش تعديلات'} />
              </>
            )}
          </div>
        </SectionCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="rounded-xl border-border/60 lg:col-span-3">
          <CardHeader className="pb-2"><CardTitle className="text-sm">الرسايل جاية منين</CardTitle><CardDescription className="text-xs">الحملة الإعلانية أو رقم البوابة — وكام منها اتباع</CardDescription></CardHeader>
          <CardContent className="overflow-x-auto p-0">
            {m.leads.sources.length === 0 ? <p className="p-4 text-sm text-muted-foreground">مفيش رسايل في الشهر ده.</p> : (
              <Table>
                <TableHeader><TableRow className="hover:bg-transparent"><TableHead>المصدر</TableHead><TableHead>القناة</TableHead><TableHead>رسايل</TableHead><TableHead>باعت</TableHead><TableHead>ضاعت</TableHead><TableHead>التكلفة</TableHead></TableRow></TableHeader>
                <TableBody>
                  {m.leads.sources.map((s) => (
                    <TableRow key={`${s.channel}|${s.name}`} className="even:bg-muted/30">
                      <TableCell className="font-medium">{s.name}</TableCell>
                      <TableCell><Badge variant="outline" className="font-normal">{CHANNEL_LABEL[s.channel] ?? s.channel}</Badge></TableCell>
                      <TableCell><BarCell value={s.leads} max={m.leads.sources[0]?.leads ?? 0} color="bg-amber-500/15">{s.leads}</BarCell></TableCell>
                      <TableCell className="tabular-nums text-emerald-600 dark:text-emerald-400">{s.converted} <span className="text-xs text-muted-foreground">({percentLabel(s.converted, s.leads)})</span></TableCell>
                      <TableCell className="tabular-nums text-rose-600 dark:text-rose-400">{s.lost}</TableCell>
                      <TableCell className="tabular-nums">{egp(s.leads * lc)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card className="rounded-xl border-border/60 lg:col-span-2">
          <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><Sparkles className="h-4 w-4 text-primary" /> هو فين من الفريق</CardTitle><CardDescription className="text-xs">كل عمود بوحدته المكتوبة. مقارنة زمن الرد بمتوسط وسيط المودريتورز أصحاب العينات، وليس وسيط كل ردود الفريق.</CardDescription></CardHeader>
          <CardContent>
            <div dir="ltr"><ResponsiveContainer width="100%" height={240}>
              <BarChart data={[
                { k: 'التحويل %', هو: conv, الفريق: teamConv },
                { k: 'الرد (د)', هو: ownResponseMinutes, الفريق: teamRespMin },
                { k: 'مهام', هو: m.tasks.count, الفريق: Math.round(avg((r) => r.tasks.count)) },
                { k: 'ساعات شاشة', هو: Math.round(m.attendance.onScreenHours), الفريق: Math.round(avg((r) => r.attendance.onScreenHours)) },
                { k: 'الإيراد (÷100)', هو: Math.round(m.tasks.revenue / 100), الفريق: Math.round(avg((r) => r.tasks.revenue) / 100) },
              ]} margin={{ left: 0, right: 8, top: 8 }} barCategoryGap="25%">
                <CartesianGrid vertical={false} strokeDasharray="3 3" stroke={C.grid} />
                <XAxis dataKey="k" tick={{ fontSize: 11, fill: 'currentColor' }} axisLine={false} tickLine={false} />
                <YAxis tick={axisTick} axisLine={false} tickLine={false} width={32} />
                <Tooltip cursor={{ fill: 'rgba(148,163,184,0.08)' }} content={<ChartTip fmt={(v) => v > 0 && v < 1 ? v.toFixed(2) : num(v)} />} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="هو" fill={C.vol} radius={[4, 4, 0, 0]} />
                <Bar dataKey="الفريق" fill={C.muted} fillOpacity={0.5} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer></div>
          </CardContent>
        </Card>
      </div>
      <p className="flex items-center gap-1 text-[11px] text-muted-foreground"><Clock className="h-3 w-3" /> الردود وزمن الرد: {data.statsSource === 'rollup' ? 'التجميع الليلي + اليوم الحالي مباشر (الزمن تقريبي بالسلال)' : 'حساب مباشر'}{admin ? ' · المرتب بنفس معادلة صفحة المحاسبة' : ''}.</p>
    </div>
  );
}

// ─── Settings (admin) ───────────────────────────────────────────────────────

export function SettingsPopover({ settings, onSaved }: { settings: CockpitResponse['settings']; onSaved: () => void }) {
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
