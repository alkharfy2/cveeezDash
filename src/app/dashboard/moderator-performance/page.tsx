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
 *
 * التصميم (سبتمبر 2026): تبويب الشركة = 4 مؤشرات + قمع الرسايل + رسم إيراد/صافي لكل
 * مودريتور؛ المقارنة = جدول صدارة + رسم واحد بيتبدّل مقياسه؛ مودريتور = خلاصة
 * (كسبان/خسران) + 3 كروت موضوعية. الألوان: زمردي = مكسب، وردي = خسارة، سماوي = حجم.
 */

import { PageHeader } from '@/components/ds';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronRight, ChevronLeft, RefreshCw, Users, AlertTriangle, Loader2, Inbox } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type { CockpitResponse } from '@/lib/server/moderator-cockpit';
import { CompanyTab, CompareTab, OneTab, SettingsPopover, Verdict, VIEWER_ROLES, MAX_MONTHS_BACK, egp, monthLabel, shiftMonth, cairoYm, monthsBack, grossOf } from './_components/cockpit-tabs';

// ─── Page ───────────────────────────────────────────────────────────────────

export default function ModeratorsCockpitPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();

  const [month, setMonth] = useState<string>(() => cairoYm());
  const [snapshot, setSnapshot] = useState<{ key: string; current: CockpitResponse; previous: CockpitResponse | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [selected, setSelected] = useState<string>('');
  const [tab, setTab] = useState('company');
  // ضغطتين سريعتين على «الشهر اللي قبله» = طلبين متوازيين؛ لو الأقدم رجع آخر واحد كان
  // بيكتب فوق الأحدث والصفحة تعرض أرقام شهر تحت اسم شهر تاني.
  const reqSeq = useRef(0);

  const canView = !!user && VIEWER_ROLES.has(user.role ?? '');
  const requestKey = JSON.stringify([user?.uid ?? '', user?.role ?? '', month]);
  const keyRef = useRef(requestKey);
  keyRef.current = requestKey;
  const data = snapshot?.key === requestKey ? snapshot.current : null;
  const prev = snapshot?.key === requestKey ? snapshot.previous : null;
  const currentError = error?.key === requestKey ? error.message : null;
  useEffect(() => {
    const initialModerator = new URLSearchParams(window.location.search).get('moderator');
    if (initialModerator) { setSelected(initialModerator); setTab('one'); }
  }, []);
  useEffect(() => {
    if (!userLoading && user && !canView) router.replace('/dashboard');
  }, [userLoading, user, canView, router]);

  const load = useCallback(async (ym: string, fresh = false) => {
    if (!canView) return;
    const seq = ++reqSeq.current;
    const key = requestKey;
    setLoading(true); setError(null);
    const q = fresh ? '&fresh=1' : '';
    try {
      const [cur, before] = await Promise.all([
        apiFetch(`/api/moderators/cockpit?month=${ym}${q}`).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j as CockpitResponse; }),
        apiFetch(`/api/moderators/cockpit?month=${shiftMonth(ym, -1)}${q}`).then(async (r) => (r.ok ? (await r.json()) as CockpitResponse : null)).catch(() => null),
      ]);
      if (seq !== reqSeq.current || keyRef.current !== key) return;
      if (cur.monthKey !== ym) throw new Error('استجابة الشهر لا تطابق الشهر المطلوب');
      setSnapshot({ key, current: cur, previous: before?.monthKey === shiftMonth(ym, -1) ? before : null });
      setSelected((s) => (s && cur.moderators.some((m) => m.uid === s) ? s : (cur.moderators[0]?.uid ?? '')));
    } catch (e) {
      if (seq !== reqSeq.current || keyRef.current !== key) return;
      setError({ key, message: e instanceof Error ? e.message : 'تعذّر تحميل البيانات' });
    } finally { if (seq === reqSeq.current && keyRef.current === key) setLoading(false); }
  }, [canView, requestKey]);

  useEffect(() => { if (canView) void load(month); return () => { reqSeq.current++; }; }, [canView, month, load]);

  const prevByUid = useMemo(() => new Map((prev?.moderators ?? []).map((m) => [m.uid, m])), [prev]);
  const current = data?.moderators.find((m) => m.uid === selected) ?? null;
  const isCurrentMonth = month === cairoYm();
  const admin = !!data?.payVisible;
  const inactivePaid = (data?.moderators ?? []).filter((m) => m.paidWhileInactive);
  const pick = (uid: string) => { setSelected(uid); setTab('one'); };

  if (userLoading || !user) return <div className="p-8"><Skeleton className="h-8 w-64" /></div>;
  if (!canView) return null;

  return (
    <div className="space-y-5" dir="rtl">
      {/* Header */}
      <PageHeader title={<span className="flex items-center gap-2"><Users className="h-6 w-6 text-primary" />لوحة المودريتورز</span>} description={<>الرسايل والفلوس والحضور{admin ? ' والمرتب' : ''} لكل مودريتور{admin ? ' — وصافي الشركة' : ''} — في مكان واحد</>} actions={<div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-border/60 bg-surface p-1 shadow-sm">
            <Button variant="ghost" size="icon" className="h-8 w-8 min-h-[36px]" onClick={() => setMonth((m) => shiftMonth(m, -1))} disabled={loading || monthsBack(month) >= MAX_MONTHS_BACK} title="الشهر اللي قبله"><ChevronRight className="h-4 w-4" /></Button>
            <div className="min-w-[128px] text-center text-sm font-semibold">{monthLabel(month)}{loading && <Loader2 className="mr-2 inline h-3.5 w-3.5 animate-spin text-text-muted" />}</div>
            <Button variant="ghost" size="icon" className="h-8 w-8 min-h-[36px]" disabled={isCurrentMonth || loading} onClick={() => setMonth((m) => shiftMonth(m, 1))} title="الشهر اللي بعده"><ChevronLeft className="h-4 w-4" /></Button>
          </div>
          <Button variant="outline" size="icon" onClick={() => load(month, true)} disabled={loading} title="تحديث (تجاهل الكاش)" className="min-h-[36px]"><RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} /></Button>
          {user.role === 'admin' && data && <SettingsPopover settings={data.settings} onSaved={() => load(month, true)} />}
        </div>} />

      {currentError && (
        <Card className="border-danger/30 bg-danger/10 rounded-2xl text-text shadow-sm"><CardContent className="flex items-center gap-2 p-4 text-sm text-danger"><AlertTriangle className="h-4 w-4" /> {currentError}{data && ' — الأرقام من آخر تحميل ناجح، ولم يتم تأكيد تحديثها.'}</CardContent></Card>
      )}

      {admin && inactivePaid.length > 0 && (
        <div className="flex items-start gap-3 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning"><AlertTriangle className="h-4 w-4" /></div>
          <div>
            <div className="font-medium">مرتبات لموظفين متعطّلين لسه في ملفهم مرتب ثابت</div>
            <div className="text-text-muted">{inactivePaid.map((m) => `${m.name} (${egp(m.pay?.final ?? 0)})`).join('، ')} — المحاسبة بتحسبهم كده فعلًا. لو مش مقصود، صفّر «المرتب الثابت» في ملف الموظف أو اعتمد الشهر بعد التعديل.</div>
          </div>
        </div>
      )}

      {!data && !currentError ? (
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-sm text-text-muted"><Loader2 className="h-4 w-4 animate-spin" /> بنجمّع الشهر من المهام والمحادثات والحضور والمرتبات — ثواني…</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[124px] rounded-xl" />)}</div>
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : data && (
        <div className="space-y-3">
          <p className="text-xs text-text-muted">الردود والمحادثات التي شارك فيها المودريتور تثبت النشاط المسجل. البيع وتكلفة العملاء الجدد مؤشرات تجارية منفصلة، ولا تثبت وحدها جودة العمل أو التقصير.</p>
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="grid w-full grid-cols-3 sm:w-auto sm:inline-grid rounded-full bg-muted p-1">
              <TabsTrigger value="company">الشركة</TabsTrigger>
              <TabsTrigger value="compare">المقارنة</TabsTrigger>
              <TabsTrigger value="one">مودريتور</TabsTrigger>
            </TabsList>

            <TabsContent value="company" className="mt-4 space-y-4 animate-in fade-in-0 slide-in-from-bottom-1 duration-300">
              <CompanyTab data={data} prev={prev} onPick={pick} />
            </TabsContent>

            <TabsContent value="compare" className="mt-4 space-y-4 animate-in fade-in-0 slide-in-from-bottom-1 duration-300">
              <CompareTab data={data} onPick={pick} />
            </TabsContent>

            <TabsContent value="one" className="mt-4 space-y-4 animate-in fade-in-0 slide-in-from-bottom-1 duration-300">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <Select value={selected} onValueChange={setSelected}>
                    <SelectTrigger className="w-64"><SelectValue placeholder="اختر مودريتور" /></SelectTrigger>
                    <SelectContent>
                      {data.moderators.map((m) => (
                        <SelectItem key={m.uid} value={m.uid}>{m.name}{!m.isActive && ' (متعطّل)'}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {current && (current.isActive ? <Badge variant="outline" className="border-success/30 text-success">نشط</Badge> : <Badge variant="outline" className="text-text-muted">متعطّل</Badge>)}
                </div>
                {current && (
                  <div className="flex items-center gap-2 text-xs text-text-muted">
                    {admin ? 'الصافي للشركة' : 'الإيراد بعد الرسايل'}
                    <Verdict amount={admin ? (current.economics.net ?? 0) : grossOf(current)} admin={admin} />
                  </div>
                )}
              </div>
              {current ? <OneTab row={current} prevRow={prevByUid.get(current.uid)} data={data} /> : (
                <Card className="rounded-2xl border-border bg-surface text-text shadow-sm"><CardContent className="flex flex-col items-center gap-2 p-10 text-center text-sm text-text-muted"><Inbox className="h-8 w-8 opacity-40" />مفيش مودريتور عنده نشاط في الشهر ده.</CardContent></Card>
              )}
            </TabsContent>
          </Tabs>
        </div>
      )}
    </div>
  );
}
