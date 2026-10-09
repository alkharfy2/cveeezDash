'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { MessageSquare, Wallet, Clock, Users, Bot, ArrowLeft } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, Section, StatCard, MoneyText, DurationText } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import type { TodayPayload } from '@/lib/kpi/today-aggregations';

const unavailable = 'مش متاح دلوقتي';
const panel = 'rounded-2xl p-5 shadow-sm border-slate-100 dark:border-slate-800';
export function TodayDashboard({ uid }: { uid: string }) {
  const [data, setData] = useState<TodayPayload | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setError(false);
    async function load() {
      try {
        const response = await apiFetch('/api/today', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('today');
        const payload: TodayPayload = await response.json();
        if (!controller.signal.aborted) { setData(payload); setError(false); }
      } catch { if (!controller.signal.aborted) setError(true); }
    }
    void load();
    const interval = setInterval(() => void load(), 60000);
    return () => { controller.abort(); clearInterval(interval); };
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
        <StatCard variant="violet" label="محادثات مستنية ردّ (آخر 24 ساعة)" value={failed('waiting') ? unavailable : data.waiting} icon={<MessageSquare className="h-5 w-5" />} footer={<>أقدم انتظار {failed('oldest') ? unavailable : <DurationText seconds={data.oldestWaitSec} />}</>} />
        <StatCard variant="emerald" label="محصّل النهارده" value={failed('money') ? unavailable : data.collectedToday == null ? '—' : data.collectedToday.toLocaleString('en-US') + ' ج'} icon={<Wallet className="h-5 w-5" />} />
        <StatCard variant="orange" label="متوسط أول رد" value={failed('daily') ? unavailable : data.firstReplyMeanSec == null ? '—' : Math.floor(data.firstReplyMeanSec / 60) + ':' + String(Math.round(data.firstReplyMeanSec) % 60).padStart(2, '0')} icon={<Clock className="h-5 w-5" />} />
        <StatCard variant="yellow" label={team ? 'مودريتورز أونلاين' : 'باقي في الدورة'} value={team ? failed('online') ? unavailable : data.online ?? '—' : data.cycle.daysLeft + ' يوم'} icon={<Users className="h-5 w-5" />} />
      </div>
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
          {team && <Section title="مستنية مع الذكاء الاصطناعي" className={panel}><div className="flex items-center justify-between"><p className="text-3xl font-bold">{failed('aiWaiting') ? unavailable : data.aiWaiting ?? '—'}</p><Bot className="text-primary" /></div><Link href="/dashboard/whatsapp" className="text-sm text-primary">افتح الإنبوكس <ArrowLeft className="inline h-4 w-4" /></Link></Section>}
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
          {team ? data.decisions.map(item => <div key={item.href} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-900"><span className="text-sm font-bold">{item.label} <bdi className="ms-2 text-primary">{item.availability?.available === false ? unavailable : item.count}</bdi></span><Button asChild variant="outline" size="sm"><Link href={item.href}>مراجعة</Link></Button></div>) : <div className="flex flex-wrap gap-3"><Button asChild><Link href="/dashboard/create-task">سجّل بيع</Link></Button><Button asChild variant="outline"><Link href="/dashboard/pr">سجّل تواصل</Link></Button></div>}
          {team && !data.decisions.length && <p className="text-sm text-text-muted">لا توجد قرارات متاحة لحسابك</p>}
        </Section>
        <Section title="الدورة الحالية" className={panel + ' flex flex-col justify-center'}>
          <div className="flex justify-between gap-4"><div><p className="text-sm text-text-muted">{team ? 'تحصيل الفريق' : 'تحصيلي'}</p><p className="text-3xl font-bold">{failed('money') ? unavailable : <MoneyText amount={data.cycle.collected} />}</p></div><div><p className="text-sm text-text-muted">هدف الفريق</p><p className="text-xl font-bold"><MoneyText amount={data.cycle.target} /></p></div></div>
          {team && <><Progress value={data.cycle.progress ?? 0} className="h-4 bg-muted [&>div]:bg-success" aria-label="تحصيل الفريق من الهدف" /><div className="flex justify-between text-sm"><span>{failed('money') ? unavailable : data.cycle.progress == null ? '—' : Math.round(data.cycle.progress) + '%'} من الهدف</span><span className="rounded-full bg-orange-50 px-3 py-1 text-orange-600 dark:bg-orange-900/20">باقي {data.cycle.daysLeft} يوم</span></div></>}
          {!team && <p className="text-sm text-text-muted">باقي {data.cycle.daysLeft} يوم</p>}
        </Section>
      </div>
      {data.incomplete && <p role="status" className="text-sm text-text-muted">بعض الأرقام غير متاحة لأن مصادر الملخص تجاوزت حد القراءة. النشاط المعروض قد يكون جزئيًا؛ التفاصيل الكاملة في لوحة التحكم أدناه.</p>}
      <p className="text-xs text-text-muted">آخر تحديث: <bdi>{new Date(data.generatedAt).toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo' })}</bdi></p>
    </>}
  </div>;
}