'use client';

import { cn } from '@/lib/utils';
import { PageHeader, Section, StatCard, StatusBadge, fmtNumber } from '@/components/ds';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { useUser } from '@/firebase';
import { CRITERION_LABELS_AR, SCORE_CRITERIA, scoreBand, type ScoreWeights } from '@/lib/quality/score-model';
import { REVIEW_STATUSES, type QualityResponse } from '@/lib/quality/review-contract';
import { REVIEW_CHANNEL_LABELS, REVIEW_STATUS_LABELS, displayReviewScore, reviewConversationHref, reviewPurchaseLabel } from '@/lib/quality/review-display';
import { AlertTriangle, ChevronDown, ChevronUp, MessageSquare, RefreshCw, Save, TrendingDown, TrendingUp } from 'lucide-react';

const bandClass = {
  strong: 'bg-success/10 text-success border border-success/20',
  ok: 'bg-warning/10 text-warning border border-warning/20',
  weak: 'bg-danger/10 text-danger border border-danger/20',
};
const intentLabel = { hot: 'ساخن', warm: 'دافئ', cold: 'بارد' } as const;
const VIEWERS = new Set(['admin', 'team_leader', 'moderator_manager', 'moderator']);
const formatDate = (ms: number) => ms > 0 ? new Date(ms).toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo' }) : 'غير متاح';

function ScoreChip({ total }: { total: number | null }) {
  if (total === null || !Number.isFinite(total)) return <Badge variant="outline">غير متاح</Badge>;
  const b = scoreBand(total);
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${bandClass[b.key]}`}>{total}<span className="font-normal opacity-80">/100 · {b.label}</span></span>;
}

export default function QualityPage() {
  const { user, loading: userLoading } = useUser();
  const { toast } = useToast();
  const [snapshot, setSnapshot] = useState<{ key: string; payload: QualityResponse } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [days, setDays] = useState(14);
  const [moderator, setModerator] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [weights, setWeights] = useState<ScoreWeights | null>(null);
  const [savingWeights, setSavingWeights] = useState(false);
  const identity = `${user?.uid ?? ''}:${user?.role ?? ''}`;
  const canView = !!user && VIEWERS.has(user.role ?? '');
  const requestKey = JSON.stringify([identity, days, moderator, page]);
  const keyRef = useRef(requestKey);
  keyRef.current = requestKey;
  const reqSeq = useRef(0);
  const data = snapshot?.key === requestKey ? snapshot.payload : null;
  const currentError = error?.key === requestKey ? error.message : null;

  useEffect(() => {
    const initialModerator = new URLSearchParams(window.location.search).get('moderator');
    if (initialModerator) setModerator(initialModerator);
  }, []);
  useEffect(() => { setWeights(null); setOpen(null); }, [identity]);

  const load = useCallback(async () => {
    if (!canView) return;
    const seq = ++reqSeq.current;
    const key = requestKey;
    setLoading(true); setError(null);
    try {
      const r = await apiFetch(`/api/quality/scores?days=${days}&page=${page}&pageSize=50${moderator ? `&moderator=${encodeURIComponent(moderator)}` : ''}`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`);
      const payload: QualityResponse = await r.json();
      if (seq !== reqSeq.current || keyRef.current !== key) return;
      if (payload.page !== page) { setPage(payload.page); return; }
      setSnapshot({ key, payload });
      setWeights((w) => w ?? payload.weights);
    } catch (e) {
      if (seq !== reqSeq.current || keyRef.current !== key) return;
      setError({ key, message: e instanceof Error ? e.message : String(e) });
    } finally {
      if (seq === reqSeq.current && keyRef.current === key) setLoading(false);
    }
  }, [canView, requestKey, days, moderator, page]);
  useEffect(() => { if (canView) void load(); return () => { reqSeq.current++; }; }, [canView, load]);

  const isAdminView = user?.role !== 'moderator';
  const canEditWeights = user?.role === 'admin';
  const saveWeights = async () => {
    if (!weights || !canEditWeights) return;
    setSavingWeights(true);
    try {
      const r = await apiFetch('/api/quality/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(weights) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`);
      toast({ title: 'اتحفظت الأوزان', description: 'بتتطبق على التقييمات الجديدة. درجة الجودة مستقلة عن الشراء.' });
    } catch (e) {
      toast({ variant: 'destructive', title: 'ما اتحفظتش', description: e instanceof Error ? e.message : String(e) });
    } finally { setSavingWeights(false); }
  };
  const filterModerator = (uid: string) => { setModerator(uid); setPage(1); setOpen(null); };
  const selectedName = moderator ? data?.rollups.find((r) => r.moderatorId === moderator)?.moderatorName : '';

  if (userLoading || !user) return <div className="p-6"><Skeleton className="h-28" /></div>;
  if (!canView) return <p className="p-6 text-text-muted">هذه الصفحة للمودريتورز والمشرفين.</p>;

  return (
    <div className="space-y-6 p-4 md:p-6" dir="rtl">
      <PageHeader title={<span className="flex items-center gap-2">{isAdminView ? 'جودة المحادثات' : 'جودة محادثاتي'}</span>} description={<>جودة الردود البشرية في كل القنوات، سواء العميل اشترى أو لم يشترِ. تقييم مساعد بالذكاء الاصطناعي على 5 معايير مع أدلة للمراجعة، وليس قرارًا تلقائيًا عن المرتب.</>} actions={<div className="flex flex-wrap items-center gap-2">
          {[7, 14, 30].map((d) => <Button key={d} size="sm" variant={days === d ? 'default' : 'outline'} onClick={() => { setDays(d); setPage(1); setOpen(null); }} className="min-h-[36px]">{d} يوم</Button>)}
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void load()} title="تحديث" className="min-h-[36px]"><RefreshCw className="h-4 w-4" /></Button>
        </div>} />

      {currentError && <Card className="border-danger rounded-2xl bg-surface text-text shadow-sm"><CardContent className="flex items-center gap-2 p-4 text-sm text-danger"><AlertTriangle className="h-4 w-4 shrink-0" />تعذّر تحميل البيانات: {currentError}{data && ' — الأرقام المعروضة من آخر تحميل ناجح، ولم يتم تأكيد تحديثها.'}</CardContent></Card>}
      {!data && !currentError && <div className="grid gap-4 md:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)}</div>}

      {data && <>
        <Section className="rounded-2xl p-5 shadow-sm" title={<span className="flex flex-wrap items-center gap-2">محادثات مكتملة التقييم: {data.coverage.scored} من {data.coverage.total}{data.coverage.total > 0 ? ` (${Math.round(data.coverage.scored / data.coverage.total * 100)}%)` : ''}</span>}> <CardContent className="space-y-2">
            <div className="flex flex-wrap gap-2">{REVIEW_STATUSES.map((status) => <StatusBadge key={status} variant={status === 'scored' ? 'success' : status === 'failed' ? 'danger' : 'default'} label={<>{REVIEW_STATUS_LABELS[status]}: {data.coverage[status]}</>} />)}</div>
            <p className="text-xs text-text-muted">الفترة حسب آخر نشاط للمحادثة، وتشمل العملاء الذين لم يشتروا. حالات الانتظار أو غياب الرد أو نقص البيانات لا تحصل على درجة صفر. التغطية تعدّ المحادثة مرة واحدة؛ المتوسط يعدّ مشاركة كل مودريتور متقيّمة فيها.</p>
            <p className="text-xs text-text-muted">من {formatDate(data.range.start)} إلى {formatDate(data.range.end)} · آخر تحميل {formatDate(data.generatedAt)}</p>
          </CardContent> </Section>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label={<span className="flex flex-wrap items-center gap-2">متوسط جودة الردود</span>} value={<ScoreChip total={data.overall.avg} />} footer={<div className="mt-2 text-xs text-text-muted">من كامل المشاركات المتقيّمة في الفترة، مستقل عن الشراء</div>} />
          <StatCard label={<span className="flex flex-wrap items-center gap-2">مشاركات متقيّمة</span>} value={<span>{fmtNumber(data.overall.count)}</span>} footer={<div className="text-xs text-text-muted">آخر {data.days} يوم، وليس عدد الصفوف في الصفحة</div>} />
          <StatCard label={<span className="flex flex-wrap items-center gap-2">منها اشترى العميل</span>} value={<span>{fmtNumber(data.overall.sold)}</span>} footer={<div className="text-xs text-text-muted">{data.overall.count ? `${Math.round(data.overall.sold / data.overall.count * 100)}%` : 'غير متاح'} · نتيجة تجارية منفصلة عن الجودة</div>} />
          <StatCard label={<span className="flex flex-wrap items-center gap-2">معيار يحتاج مراجعة</span>} value={<span>{data.overall.weakest ? CRITERION_LABELS_AR[data.overall.weakest] : 'غير متاح'}</span>} footer={<div className="text-xs text-text-muted">راجع الأدلة قبل اتخاذ إجراء</div>} />
        </div>

        {isAdminView && <Section className="rounded-2xl p-5 shadow-sm" title={<span className="flex flex-wrap items-center gap-2">المودريتورز</span>}> {moderator && <Button size="sm" variant="outline" onClick={() => filterModerator('')} className="min-h-[36px]">عرض الكل</Button>}<CardContent className="max-h-[70vh] overflow-x-auto rounded-2xl border border-border bg-surface shadow-sm">
            <table className="w-full text-sm">
              <thead className="text-text-muted sticky top-0 z-10 bg-muted/40"><tr className="text-right border-border transition-colors hover:bg-muted/20"><th className="px-4 py-3 text-start text-xs font-bold text-text-muted">المودريتور</th><th className="px-4 py-3 text-start text-xs font-bold text-text-muted">متقيّمة / مشاركات</th><th className="px-4 py-3 text-start text-xs font-bold text-text-muted">الجودة</th><th className="px-4 py-3 text-start text-xs font-bold text-text-muted">اشترت</th>{SCORE_CRITERIA.map((k) => <th key={k} className="whitespace-nowrap text-xs px-4 py-3 text-start font-bold text-text-muted">{CRITERION_LABELS_AR[k]}</th>)}<th className="px-4 py-3 text-start text-xs font-bold text-text-muted">الاتجاه</th></tr></thead>
              <tbody>
                {data.rollups.map((r) => <tr key={r.moderatorId} className="cursor-pointer border-t border-border transition-colors hover:bg-muted/20" onClick={() => filterModerator(r.moderatorId)}>
                  <td className="font-medium px-4 py-3 text-start border-t border-border">{r.moderatorName}</td><td className="px-4 py-3 text-start border-t border-border">{r.count} / {r.coverage.total}</td><td className="px-4 py-3 text-start border-t border-border"><ScoreChip total={r.avg} /></td><td className="px-4 py-3 text-start border-t border-border">{r.sold}</td>
                  {SCORE_CRITERIA.map((k) => <td key={k} className={cn(`px-1 text-center ${r.weakest === k ? 'font-bold text-danger' : ''}`, 'px-4 py-3 text-start border-t border-border')}>{r.criteriaAvg[k] ?? '—'}</td>)}
                  <td className="px-4 py-3 text-start border-t border-border">{r.trend === null ? '—' : r.trend >= 0 ? <span className="inline-flex items-center gap-1 text-success"><TrendingUp className="h-4 w-4" />+{r.trend}</span> : <span className="inline-flex items-center gap-1 text-danger"><TrendingDown className="h-4 w-4" />{r.trend}</span>}</td>
                </tr>)}
                {!data.rollups.length && <tr className="border-border transition-colors hover:bg-muted/20"><td colSpan={10} className="text-text-muted px-4 py-3 text-start border-t border-border">لا توجد مشاركات منسوبة لمودريتور في الفترة.</td></tr>}
              </tbody>
            </table>
          </CardContent> </Section>}

        <Section className="rounded-2xl p-5 shadow-sm" title={<span className="flex flex-wrap items-center gap-2">المحادثات ومشاركات المودريتورز{selectedName ? ` — ${selectedName}` : ''}</span>}> <p className="text-xs text-text-muted">{data.rowsTotal} سجل · صفحة {data.page} من {Math.max(1, data.totalPages)}</p><CardContent className="space-y-2">
            {data.scores.map((s) => {
              const isOpen = open === s.id;
              const total = displayReviewScore(s.status, s.total);
              return <div key={s.id} className="rounded-2xl border border-border bg-surface shadow-sm">
                <div className="flex flex-wrap items-center gap-3 px-3 py-2">
                  <button type="button" className="flex min-w-0 flex-1 flex-wrap items-center gap-3 text-right min-h-[36px]" onClick={() => setOpen(isOpen ? null : s.id)} aria-expanded={isOpen}>
                    {total === null ? <Badge variant="outline">{REVIEW_STATUS_LABELS[s.status]}</Badge> : <ScoreChip total={total} />}
                    {isAdminView && <span className="text-sm font-medium">{s.moderatorName || 'غير منسوبة'}</span>}
                    <Badge variant="outline">{REVIEW_CHANNEL_LABELS[s.channel]}</Badge>
                    {s.clientIntent && <Badge variant="outline">{intentLabel[s.clientIntent]}</Badge>}
                    <Badge variant="outline">{reviewPurchaseLabel(s.sold)}</Badge>
                    <span className="text-xs text-text-muted">{s.messageCount} رسالة{s.medianReplyMinutes !== null ? ` · وسيط الرد ${s.medianReplyMinutes} د` : ''} · آخر نشاط {formatDate(s.sourceLastMessageAt)}</span>
                    {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </button>
                  <Link href={reviewConversationHref(s.channel, s.conversationId)} className="text-xs text-primary underline-offset-2 hover:underline"><MessageSquare className="inline h-3.5 w-3.5" /> افتح المحادثة</Link>
                </div>
                {isOpen && <div className="space-y-3 border-t border-border px-3 py-3">
                  <p className="text-sm leading-relaxed">{s.summary || s.reason || REVIEW_STATUS_LABELS[s.status]}</p>
                  {s.reason && s.summary && <p className="text-xs text-text-muted">{s.reason}</p>}
                  {s.transcriptTruncated && <p className="text-xs text-warning">النص المتاح للتقييم غير كامل؛ راجع المحادثة الأصلية.</p>}
                  {s.evaluatedAt > 0 && <p className="text-xs text-text-muted">وقت المراجعة {formatDate(s.evaluatedAt)}</p>}
                  {total !== null && s.criteria && <div className="grid gap-2 md:grid-cols-2">{SCORE_CRITERIA.map((k) => {
                    const c = s.criteria?.[k];
                    const valid = c && c.applicable !== false && typeof c.score === 'number' && Number.isFinite(c.score) && c.score >= 0 && c.score <= 20;
                    return <div key={k} className="rounded-md bg-muted/40 p-2"><div className="flex items-center justify-between"><span className="text-sm font-semibold">{CRITERION_LABELS_AR[k]}</span><span className="text-sm font-bold">{valid ? `${c.score}/20` : c?.applicable === false ? 'لا ينطبق' : 'غير متاح'}</span></div>{c && <p className="mt-1 text-xs text-text-muted">{c.note}</p>}{valid && c.evidence && c.evidence !== '—' && <blockquote className="mt-1 border-s-2 border-primary/60 ps-3 py-1 text-xs text-text italic bg-muted/30 rounded-e-md">«{c.evidence}»</blockquote>}</div>;
                  })}</div>}
                </div>}
              </div>;
            })}
            {!data.scores.length && <p className="py-6 text-center text-sm text-text-muted">لا توجد محادثات في الفترة المحددة.</p>}
            <div className="flex items-center justify-center gap-3 pt-3"><Button variant="outline" size="sm" disabled={loading || data.page <= 1} onClick={() => { setPage(data.page - 1); setOpen(null); }} className="min-h-[36px]">السابق</Button><span className="text-sm">{data.page} / {Math.max(1, data.totalPages)}</span><Button variant="outline" size="sm" disabled={loading || !data.hasMore} onClick={() => { setPage(data.page + 1); setOpen(null); }} className="min-h-[36px]">التالي</Button></div>
          </CardContent> </Section>
      </>}

      {canEditWeights && data && weights && <Section className="rounded-2xl p-5 shadow-sm" title={<span className="flex flex-wrap items-center gap-2">أوزان المعايير</span>}> <CardContent className="space-y-3">
          <p className="text-xs text-text-muted">درجة الجودة من المعايير الخمسة فقط، ولا يزيدها الشراء. وزن النتيجة يخص المجموع التجاري المنفصل ولا يدخل في متوسط الجودة المعروض. تغييرات الأوزان تطبق على التقييمات الجديدة.</p>
          <div className="grid gap-3 md:grid-cols-3">{([...SCORE_CRITERIA, 'outcome'] as const).map((k) => <label key={k} className="flex items-center justify-between gap-2 text-sm"><span>{k === 'outcome' ? 'النتيجة التجارية (اشترى)' : CRITERION_LABELS_AR[k]}</span><Input type="number" step="0.25" min={0} max={10} className="w-24" value={weights[k]} onChange={(e) => setWeights({ ...weights, [k]: Number(e.target.value) })} /></label>)}</div>
          <Button size="sm" onClick={() => void saveWeights()} disabled={savingWeights} className="min-h-[36px]"><Save className="ml-1 h-4 w-4" /> حفظ</Button>
        </CardContent> </Section>}
    </div>
  );
}
