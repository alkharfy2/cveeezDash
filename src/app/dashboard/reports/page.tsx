'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { collection, getDocs, query } from 'firebase/firestore';
import { useUser, useFirestore } from '@/firebase';
import type { Task, User as UserType } from '@/lib/types';
import { getAdSpendByDateRange } from '@/lib/facebook-ads-service';
import { toDate } from '@/lib/date-utils';
import { cachedGet } from '@/lib/client-cache';
import { countsAsRevenue } from '@/lib/payroll';
import { businessYmd } from '@/lib/tz';
// date-fns لم يعد مستخدماً هنا: كل حدود الشهر بقت بتوقيت القاهرة عبر businessYmd.
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ExportPDFButton } from '@/components/dashboard/export-pdf-button';
import {
  TrendingUp,
  TrendingDown,
  Wallet,
  DollarSign,
  Megaphone,
  AlertTriangle,
  Receipt,
  Award,
  ArrowLeft,
  Download,
  RefreshCw,
  Percent,
  Trophy,
} from 'lucide-react';

// ملخص تنفيذي: شاشة قرار واحدة تقرا من المصادر الموثوقة (مش بتعيد حساب الربح).
// صافي الربح = المُحصّل − (مصروف الإعلان × 1.18) — نفس معادلة صفحة الأرباح اليومية.
// التفصيل الكامل يفضل في: المحاسبة / الأرباح اليومية / المستحقات / صفحات الأداء.

// Short enough that a manager who just recorded a payment sees it on the next reload, long enough
// that reopening the page (or a user-doc change) does not rescan the whole tasks collection.
const REPORTS_TTL_MS = 3 * 60_000;

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const fmtEGP = (n: number) => `${fmt(n)} جنيه`;

function deltaPct(curr: number, prev: number): number | null {
  if (!prev || prev === 0) return null;
  return Math.round(((curr - prev) / Math.abs(prev)) * 100);
}

function DeltaPill({ curr, prev, goodWhenUp = true }: { curr: number; prev: number; goodWhenUp?: boolean }) {
  const d = deltaPct(curr, prev);
  if (d === null) return <span className="text-xs text-muted-foreground">— مقارنة</span>;
  const up = d >= 0;
  const good = goodWhenUp ? up : !up;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium ${good ? 'text-emerald-600' : 'text-red-600'}`}>
      <Icon className="h-3.5 w-3.5" />
      {up ? '+' : ''}{d}% <span className="text-muted-foreground font-normal">عن الشهر اللي فات</span>
    </span>
  );
}

function KpiCard({
  title, value, sub, icon: Icon, tone = 'default', href, hrefLabel,
}: {
  title: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  icon: React.ElementType;
  tone?: 'default' | 'good' | 'warn' | 'bad';
  href?: string;
  hrefLabel?: string;
}) {
  const toneRing: Record<string, string> = {
    default: '',
    good: 'border-emerald-200 dark:border-emerald-900',
    warn: 'border-amber-200 dark:border-amber-900',
    bad: 'border-red-200 dark:border-red-900',
  };
  const toneIcon: Record<string, string> = {
    default: 'text-primary bg-primary/10',
    good: 'text-emerald-600 bg-emerald-100 dark:bg-emerald-900/30',
    warn: 'text-amber-600 bg-amber-100 dark:bg-amber-900/30',
    bad: 'text-red-600 bg-red-100 dark:bg-red-900/30',
  };
  return (
    <Card className={toneRing[tone]}>
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-medium text-muted-foreground">{title}</p>
            <p className="text-2xl font-bold mt-1.5">{value}</p>
            {sub && <div className="mt-1.5">{sub}</div>}
          </div>
          <div className={`p-2.5 rounded-full shrink-0 ${toneIcon[tone]}`}>
            <Icon className="h-5 w-5" />
          </div>
        </div>
        {href && (
          <Link href={href} className="mt-3 inline-flex items-center gap-1 text-xs text-primary hover:underline">
            {hrefLabel || 'التفاصيل'} <ArrowLeft className="h-3 w-3" />
          </Link>
        )}
      </CardContent>
    </Card>
  );
}

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-72" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[...Array(8)].map((_, i) => <Skeleton key={i} className="h-32" />)}
      </div>
    </div>
  );
}

export default function ReportsPage() {
  const { user, loading: userLoading } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const role = user?.role;
  const isManager = role === 'admin' || role === 'team_leader';
  const hasAccess = !!user;

  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [users, setUsers] = useState<UserType[]>([]);
  const [adThis, setAdThis] = useState<number | null>(null);
  const [adPrev, setAdPrev] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!firestore || !user) return;
    setLoading(true);
    try {
      // قراءة لقطة واحدة (مش listener حي) — التقرير مش محتاج تحديث لحظي.
      //
      // This deliberately reads the WHOLE tasks collection and must keep doing so: receivables
      // below sum every outstanding balance ever (see the 90+ day bad-debt bucket) and `overdue`
      // counts any unfinished task past its due date, so a date window would silently understate
      // both. What IS safe is not repeating the read — the page itself states it wants a snapshot,
      // not live data, so a short shared TTL turns "every open + every user-object change" into
      // at most one collection scan per window. getDocs bypasses the Firestore local cache, so
      // without this every single call was billed in full.
      const tSnap = await cachedGet(
        'reports:tasks',
        REPORTS_TTL_MS,
        () => getDocs(query(collection(firestore, 'tasks'))),
      );
      setTasks(tSnap.docs.map(d => ({ id: d.id, ...d.data() } as Task)));

      if (role === 'admin' || role === 'team_leader') {
        const uSnap = await cachedGet(
          'reports:users',
          REPORTS_TTL_MS,
          () => getDocs(query(collection(firestore, 'users'))),
        );
        setUsers(uSnap.docs.map(d => ({ id: d.id, ...d.data() } as UserType)));

        // مصروف الإعلان — best effort (لو فيسبوك مش متصل أو مفيش صلاحية بيرجّع null).
        // النطاق بشهور القاهرة عشان يطابق عضوية الشهر المستخدمة في الأرقام تحت؛ `format`
        // كانت محلية فكانت بتزحلق اليوم عند حدود الشهر لأدمن على توقيت مختلف.
        const [aY, aM] = businessYmd(Date.now()).split('-').map(Number);
        const aPrevY = aM === 1 ? aY - 1 : aY;
        const aPrevM = aM === 1 ? 12 : aM - 1;
        const pad = (n: number) => String(n).padStart(2, '0');
        const monthBounds = (y: number, m: number) => {
          const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
          return [`${y}-${pad(m)}-01`, `${y}-${pad(m)}-${pad(lastDay)}`] as const;
        };
        try {
          const [from, to] = monthBounds(aY, aM);
          const r = await getAdSpendByDateRange(from, to);
          setAdThis(r?.spend ?? null);
        } catch { setAdThis(null); }
        try {
          const [from, to] = monthBounds(aPrevY, aPrevM);
          const r = await getAdSpendByDateRange(from, to);
          setAdPrev(r?.spend ?? null);
        } catch { setAdPrev(null); }
      }
    } catch (e) {
      console.error('reports load error:', e);
      setTasks([]);
    } finally {
      setLoading(false);
    }
    // `user?.uid`, NOT `user`. useUser emits a cached-profile object and then a live one, and emits
    // again on every users/{uid} write, so depending on the object identity re-ran this whole
    // collection scan at least twice per page open.
  }, [firestore, user?.uid, role]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!userLoading && user && !hasAccess) router.push('/dashboard');
  }, [userLoading, user, hasAccess, router]);

  // شهور القاهرة — مش حدود متصفّح المستخدم.
  //
  // كانت startOfMonth/endOfMonth المحلية، فأدمن على جهاز بتوقيت غير القاهرة كان بيشوف
  // مهمة اتعملت قرب منتصف الليل في شهر مختلف عن صفحة المحاسبة. وكمان عضوية الشهر كانت
  // بـ `taskDate || createdAt` بينما المحاسبة و/api/my-earnings بيستخدموا createdAt —
  // يعني نفس المهمة في شهرين مختلفين على صفحتين للمدير الواحد.
  const nowMs = Date.now();
  const [curY, curM] = businessYmd(nowMs).split('-').map(Number);
  const prevY = curM === 1 ? curY - 1 : curY;
  const prevM = curM === 1 ? 12 : curM - 1;

  // المهام حسب الدور (المصمم/الموديريتور يشوف بتاعه بس)
  const scopedTasks = useMemo(() => {
    if (!tasks) return [];
    if (role === 'designer') return tasks.filter(t => t.designerId === user?.uid);
    if (role === 'moderator') return tasks.filter(t => t.moderatorId === user?.uid);
    return tasks;
  }, [tasks, role, user?.uid]);

  // عضوية الشهر بتوقيت القاهرة وبـ createdAt — مطابقة للمحاسبة و/api/my-earnings بالحرف.
  const inMonth = (t: Task, y: number, m: number) => {
    if (!t.createdAt) return false;
    const [ty, tm] = businessYmd(toDate(t.createdAt).getTime()).split('-').map(Number);
    return ty === y && tm === m;
  };

  const fin = useMemo(() => {
    const thisTasks = scopedTasks.filter(t => inMonth(t, curY, curM));
    const prevTasks = scopedTasks.filter(t => inMonth(t, prevY, prevM));
    // المصدر الموحّد: كانت بتجمع كل financialPaid من غير أي فلتر — فالقيم السالبة
    // (تصحيحات) والمهام الملغية كانت داخلة هنا وبس، فالصفحة دي كانت بتدي رقم «مُحصّل»
    // مختلف عن المحاسبة والأرباح اليومية لنفس الشهر.
    const collected = (arr: Task[]) => arr.reduce((s, t) => s + (countsAsRevenue(t) ? (t.financialPaid || 0) : 0), 0);
    // المفوتر لكل مهمة = الأكبر بين الفاتورة والمدفوع: مهمة اتقبض فيها من غير financialTotal
    // مسجّل كانت بتدخل في المُحصّل وبس، فنسبة التحصيل كانت بتطلع فوق 100% (شوهدت 165%).
    const invoiced = (arr: Task[]) => arr.reduce(
      (s, t) => (t.status === 'cancelled' ? s : s + Math.max(t.financialTotal || 0, countsAsRevenue(t) ? (t.financialPaid || 0) : 0)),
      0,
    );

    const collThis = collected(thisTasks);
    const collPrev = collected(prevTasks);
    const invThis = invoiced(thisTasks);

    const adThisVAT = adThis != null ? adThis * 1.18 : null;
    const adPrevVAT = adPrev != null ? adPrev * 1.18 : null;
    const netThis = adThisVAT != null ? collThis - adThisVAT : null;
    const netPrev = adPrevVAT != null ? collPrev - adPrevVAT : null;
    const roi = adThisVAT != null && adThisVAT > 0 ? collThis / adThisVAT : null;
    const cashPct = invThis > 0 ? Math.round((collThis / invThis) * 100) : 0;

    return { thisTasks, collThis, collPrev, invThis, adThisVAT, netThis, netPrev, roi, cashPct };
  }, [scopedTasks, adThis, adPrev]); // eslint-disable-line react-hooks/exhaustive-deps

  // المستحقات (كل المبالغ المتبقية، مش الشهر ده بس)
  const recv = useMemo(() => {
    let total = 0, bad = 0, count = 0;
    for (const t of scopedTasks) {
      if (t.status === 'cancelled') continue;
      const totalv = t.financialTotal || 0;
      const paid = t.financialPaid || 0;
      const rem = t.financialRemaining != null ? t.financialRemaining : Math.max(0, totalv - paid);
      if (rem <= 0) continue;
      total += rem;
      count++;
      const ds = t.taskDate || t.createdAt;
      const age = ds ? Math.floor((Date.now() - toDate(ds).getTime()) / 86400000) : 0;
      if (age > 90) bad += rem;
    }
    return { total, bad, count };
  }, [scopedTasks]);

  // المهام المتأخرة (الاختناق الحالي)
  const overdue = useMemo(() => scopedTasks.filter(t => {
    if (['done', 'cancelled'].includes(t.status)) return false;
    if (!t.dueDate) return false;
    return toDate(t.dueDate) < new Date();
  }).length, [scopedTasks]);

  // أحسن/أسوأ أداء الشهر ده (للمدير فقط) — سطر واحد + لينك للتفصيل
  const performers = useMemo(() => {
    if (!isManager || !tasks) return null;
    const monthTasks = tasks.filter(t => inMonth(t, curY, curM));
    const designers = users.filter(u => u.role === 'designer');
    const moderators = users.filter(u => u.role === 'moderator');

    const dStats = designers.map(d => {
      const dt = monthTasks.filter(t => t.designerId === d.uid);
      const done = dt.filter(t => t.status === 'done').length;
      const od = dt.filter(t => !['done', 'cancelled'].includes(t.status) && t.dueDate && toDate(t.dueDate) < new Date()).length;
      return { name: d.name || 'مصمم', done, od, total: dt.length };
    }).filter(s => s.total > 0);

    const mStats = moderators.map(mo => {
      const mt = monthTasks.filter(t => t.moderatorId === mo.uid);
      // countsAsRevenue: ترتيب «أحسن مودريتور» كان بيحسب بيعة اتلغت واترجعت فلوسها
      // كأنها تحصيل — فممكن حد ياخد اللقب ببيع مردود.
      const coll = mt.reduce((s, t) => s + (countsAsRevenue(t) ? (t.financialPaid || 0) : 0), 0);
      return { name: mo.name || 'موديريتور', coll, total: mt.length };
    }).filter(s => s.total > 0);

    const topDesigner = [...dStats].sort((a, b) => b.done - a.done)[0] || null;
    const needDesignerCand = [...dStats].sort((a, b) => b.od - a.od)[0] || null;
    const topModerator = [...mStats].sort((a, b) => b.coll - a.coll)[0] || null;

    return {
      topDesigner,
      needDesigner: needDesignerCand && needDesignerCand.od > 0 ? needDesignerCand : null,
      topModerator,
    };
  }, [isManager, tasks, users]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportToCSV = () => {
    const rows: (string | number)[][] = [
      ['المؤشر', 'القيمة'],
      ['المُحصّل (الشهر)', fmtEGP(fin.collThis)],
      ['المُحصّل (الشهر اللي فات)', fmtEGP(fin.collPrev)],
      ['المفوتر (الشهر)', fmtEGP(fin.invThis)],
      ['نسبة التحصيل', `${fin.cashPct}%`],
    ];
    if (isManager) {
      rows.push(
        ['مصروف الإعلان شامل الضريبة', fin.adThisVAT != null ? fmtEGP(fin.adThisVAT) : 'غير متاح'],
        ['صافي الربح (الشهر)', fin.netThis != null ? fmtEGP(fin.netThis) : 'غير متاح'],
        ['عائد الإعلان ROI', fin.roi != null ? `${fin.roi.toFixed(1)}x` : 'غير متاح'],
      );
    }
    rows.push(
      ['إجمالي المستحقات', fmtEGP(recv.total)],
      ['ديون متعثرة (90+ يوم)', fmtEGP(recv.bad)],
      ['مهام متأخرة', overdue],
    );
    const csv = rows.map(r => r.join(',')).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `executive_summary_${new Date().toISOString().split('T')[0]}.csv`;
    link.click();
  };

  if (userLoading || loading) return <PageSkeleton />;
  if (!user || !hasAccess) return <PageSkeleton />;

  const title = isManager ? 'الملخص التنفيذي' : 'تقاريري';
  const subtitle = isManager
    ? 'أهم أرقام القرار في مكان واحد — الشهر ده مقارنةً بالشهر اللي فات'
    : 'أرقامك للشهر الحالي';

  const netTone = fin.netThis == null ? 'default' : fin.netThis >= 0 ? 'good' : 'bad';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl md:text-3xl font-headline font-bold">{title}</h1>
          <p className="text-muted-foreground text-sm">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={load} className="gap-2">
            <RefreshCw className="h-4 w-4" /> تحديث
          </Button>
          <Button variant="outline" size="sm" onClick={exportToCSV} className="gap-2">
            <Download className="h-4 w-4" /> CSV
          </Button>
          <ExportPDFButton
            tasks={fin.thisTasks}
            financialData={{
              totalRevenue: fin.invThis,
              totalPaid: fin.collThis,
              totalRemaining: recv.total,
              tasksByStatus: {
                new: fin.thisTasks.filter(t => t.status === 'new').length,
                in_progress: fin.thisTasks.filter(t => t.status === 'in_progress').length,
                submitted: fin.thisTasks.filter(t => t.status === 'submitted').length,
                to_review: fin.thisTasks.filter(t => t.status === 'to_review').length,
                done: fin.thisTasks.filter(t => t.status === 'done').length,
                cancelled: fin.thisTasks.filter(t => t.status === 'cancelled').length,
              },
            }}
          />
        </div>
      </div>

      {/* الصف المالي */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {isManager && (
          <KpiCard
            title="صافي الربح (الشهر)"
            tone={netTone}
            icon={fin.netThis != null && fin.netThis < 0 ? TrendingDown : TrendingUp}
            value={fin.netThis != null ? fmtEGP(fin.netThis) : '—'}
            sub={
              fin.netThis != null && fin.netPrev != null
                ? <DeltaPill curr={fin.netThis} prev={fin.netPrev} />
                : <span className="text-xs text-amber-600">تقديري — فعّل فيسبوك للدقة</span>
            }
            href="/dashboard/daily-profits"
            hrefLabel="تفصيل الأرباح"
          />
        )}

        <KpiCard
          title="المُحصّل (الشهر)"
          icon={Wallet}
          tone="good"
          value={fmtEGP(fin.collThis)}
          sub={<DeltaPill curr={fin.collThis} prev={fin.collPrev} />}
          href={isManager ? '/dashboard/accounting' : undefined}
          hrefLabel="المحاسبة"
        />

        {isManager && (
          <KpiCard
            title="عائد الإعلان (ROI)"
            icon={Megaphone}
            value={fin.roi != null ? `${fin.roi.toFixed(1)}x` : '—'}
            sub={
              fin.adThisVAT != null
                ? <span className="text-xs text-muted-foreground">إعلان: {fmtEGP(fin.adThisVAT)} شامل الضريبة</span>
                : <span className="text-xs text-amber-600">مصروف الإعلان غير متاح</span>
            }
            href="/dashboard/daily-profits"
            hrefLabel="تفصيل"
          />
        )}

        <KpiCard
          title="نسبة التحصيل"
          icon={Percent}
          tone={fin.cashPct >= 70 ? 'good' : 'warn'}
          value={`${fin.cashPct}%`}
          sub={<span className="text-xs text-muted-foreground">محصّل {fmt(fin.collThis)} من {fmt(fin.invThis)} مفوتر</span>}
        />
      </div>

      {/* الصف التشغيلي / النقدي */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="إجمالي المستحقات"
          icon={Receipt}
          tone={recv.bad > 0 ? 'warn' : 'default'}
          value={fmtEGP(recv.total)}
          sub={
            <span className="text-xs">
              <span className="text-muted-foreground">{recv.count} مهمة</span>
              {recv.bad > 0 && <span className="text-red-600 font-medium"> · متعثر 90+: {fmtEGP(recv.bad)}</span>}
            </span>
          }
          href="/dashboard/receivables"
          hrefLabel="المستحقات"
        />

        <KpiCard
          title="مهام متأخرة (اختناق)"
          icon={AlertTriangle}
          tone={overdue > 0 ? 'bad' : 'good'}
          value={overdue}
          sub={<span className="text-xs text-muted-foreground">عدّت موعد التسليم ولسه مفتوحة</span>}
          href="/dashboard/supervisor"
          hrefLabel="المتابعة"
        />

        {isManager && performers?.topDesigner && (
          <KpiCard
            title="أفضل مصمم (الشهر)"
            icon={Trophy}
            tone="good"
            value={<span className="text-lg truncate block">{performers.topDesigner.name}</span>}
            sub={<span className="text-xs text-muted-foreground">{performers.topDesigner.done} مهمة مكتملة</span>}
          />
        )}

        {isManager && performers?.topModerator && (
          <KpiCard
            title="أفضل موديريتور (الشهر)"
            icon={Award}
            tone="good"
            value={<span className="text-lg truncate block">{performers.topModerator.name}</span>}
            sub={<span className="text-xs text-muted-foreground">حصّل {fmtEGP(performers.topModerator.coll)}</span>}
            href="/dashboard/moderator-performance"
            hrefLabel="أداء الموديريتور"
          />
        )}
      </div>

      {/* تنبيه: مصمم محتاج متابعة */}
      {isManager && performers?.needDesigner && (
        <Card className="border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/20">
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-600 shrink-0">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <p className="font-medium text-sm">محتاج متابعة: {performers.needDesigner.name}</p>
                <p className="text-xs text-muted-foreground">{performers.needDesigner.od} مهمة متأخرة الشهر ده</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* روابط التقارير التفصيلية (بدل التبويبات المكررة) */}
      {isManager && (
        <Card>
          <CardContent className="p-4">
            <p className="text-sm font-medium mb-3 flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-muted-foreground" /> تقارير تفصيلية
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
              {[
                { href: '/dashboard/accounting', label: 'المحاسبة والرواتب', icon: DollarSign },
                { href: '/dashboard/daily-profits', label: 'الأرباح اليومية', icon: TrendingUp },
                { href: '/dashboard/receivables', label: 'المستحقات والديون', icon: Receipt },
                { href: '/dashboard/moderator-performance', label: 'أداء الموديريتور', icon: Award },
                { href: '/dashboard/supervisor', label: 'لوحة المتابعة', icon: AlertTriangle },
                { href: '/dashboard/users', label: 'المستخدمين', icon: Wallet },
              ].map(l => (
                <Link
                  key={l.href}
                  href={l.href}
                  className="flex items-center gap-2 p-3 rounded-lg border hover:bg-muted/50 transition-colors text-sm"
                >
                  <l.icon className="h-4 w-4 text-muted-foreground shrink-0" />
                  <span className="truncate">{l.label}</span>
                </Link>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <p className="text-xs text-muted-foreground text-center pt-2">
        صافي الربح = المُحصّل − (مصروف الإعلان × 1.18). الأرقام التفصيلية والمعتمدة في صفحات المحاسبة والأرباح اليومية.
      </p>
    </div>
  );
}
