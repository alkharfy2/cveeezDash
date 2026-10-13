'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { MessageSquare, Wallet, Clock, Users, Bot, ArrowLeft } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, Section, StatCard, MoneyText, DurationText, DataTable, fmtNumber } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { feminineOrdinal, type TodayPayload, type TodayMetrics, type TodayStripRow } from '@/lib/kpi/today-aggregations';

const unavailable = 'مش متاح دلوقتي';
const panel = 'rounded-2xl p-5 shadow-sm border-slate-100 dark:border-slate-800';
const presenceLabels = { absent: 'غايب من الشيفت', idle: 'خامل', away: 'بعيد', online: 'أونلاين' };
const presenceTone = { absent: 'text-danger', idle: 'text-warning', away: 'text-warning', online: 'text-success' };
const presenceDot = { absent: 'bg-danger', idle: 'bg-warning', away: 'bg-warning', online: 'bg-success' };
function LateFlag({ minutes }: { minutes: number }) {
  return minutes > 0 ? <span className="text-warning">متأخرة {fmtNumber(minutes)} دقيقة</span> : <span className="text-text-muted">—</span>;
}
function TodayNumbers({ metrics }: { metrics: TodayMetrics }) {
  return <dl className="grid grid-cols-2 gap-3 text-sm tabular-nums">
    <div><dt className="text-text-muted">أول رد</dt><dd><DurationText seconds={metrics.firstReplyMeanSec} compact /></dd></div>
    <div><dt className="text-text-muted">عملاء النهارده</dt><dd>{fmtNumber(metrics.customers)}</dd></div>
    <div><dt className="text-text-muted">الدقايق النشطة</dt><dd>{fmtNumber(metrics.activeMinutes)} دقيقة</dd></div>
    <div><dt className="text-text-muted">التأخير</dt><dd><LateFlag minutes={metrics.lateStartMinutes} /></dd></div>
  </dl>;
}
export function TodayDashboard({ uid }: { uid: string }) {
  const [data, setData] = useState<TodayPayload | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let loadedAt = 0;
    setData(null); setError(false);
    async function load() {
      loadedAt = Date.now();
      try {
        const response = await apiFetch('/api/today', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('today');
        const payload: TodayPayload = await response.json();
        if (!controller.signal.aborted) { setData(payload); setError(false); }
      } catch { if (!controller.signal.aborted) setError(true); }
    }
    void load();
    // Every refresh costs server-side Firestore reads, and a home tab left open in the background
    // kept refreshing all day. Poll only while visible; coming back refreshes if a minute has passed.
    const interval = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 60000);
    const onVisible = () => { if (document.visibilityState === 'visible' && Date.now() - loadedAt >= 60000) void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { controller.abort(); clearInterval(interval); document.removeEventListener('visibilitychange', onVisible); };
  }, [uid, retry]);
  const failed = (source: string) => data?.sources?.[source]?.available === false;
  const team = data?.scope === 'team';
  const max = Math.max(1, ...(data?.heatmap.flatMap(d => d.hours) ?? []));
  return <div dir="rtl" className="space-y-6 tabular-nums" data-ds-redesign>
    <PageHeader title="اليوم" description={data?.scope === 'personal' ? 'أدائي — ملخص اليوم والدورة الحالية' : 'دلوقتي • النهارده • الدورة الحالية'} />
    {error && <div role="alert" className="flex items-center justify-between rounded-xl border p-4"><span>تعذر تحميل ملخص اليوم</span><Button variant="outline" onClick={() => setRetry(v => v + 1)}>حاول تاني</Button></div>}
    {!data && !error && <p role="status">جاري تحميل ملخص اليوم…</p>}
    {data && <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 md:gap-6">
        <StatCard variant="violet" label="محادثات مستنية ردّ (آخر 24 ساعة)" value={failed('waiting') ? unavailable : data.waiting} icon={<MessageSquare className="h-5 w-5" />} footer={<><div>أقدم انتظار {failed('oldest') ? unavailable : <DurationText seconds={data.oldestWaitSec} />}</div><div>مستنية أكتر من 24 ساعة: {failed('olderWaiting') ? unavailable : fmtNumber(data.olderWaiting)}</div>{team && <div>مش متوزعة: {failed('unassigned') ? unavailable : fmtNumber(data.unassigned ?? 0)}</div>}</>} />
        <StatCard variant="emerald" label="محصّل النهارده" value={failed('money') ? unavailable : data.collectedToday == null ? '—' : data.collectedToday.toLocaleString('en-US') + ' ج'} icon={<Wallet className="h-5 w-5" />} />
        <StatCard variant="orange" label="متوسط أول رد" value={failed('daily') ? unavailable : data.firstReplyMeanSec == null ? '—' : Math.floor(data.firstReplyMeanSec / 60) + ':' + String(Math.round(data.firstReplyMeanSec) % 60).padStart(2, '0')} icon={<Clock className="h-5 w-5" />} />
        <StatCard variant="yellow" label={team ? 'مودريتورز أونلاين' : 'باقي في الدورة'} value={team ? failed('people') ? unavailable : data.online ?? '—' : data.cycle.daysLeft + ' يوم'} icon={<Users className="h-5 w-5" />} />
      </div>
      {team && data.team && <>
        <Section title="دلوقتي" className={panel}>
          {failed('people') ? <p>{unavailable}</p> : <div className="flex flex-wrap gap-2">
            {data.team.people.map(person => <span key={person.uid} className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 text-sm text-text">
              <span aria-hidden="true" className={'h-2 w-2 shrink-0 rounded-full ' + presenceDot[person.status]} />
              {person.name} <span className={'text-xs ' + presenceTone[person.status]}>{presenceLabels[person.status]}</span>
            </span>)}
            {!data.team.people.length && <p className="text-sm text-text-muted">مفيش مودريتورز على الشيفت أو متصلين دلوقتي</p>}
          </div>}
          <Link href="/dashboard/moderators-live" className="text-sm text-primary">لوحة المودريتورز <ArrowLeft className="inline h-4 w-4" /></Link>
        </Section>
        <Section title="النهارده" className={panel}>
          <div className="flex flex-wrap justify-between gap-3 text-sm"><span>محصّل النهارده: {failed('money') ? unavailable : <MoneyText amount={data.collectedToday} />}</span><span className="text-text-muted">هدف اليوم: {data.team.todayTarget == null ? 'النهارده إجازة' : <MoneyText amount={Math.round(data.team.todayTarget)} />}</span></div>
          <Progress value={data.team.todayProgress ?? 0} className="h-3 bg-muted [&>div]:bg-success" aria-label="تحصيل النهارده من هدف اليوم" />
          {failed('strip') ? <p>{unavailable}</p> : <div className="[&_td]:!px-3 [&_td]:!py-2 [&_th]:!px-3 [&_th]:!py-2"><DataTable<TodayStripRow>
            data={data.team.strip} rowKey={row => row.uid}
            columns={[
              { header: 'المودريتور', cell: row => <span className="font-medium">{row.name}</span> },
              { header: 'أول رد', cell: row => <DurationText seconds={row.firstReplyMeanSec} compact /> },
              { header: 'عملاء النهارده', cell: row => fmtNumber(row.customers) },
              { header: 'مبيعات النهارده', cell: row => <MoneyText amount={row.sales} /> },
              { header: 'الدقايق النشطة', cell: row => fmtNumber(row.activeMinutes) },
              { header: 'التأخير', cell: row => <LateFlag minutes={row.lateStartMinutes} /> },
            ]}
            mobileCardFallback={row => <article className="space-y-3 rounded-xl border border-border bg-surface p-4"><h3 className="font-semibold">{row.name}</h3><TodayNumbers metrics={row} /><p className="text-sm">مبيعات النهارده: <MoneyText amount={row.sales} /></p></article>}
          /></div>}
        </Section>
      </>}
      {!team && data.personal && <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Section title="النهارده" className={panel}>
          {failed('ownToday') ? <p>{unavailable}</p> : <TodayNumbers metrics={data.personal.today} />}
          <p className="text-sm">ترتيبي: {failed('rank') ? unavailable : data.personal.rank
            ? <>{feminineOrdinal(data.personal.rank.rank)} من <bdi>{fmtNumber(data.personal.rank.total)}</bdi></> : '—'}</p>
        </Section>
        <Section title="اللي مستنيكي" className={panel}>
          <div className="flex justify-between gap-3 text-sm"><Link href="/dashboard/whatsapp" className="text-primary">محادثات مستنية رد</Link><bdi>{failed('waiting') ? unavailable : fmtNumber(data.waiting)}</bdi></div>
          <div className="flex justify-between gap-3 text-sm"><Link href="/dashboard/my-tasks" className="text-primary">مهام مفتوحة مستحقة لحد آخر النهارده</Link><bdi>{failed('openTasks') ? unavailable : fmtNumber(data.personal.openTasks)}</bdi></div>
          <div className="flex justify-between gap-3 text-sm"><Link href="/dashboard/attendance/swaps" className="text-primary">طلبات تبديل مستنية ردّك</Link><bdi>{failed('pendingSwaps') ? unavailable : fmtNumber(data.personal.pendingSwaps)}</bdi></div>
        </Section>
      </div>}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Section title="نشاط آخر 7 أيام" className={panel + ' lg:col-span-2'}>
          <p className="text-xs text-text-muted">دقائق النشاط حسب الساعة • توقيت القاهرة</p>
          {failed('daily') ? <p>{unavailable}</p> : <><div className="overflow-x-auto"><div className="min-w-[580px] space-y-2" dir="ltr">
            <div className="grid grid-cols-[80px_repeat(24,minmax(0,1fr))] gap-1 text-center text-[10px] text-text-muted"><span />{Array.from({ length: 24 }, (_, h) => <span key={h}>{h % 3 === 0 ? h : ''}</span>)}</div>
            {data.heatmap.map(row => <div key={row.ymd} className="grid grid-cols-[80px_repeat(24,minmax(0,1fr))] items-center gap-1"><span className="text-xs text-text-muted">{row.ymd.slice(5)}</span>{row.hours.map((v, h) => <span key={h} className={'h-5 rounded-sm ' + (v === 0 ? 'bg-slate-100 dark:bg-slate-800' : v / max < .25 ? 'bg-violet-200 dark:bg-violet-900' : v / max < .5 ? 'bg-violet-300' : v / max < .75 ? 'bg-violet-400' : 'bg-violet-600')} title={row.ymd + ' ' + h + ':00 — ' + Math.round(v) + ' دقيقة'} aria-label={row.ymd + ' الساعة ' + h + ': ' + Math.round(v) + ' دقيقة'} />)}</div>)}
          </div></div>
          <div className="flex justify-end gap-1 text-xs text-text-muted">أقل <span className="h-3 w-3 rounded bg-violet-200" /><span className="h-3 w-3 rounded bg-violet-400" /><span className="h-3 w-3 rounded bg-violet-600" /> أكثر</div></>}
        </Section>
        <div className="flex flex-col gap-6">
          {team && <Section title="مستنية مع الذكاء الاصطناعي" className={panel}><div className="flex items-center justify-between"><p className="text-3xl font-bold">{failed('aiWaiting') ? unavailable : data.aiWaiting == null ? '—' : fmtNumber(data.aiWaiting)}</p><Bot className="text-primary" /></div><Link href="/dashboard/whatsapp" className="text-sm text-primary">افتح الإنبوكس <ArrowLeft className="inline h-4 w-4" /></Link></Section>}
          <Section title="مؤشر الأداء" className={panel + ' flex-1'}>
            {failed('scores') ? <p>{unavailable}</p> : <svg viewBox="0 0 100 60" className="mx-auto mt-6 w-56 max-w-full" role="img" aria-label={'مؤشر الأداء: ' + (data.cycle.score ?? 'غير متاح')}>
              <path d="M10 50 A40 40 0 0 1 90 50" fill="none" className="stroke-slate-100 dark:stroke-slate-800" strokeWidth="8" strokeLinecap="round" />
              {data.cycle.score != null && <path d="M10 50 A40 40 0 0 1 90 50" fill="none" className="stroke-primary transition-[stroke-dashoffset] duration-1000" strokeWidth="8" strokeLinecap="round" strokeDasharray="125.6" strokeDashoffset={125.6 * (1 - Math.max(0, Math.min(100, data.cycle.score)) / 100)} />}
              <text x="50" y="45" textAnchor="middle" fontSize="20" fontWeight="bold" fill="currentColor">{data.cycle.score == null ? '—' : Math.round(data.cycle.score)}</text>
              <text x="50" y="59" textAnchor="middle" fontSize="6" fill="currentColor">آخر كشف للدورة</text>
            </svg>}
          </Section>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Section title={team ? 'محتاج قرارك' : 'خطوات سريعة'} className={panel}>
          {team ? data.decisions.map(item => <div key={item.href + item.label} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-900"><span className="text-sm font-bold">{item.label} <bdi className="ms-2 text-primary">{item.availability?.available === false ? unavailable : fmtNumber(item.count)}</bdi></span><Button asChild variant="outline" size="sm"><Link href={item.href}>مراجعة</Link></Button></div>) : <div className="flex flex-wrap gap-3"><Button asChild><Link href="/dashboard/create-task">سجّل بيع</Link></Button><Button asChild variant="outline"><Link href="/dashboard/pr">سجّل تواصل</Link></Button></div>}
          {team && !data.decisions.length && <p className="text-sm text-text-muted">لا توجد قرارات متاحة لحسابك</p>}
        </Section>
        <Section title="الدورة الحالية" className={panel + ' flex flex-col justify-center'}>
          <div className="flex justify-between gap-4"><div><p className="text-sm text-text-muted">{team ? 'تحصيل الفريق' : 'تحصيلي'}</p><p className="text-3xl font-bold">{failed('money') ? unavailable : <MoneyText amount={data.cycle.collected} />}</p></div><div><p className="text-sm text-text-muted">هدف الفريق</p><p className="text-xl font-bold"><MoneyText amount={data.cycle.target} /></p></div></div>
          {team && <><Progress value={data.cycle.progress ?? 0} className="h-4 bg-muted [&>div]:bg-success" aria-label="تحصيل الفريق من الهدف" /><div className="flex justify-between text-sm"><span>{failed('money') ? unavailable : data.cycle.progress == null ? '—' : Math.round(data.cycle.progress) + '%'} من الهدف</span><span className="rounded-full bg-orange-50 px-3 py-1 text-orange-600 dark:bg-orange-900/20">باقي {data.cycle.daysLeft} يوم</span></div></>}
          {!team && <p className="text-sm text-text-muted">باقي {data.cycle.daysLeft} يوم</p>}
          <p className="text-sm text-text-muted">توقع تحصيل الدورة: {failed('money') ? unavailable : <MoneyText amount={data.cycle.forecast} />}</p>
          {team && data.team && <div className="space-y-2 border-t border-border pt-3">
            <h3 className="text-sm font-semibold">ترتيب المودريتورز</h3>
            {failed('ranking') ? <p>{unavailable}</p> : <ol className="space-y-2 text-sm">
              {data.team.ranking.map(row => <li key={row.uid} className="flex items-center justify-between gap-3"><span><bdi className="me-2 text-text-muted">{row.rank == null ? '—' : fmtNumber(row.rank)}</bdi>{row.name}</span><bdi>{row.score == null ? '—' : fmtNumber(row.score, 1)}</bdi></li>)}
              {!data.team.ranking.length && <li className="text-text-muted">لا توجد كشوف للدورة</li>}
            </ol>}
          </div>}
        </Section>
      </div>
      {data.incomplete && <p role="status" className="text-sm text-text-muted">بعض الأرقام غير متاحة لأن مصادر الملخص تجاوزت حد القراءة. النشاط المعروض قد يكون جزئيًا؛ التفاصيل الكاملة في لوحة التحكم أدناه.</p>}
      <p className="text-xs text-text-muted">آخر تحديث: <bdi>{new Date(data.generatedAt).toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo' })}</bdi></p>
    </>}
  </div>;
}