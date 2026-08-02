'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import {
  Wallet, TrendingUp, TrendingDown, Megaphone, PiggyBank, Percent, Star,
  CalendarDays, FileDown, HandCoins, AlertCircle, Lock, Banknote,
} from 'lucide-react';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Cell, LabelList,
} from 'recharts';

interface Current {
  totalRevenue: number; advertisingCost: number; netProfit: number; percentage: number;
  baseSalary: number; ratingBonus: number; ratingExcellent: number; ratingNegative: number;
  adjustmentAmount: number; adjustmentMode: string | null; adjustmentValue: number | null;
  entriesNet: number; finalSalary: number; servicesCount: number; tasksCount: number;
}
interface EarningsResponse {
  eligible: boolean;
  role?: 'designer' | 'moderator';
  name?: string;
  monthLabel?: string;
  isFixedSalary?: boolean;
  hasSnapshot?: boolean;
  finalized?: boolean;
  adSource?: 'saved' | 'facebook' | 'none';
  isLoss?: boolean;
  unrecovered?: number;
  current?: Current;
  entries?: Array<{ type: 'advance' | 'penalty' | 'bonus'; amount: number; reason: string }>;
  today?: { revenue: number; estimatedShare: number | null; isFixed: boolean };
  attendance?: {
    policy: 'office_only' | 'hybrid';
    monthDays: number; fridays: number; leaveDays: number; absentDays: number; workingDays: number;
    officeDays: number; homeDays: number; quota: number; overQuota: number; penalty: number; officeOverQuota: number;
  };
  previous?: { monthKey: string; monthLabel: string; salary: number } | null;
  momDeltaPct?: number | null;
  trend?: Array<{ monthKey: string; label: string; salary: number | null }>;
  perTask?: Array<{ taskId: string; clientName: string; services: string[]; paid: number }>;
}

const egp = (v: number) => `${Math.round(v).toLocaleString()} ج`;

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-40 w-full" />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28" />)}
      </div>
      <Skeleton className="h-72 w-full" />
    </div>
  );
}

export default function MyEarningsPage() {
  const { user, loading: userLoading } = useUser();
  const { toast } = useToast();
  const [data, setData] = useState<EarningsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (userLoading || !user) return;
    let alive = true;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiFetch('/api/my-earnings');
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error || 'failed');
        if (alive) setData(json as EarningsResponse);
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [user, userLoading]);

  const roleLabel = data?.role === 'designer' ? 'مصمم' : 'مودريتور';
  const isFixed = !!data?.isFixedSalary;

  const statusBadge = useMemo(() => {
    if (!data) return null;
    if (data.finalized) return { text: '✓ معتمد من الإدارة', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' };
    if (data.hasSnapshot) return { text: 'محفوظ — غير معتمد بعد', cls: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' };
    return { text: '⏳ تقديري — يتحدّث عند اعتماد المحاسبة', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' };
  }, [data]);

  const handleDownloadPdf = async () => {
    if (!data?.current) return;
    setDownloading(true);
    try {
      const { generateEarningsStatementHTML, downloadPDFFromHTML } = await import('@/lib/pdf-export-v2');
      const html = generateEarningsStatementHTML({
        userName: data.name || 'موظف',
        roleLabel,
        monthLabel: data.monthLabel || '',
        isFixedSalary: isFixed,
        isOfficial: !!(data.finalized || data.hasSnapshot),
        current: data.current,
        today: { revenue: data.today?.revenue || 0, estimatedShare: data.today?.estimatedShare ?? null },
        previous: data.previous ? { monthLabel: data.previous.monthLabel, salary: data.previous.salary } : null,
        momDeltaPct: data.momDeltaPct ?? null,
        entries: data.entries || [],
        perTask: data.perTask || [],
      });
      const safeName = (data.name || 'earnings').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
      await downloadPDFFromHTML(html, `نسبتك-${safeName}-${data.monthLabel || ''}`);
    } catch (e) {
      console.error(e);
      toast({ title: 'خطأ', description: 'تعذّر إنشاء ملف الـ PDF', variant: 'destructive' });
    } finally {
      setDownloading(false);
    }
  };

  if (userLoading || loading) return <PageSkeleton />;

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center gap-3">
        <AlertCircle className="h-10 w-10 text-red-500" />
        <p className="text-muted-foreground">تعذّر تحميل بياناتك. حاول تاني بعد شوية.</p>
        <Button variant="outline" onClick={() => location.reload()}>إعادة المحاولة</Button>
      </div>
    );
  }

  if (data && !data.eligible) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center gap-3">
        <Lock className="h-10 w-10 text-muted-foreground" />
        <p className="text-muted-foreground">هذه الصفحة مخصّصة للمصممين والمودريتورز فقط.</p>
      </div>
    );
  }

  const c = data?.current;
  if (!data || !c) return <PageSkeleton />;

  const momUp = (data.momDeltaPct ?? 0) >= 0;
  const trendData = (data.trend || []).map(t => ({ ...t, value: t.salary ?? 0, isCurrent: t.monthKey === (data.trend?.[data.trend.length - 1]?.monthKey) }));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold flex items-center gap-2">
            <Wallet className="h-7 w-7 text-emerald-600" />
            نسبتك الان
          </h1>
          <p className="text-muted-foreground">{data.name} · {roleLabel} · {data.monthLabel}</p>
        </div>
        <div className="flex items-center gap-2">
          {statusBadge && (
            <span className={`text-xs font-semibold px-3 py-1.5 rounded-full ${statusBadge.cls}`}>{statusBadge.text}</span>
          )}
          <Button variant="outline" onClick={handleDownloadPdf} disabled={downloading} className="gap-2 shrink-0">
            <FileDown className="h-4 w-4" />
            {downloading ? 'جارٍ...' : 'تحميل PDF'}
          </Button>
        </div>
      </div>

      {data.isLoss && !isFixed && (
        <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg text-sm text-red-700 dark:text-red-300">
          <TrendingDown className="h-5 w-5 shrink-0" />
          الشهر ده طلع خسارة (التكاليف أكبر من الإيراد) — راتب النسبة بيتصفّر في شهر الخسارة حسب النظام.
        </div>
      )}

      {/* باقي السلفة/الجزاء اللي الراتب مكفّاش لتغطيته. بيتعرض للموظف بقرار المالك عشان
          ميتفاجئش بخصم الشهر الجاي — والترحيل نفسه محتاج موافقة الإدارة. */}
      {(data.unrecovered ?? 0) > 0 && (
        <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg text-sm text-amber-800 dark:text-amber-300">
          <TrendingDown className="h-5 w-5 shrink-0 mt-0.5" />
          <span>
            متبقي عليك <span className="font-bold">{(data.unrecovered ?? 0).toLocaleString()} جنيه</span> من سلفة/جزاء الشهر ده — راتب الشهر مكفّاش لتغطيتها.
            المبلغ ده ممكن يتخصم من الشهر الجاي بعد موافقة الإدارة.
          </span>
        </div>
      )}

      {/* Hero — final salary + MoM */}
      <Card className="overflow-hidden">
        <div className="bg-gradient-to-l from-emerald-500 to-teal-600 text-white p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p className="text-sm opacity-90">{isFixed ? 'مرتبك الثابت لهذا الشهر' : 'صافي راتبك لهذا الشهر'}</p>
            <p className="text-4xl font-bold mt-1">{egp(c.finalSalary)}</p>
            {!isFixed && (
              <p className="text-xs opacity-90 mt-1">النسبة {c.percentage}% من صافي الربح</p>
            )}
          </div>
          <div className="text-left">
            {data.previous ? (
              <div className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white/15 ${momUp ? 'text-emerald-50' : 'text-red-50'}`}>
                {momUp ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
                <span className="font-bold">{data.momDeltaPct != null ? `${momUp ? '+' : ''}${data.momDeltaPct.toFixed(0)}%` : '—'}</span>
                <span className="text-xs opacity-90">عن الشهر السابق</span>
              </div>
            ) : (
              <span className="text-xs opacity-80">لا توجد بيانات للشهر السابق للمقارنة</span>
            )}
            {data.previous && (
              <p className="text-xs opacity-80 mt-1">{data.previous.monthLabel}: {egp(data.previous.salary)}</p>
            )}
          </div>
        </div>
      </Card>

      {/* KPI cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <KpiTile icon={Banknote} label="إجمالي شغلك (مدفوع)" value={egp(c.totalRevenue)} tone="text-emerald-600" />
        <KpiTile icon={Megaphone} label="نصيبك من الإعلان (+ضريبة)" value={`- ${egp(c.advertisingCost)}`} tone="text-red-600" />
        <KpiTile icon={PiggyBank} label="صافي الربح" value={egp(c.netProfit)} tone="text-purple-600" />
        {isFixed ? (
          <KpiTile icon={Wallet} label="نوع الراتب" value="مرتب ثابت" tone="text-indigo-600" />
        ) : (
          <KpiTile icon={Percent} label="نسبتك" value={`${c.percentage}%`} tone="text-teal-600" />
        )}
        <KpiTile icon={Star} label="مكافأة التقييمات" value={c.ratingBonus ? `${c.ratingBonus >= 0 ? '+' : '-'}${egp(Math.abs(c.ratingBonus))}` : '—'} sub={`${c.ratingExcellent}★ / ${c.ratingNegative}👎`} tone={c.ratingBonus >= 0 ? 'text-emerald-600' : 'text-red-600'} />
      </div>

      {/* Today */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="md:col-span-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><CalendarDays className="h-5 w-5 text-blue-600" /> دخلك النهارده</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-bold text-blue-600">{egp(data.today?.revenue || 0)}</p>
            {data.today?.estimatedShare != null ? (
              <p className="text-sm text-muted-foreground mt-1">نصيبك التقديري ≈ <span className="font-bold text-emerald-600">{egp(data.today.estimatedShare)}</span></p>
            ) : isFixed ? (
              <p className="text-sm text-muted-foreground mt-1">راتبك ثابت — مش متأثر بدخل اليوم.</p>
            ) : null}
          </CardContent>
        </Card>

        {/* Breakdown of final figure */}
        <Card className="md:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">إزاي اتحسب راتبك</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm">
            <Row label={isFixed ? 'المرتب الثابت' : `راتب النسبة (${c.percentage}%)`} value={egp(c.baseSalary)} />
            {!!c.ratingBonus && <Row label="مكافأة التقييمات" value={`${c.ratingBonus >= 0 ? '+' : '-'}${egp(Math.abs(c.ratingBonus))}`} positive={c.ratingBonus >= 0} />}
            {!!c.adjustmentAmount && <Row label="تعديل يدوي من الإدارة" value={`${c.adjustmentAmount >= 0 ? '+' : '-'}${egp(Math.abs(c.adjustmentAmount))}`} positive={c.adjustmentAmount >= 0} />}
            {!!c.entriesNet && <Row label="السلف / الجزاءات / المكافآت" value={`${c.entriesNet >= 0 ? '+' : '-'}${egp(Math.abs(c.entriesNet))}`} positive={c.entriesNet >= 0} />}
            <div className="flex items-center justify-between pt-2 mt-1 border-t font-bold text-base">
              <span>الصافي النهائي</span>
              <span className="text-emerald-600">{egp(c.finalSalary)}</span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Trend chart */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2"><TrendingUp className="h-5 w-5 text-emerald-600" /> راتبك آخر 6 شهور</CardTitle>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={trendData} margin={{ top: 20, right: 8, left: 8, bottom: 0 }}>
              <XAxis dataKey="label" tick={{ fontSize: 12 }} />
              <YAxis hide />
              <Tooltip
                formatter={(v: number) => [egp(v), 'الراتب']}
                cursor={{ fill: 'rgba(16,185,129,0.08)' }}
              />
              <Bar dataKey="value" radius={[6, 6, 0, 0]}>
                <LabelList dataKey="value" position="top" formatter={(v: number) => (v ? Math.round(v).toLocaleString() : '')} style={{ fontSize: 11, fill: '#64748b' }} />
                {trendData.map((entry, i) => (
                  <Cell key={i} fill={i === trendData.length - 1 ? '#059669' : '#a7f3d0'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      {/* Monthly attendance (office/home quota) */}
      {data.attendance && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><CalendarDays className="h-5 w-5 text-teal-600" /> حضور الشهر (مكتب / بيت)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="rounded-lg border p-3"><div className="text-xl font-bold text-emerald-600">{data.attendance.officeDays}</div><div className="text-xs text-muted-foreground mt-1">أيام المكتب</div></div>
              <div className="rounded-lg border p-3"><div className="text-xl font-bold text-sky-600">{data.attendance.homeDays}</div><div className="text-xs text-muted-foreground mt-1">أيام البيت</div></div>
              <div className="rounded-lg border p-3"><div className="text-xl font-bold text-slate-600">{data.attendance.quota}</div><div className="text-xs text-muted-foreground mt-1">نصيب البيت المسموح</div></div>
              <div className="rounded-lg border p-3"><div className={`text-xl font-bold ${data.attendance.overQuota > 0 ? 'text-red-600' : 'text-slate-500'}`}>{data.attendance.overQuota}</div><div className="text-xs text-muted-foreground mt-1">فوق النصاب</div></div>
            </div>
            {data.attendance.penalty > 0 ? (
              <p className="text-sm text-red-600">خصم الحضور المتوقّع: {egp(data.attendance.penalty)} ({data.attendance.overQuota} يوم بيت فوق النصاب × 200). بيتحدّث تلقائيًا كل يوم ويتسجّل في «الجزاءات».</p>
            ) : (
              <p className="text-sm text-emerald-600">مفيش خصم حضور الشهر ده ✅</p>
            )}
            <p className="text-[11px] text-muted-foreground">
              نصيب البيت = نص أيام الشغل ({data.attendance.workingDays} يوم بعد شيل {data.attendance.fridays} جمعة و{data.attendance.leaveDays} إجازة).
              {data.attendance.policy === 'office_only' ? ' نوعك: مكتب دائم — أي يوم بيت فيه خصم.' : ''}
            </p>
          </CardContent>
        </Card>
      )}

      {/* Entries (سلف/جزاءات) */}
      {data.entries && data.entries.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><HandCoins className="h-5 w-5 text-amber-600" /> السلف / الجزاءات / المكافآت</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.entries.map((e, i) => (
              <div key={i} className="flex items-center justify-between gap-2 p-2 rounded border bg-muted/30">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`text-xs font-semibold px-1.5 py-0.5 rounded ${e.type === 'bonus' ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                    {e.type === 'bonus' ? 'مكافأة' : e.type === 'advance' ? 'سلفة' : 'جزاء'}
                  </span>
                  {e.reason ? <span className="text-sm text-muted-foreground truncate">{e.reason}</span> : null}
                </div>
                <span className={`text-sm font-bold ${e.type === 'bonus' ? 'text-emerald-600' : 'text-red-600'}`}>
                  {e.type === 'bonus' ? '+' : '-'}{egp(e.amount)}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Per-task table */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">تفاصيل شغلك ({c.tasksCount} مهمة · {c.servicesCount} خدمة)</CardTitle>
        </CardHeader>
        <CardContent>
          {data.perTask && data.perTask.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted-foreground border-b">
                    <th className="text-right py-2 px-2">#</th>
                    <th className="text-right py-2 px-2">العميل</th>
                    <th className="text-right py-2 px-2 hidden sm:table-cell">الخدمات</th>
                    <th className="text-center py-2 px-2">مدفوع</th>
                  </tr>
                </thead>
                <tbody>
                  {data.perTask.map((t, i) => (
                    <tr key={t.taskId + i} className="border-b last:border-0">
                      <td className="py-2 px-2 text-muted-foreground">{i + 1}</td>
                      <td className="py-2 px-2 font-medium">{t.clientName}</td>
                      <td className="py-2 px-2 text-muted-foreground hidden sm:table-cell">{(t.services || []).join('، ') || '—'}</td>
                      <td className="py-2 px-2 text-center font-bold text-emerald-600">{t.paid.toLocaleString()}</td>
                    </tr>
                  ))}
                  <tr className="font-bold bg-emerald-50 dark:bg-emerald-950/30">
                    <td className="py-2 px-2" colSpan={3}>الإجمالي</td>
                    <td className="py-2 px-2 text-center text-emerald-700 dark:text-emerald-400">{c.totalRevenue.toLocaleString()}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-center text-muted-foreground py-6">لا توجد مهام مدفوعة لك هذا الشهر بعد.</p>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground text-center pb-4">
        🔒 الصفحة دي خاصة بيك إنت بس — محدش بيشوف حساباتك. الأرقام بتتحسب بنفس معادلة إدارة الحسابات.
      </p>
    </div>
  );
}

function KpiTile({ icon: Icon, label, value, sub, tone }: { icon: React.ElementType; label: string; value: string; sub?: string; tone: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center gap-2 mb-1">
          <Icon className={`h-4 w-4 ${tone}`} />
          <p className="text-xs text-muted-foreground">{label}</p>
        </div>
        <p className={`text-lg font-bold ${tone}`}>{value}</p>
        {sub ? <p className="text-[11px] text-muted-foreground mt-0.5">{sub}</p> : null}
      </CardContent>
    </Card>
  );
}

function Row({ label, value, positive }: { label: string; value: string; positive?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className={`font-semibold ${positive === undefined ? '' : positive ? 'text-emerald-600' : 'text-red-600'}`}>{value}</span>
    </div>
  );
}
