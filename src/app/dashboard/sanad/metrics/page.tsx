'use client';

// Arabic-only internal view. All data comes from the admin metrics API (counts only).
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api-client';
import type { SanadMetricsView } from '@/lib/sanad/metrics/view';

const pct = (v: number | null) => v == null ? '—' : `${Math.round(v * 100)}%`;
const num = (v: number | null, digits = 1) => v == null ? '—' : v.toFixed(digits);
const apiLabels: Record<string, string> = { llm: 'الذكاء الاصطناعي', jsearch: 'بحث الوظايف JSearch', serpapi: 'SerpApi', apify: 'Apify' };
const kindLabels: Record<string, string> = { sanad_reply: 'ردود سند', sanad_proactive: 'رسايل سند المبادرة', ai_reply: 'ردود الذكاء الاصطناعي للمبيعات',
  campaign: 'الحملات', follow_up: 'المتابعات' };
const taskLabels: Record<string, string> = { 'sanad.sales-answer': 'الرد على أسئلة العملاء', 'sanad.cv-extract': 'قراية بيانات العميل', 'sanad.cv-correct': 'تعديلات البطاقة', 'sanad.receipt-read': 'قراية إيصالات التحويل', 'sanad-parse': 'قراية إعلانات الوظايف',
  'sanad-telegram-ocr': 'قراية صور تليجرام', 'sanad.cv-model': 'تفصيل الـCV على الوظيفة', 'sanad.cv-translate': 'ترجمة الـCV', 'sanad.cv-translate-repair': 'تصحيح الترجمة', 'sanad.cv-translation-fidelity': 'مراجعة الترجمة',
  'sanad.master-extract': 'قراية الـCV الأساسي', 'sanad.master-correct': 'تعديلات الـCV الأساسي', 'sanad.master-polish': 'صياغة الـCV الأساسي', 'sanad.master-polish-repair': 'تصحيح الصياغة', 'sanad.voice': 'فويسات المشتركين', 'sanad.voice-free': 'فويسات قبل الاشتراك' };
const rejectionLabels: Record<string, string> = { invalid_output: 'رد مش مفهوم من الموديل', form: 'صياغة مكسورة أو طويلة', contact: 'رقم أو إيميل أو لينك', number: 'رقم مش من عندنا', site_or_secret: 'موقع أو بيانات سرية',
  field_closed: 'قال إن مجال مفتوح مش متاح', competitor: 'ترشيح منافس', payment_method: 'طريقة دفع', money_back: 'وعد برجوع الفلوس', not_ours: 'خصم أو استعجال أو ادعاء', price: 'سعر غلط', after_work: 'دفع بعد الشغل', privacy: 'وعد خصوصية غلط',
  staff_only: 'كلام الفريق بس يقوله', promise: 'وعد بوظيفة أو مرتب', free: 'مجاني وهو مش مجاني', jobs_a_day: 'عدد وظايف غلط' };
const providerLabels: Record<string, string> = { anthropic: 'Claude', 'gemini-paid': 'Gemini' };
function PartialNote({ truncated }: { truncated: boolean }) {
  return truncated ? <p className="text-xs text-muted-foreground">النتيجة ناقصة</p> : null;
}
function Stat({ title, value, sub, tone, truncated = false }: { title: string; value: string; sub?: string; tone?: 'bad' | 'ok'; truncated?: boolean }) {
  return <Card><CardContent className="space-y-1 p-4">
    <p className="text-sm text-muted-foreground">{title}</p>
    <p className={`text-2xl font-semibold ${tone === 'bad' ? 'text-destructive' : ''}`} dir="ltr">{value}</p>
    {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    <PartialNote truncated={truncated} />
  </CardContent></Card>;
}
const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;
const amount = (api: string, v: number) => api === 'llm' ? usd(v) : String(v);

const SHARES = [[0, 'مقفول'], [0.5, 'نص العملاء الجداد'], [1, 'كل العملاء الجداد']] as const;
/** The switches of the guided chat (#171) and of the reading by AI (#176). They count for new customers: whoever started keeps the style they started with. */
function ChatSettings() {
  const [config, setConfig] = useState<{ share: number; reads: boolean } | null>(null), [state, setState] = useState<'idle' | 'busy' | 'saved' | 'error'>('busy');
  const call = useCallback(async (init?: { method: 'POST'; body: string }) => {
    setState('busy');
    try {
      const response = await apiFetch('/api/sanad/chat', { cache: 'no-store', ...init, ...(init ? { headers: { 'Content-Type': 'application/json' } } : {}) });
      if (!response.ok) throw new Error();
      setConfig((await response.json()).config); setState(init ? 'saved' : 'idle');
    } catch { setState('error'); }
  }, []);
  useEffect(() => { void call(); }, [call]);
  return <div className="space-y-2">
    <p>مين يمشي على الأسلوب الجديد؟</p>
    <div className="flex flex-wrap gap-2" role="group" aria-label="نسبة الأسلوب الجديد">
      {SHARES.map(([value, label]) => <Button key={value} size="sm" variant={config?.share === value ? 'default' : 'outline'} aria-pressed={config?.share === value} disabled={state === 'busy'}
        onClick={() => void call({ method: 'POST', body: JSON.stringify({ share: value }) })}>{label}</Button>)}
    </div>
    <p>الذكاء الاصطناعي يقرا رسايل العملاء ويفهمها؟</p>
    <div className="flex flex-wrap gap-2" role="group" aria-label="قراية الرسايل بالذكاء الاصطناعي">
      {([[false, 'مقفول'], [true, 'شغال']] as const).map(([value, label]) => <Button key={label} size="sm" variant={config?.reads === value ? 'default' : 'outline'} aria-pressed={config?.reads === value} disabled={state === 'busy'}
        onClick={() => void call({ method: 'POST', body: JSON.stringify({ reads: value }) })}>{label}</Button>)}
    </div>
    <p className="text-xs text-muted-foreground">لما يتفتح بيبدأ مع العملاء الجداد من أول رسالة. لما يتقفل بيقف عند الكل فورًا.</p>
    <p role="status" className={`text-xs ${state === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{state === 'error' ? 'التغيير ماتحفظش. حاول تاني.'
      : state === 'saved' ? 'اتحفظ ✅ هيمشي على أي عميل جديد من دلوقتي.' : 'التغيير بيمشي على العملاء الجداد بس. اللي بدأ بأسلوب بيكمّل عليه.'}</p>
  </div>;
}

export default function SanadMetricsPage() {
  const [data, setData] = useState<SanadMetricsView | null>(null), [scope, setScope] = useState<'live' | 'test'>('live');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const load = useCallback(async (s: 'live' | 'test') => {
    setBusy(true); setError('');
    try {
      const response = await apiFetch(`/api/sanad/metrics?scope=${s}`, { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setData(body);
    } catch (e) { setError(e instanceof Error && e.message === 'forbidden' ? 'الصفحة دي للأدمن بس.' : 'تعذر التحميل. حاول تاني.'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(scope); }, [load, scope]);
  const latest = data?.o1.days.find(d => d.subscribers > 0);
  return <div dir="rtl" className="mx-auto w-full min-w-0 max-w-[1500px] space-y-5 [overflow-wrap:anywhere]">
    <PageHeader title="أرقام سند" description="أهداف التجربة ومؤشرات الأمان. «مش معروف» معروض لوحده ومش محسوب نجاح ولا فشل." />
    <nav className="flex flex-wrap items-center gap-4 text-sm text-primary underline">
      <Link href="/dashboard/sanad/daily">متابعة اليوم</Link><Link href="/dashboard/sanad/safety">أمان سند</Link>
      <Link href="/dashboard/sanad/review">مراجعة الجودة</Link><Link href="/dashboard/sanad/supply">الوظائف المتاحة</Link>
      <span className="no-underline text-foreground">
        <Button variant={scope === 'live' ? 'default' : 'outline'} size="sm" onClick={() => setScope('live')}>العملاء</Button>{' '}
        <Button variant={scope === 'test' ? 'default' : 'outline'} size="sm" onClick={() => setScope('test')}>اختبارات الفريق</Button>
      </span>
    </nav>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {busy && <p role="status">جاري التحميل…</p>}
    {data && <>
      {(data.killCriteria.supplyBelowSeats || data.killCriteria.earlySignalBelow4pct) && <div role="alert" className="space-y-1 rounded-lg border border-destructive p-4">
        <p className="font-semibold text-destructive">معيار إيقاف من البريف اتحقق</p>
        {data.killCriteria.supplyBelowSeats && <p>الوظايف المناسبة أقل من 3 لكل مشترك في اليوم لمدة أسبوع: قلّل المقاعد أو مدّد أيام الباقة. متقللش حد المطابقة.</p>}
        {data.killCriteria.earlySignalBelow4pct && <p>الردود أو المكالمات أقل من 4% من الإيميلات عند يوم 14: وقّف التقديم التلقائي وراجع السير والاستهداف.</p>}
      </div>}
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4">
        <Stat title="مشتركين نشطين" value={String(data.subscribers.active)} sub={`من ${data.subscribers.total} اشتركوا قبل كده`} truncated={data.subscribers.truncated} />
        <Stat title="وظايف لكل مشترك (آخر يوم شغل)" value={num(latest?.perSubscriber ?? null)} sub={`الهدف 3 · منها إيميل ${num(latest?.emailPerSubscriber ?? null)}`}
          tone={latest && (latest.perSubscriber ?? 0) < 3 ? 'bad' : 'ok'} truncated={data.o1.truncated} />
        <Stat title="مكالمة أو انترفيو عند يوم 30" value={pct(data.o2.rate)} sub={`الهدف 40% · ${data.o2.interviewReported} من ${data.o2.denominator} · ${data.o2.unknown} مش معروف`} truncated={data.o2.truncated} />
        <Stat title="تجديد عند يوم 30" value={pct(data.o3.rate)} sub={`الهدف 30% · ${data.o3.renewed} من ${data.o3.denominator} · اللي اشتغلوا مش متسجلين`} truncated={data.o3.truncated} />
        <Stat title="تكلفة الذكاء الاصطناعي لكل مشترك (الشهر)" value={data.o6.llmUsdPerSubscriber == null ? '—' : `$${data.o6.llmUsdPerSubscriber.toFixed(2)}`} sub={scope === 'live' ? 'وقت المودريتور: مش متسجل' : 'بيتحسب للعملاء بس'} truncated={data.o6.truncated} />
        <Stat title="مستني مراجعة جودة" value={String(data.ops.reviewWaiting)} sub={`${data.ops.oldestReviewMs ? `${data.ops.oldestApprox ? 'من آخر 200: ' : ''}أقدم واحد من ${Math.round((data.asOfMs - data.ops.oldestReviewMs) / 3_600_000)} ساعة · ` : ''}العملاء والاختبارات مع بعض`} truncated={data.ops.truncated} />
        <Stat title="عملاء موقوفين" value={String(data.ops.killedCustomers)} sub="العملاء والاختبارات مع بعض" />
        <Stat title={`رقم 99 النهارده`} value={`${data.number.count}/${data.number.cap}`} sub={data.number.haltedUntilMs && data.number.haltedUntilMs > data.asOfMs ? 'الرقم متوقف بعد أخطاء إرسال' : 'من غير توقف'}
          tone={data.number.haltedUntilMs && data.number.haltedUntilMs > data.asOfMs ? 'bad' : 'ok'} />
      </div>
      <div className="grid grid-cols-1 gap-4 min-[1000px]:grid-cols-2">
        <Card><CardHeader><CardTitle>الوظايف المتوزعة آخر 5 أيام شغل</CardTitle></CardHeader><CardContent>
          <PartialNote truncated={data.o1.truncated} />
          <table className="w-full text-sm [&_td]:px-2 [&_td]:py-1 [&_th]:px-2"><thead><tr className="text-muted-foreground"><th className="text-start">اليوم</th><th className="text-start">مشتركين</th>
            <th className="text-start">إيميل</th><th className="text-start">ملف تقديم</th><th className="text-start">لكل مشترك</th></tr></thead>
            <tbody>{data.o1.days.map(d => <tr key={d.ymd} className="border-t"><td><span dir="ltr">{d.ymd}</span></td><td>{d.subscribers}</td><td>{d.email}</td><td>{d.kit}</td>
              <td className={(d.perSubscriber ?? 0) < 3 && d.subscribers ? 'text-destructive' : ''}>{num(d.perSubscriber)}</td></tr>)}</tbody></table>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>الإشارة المبكرة: ردود على الإيميلات عند يوم 14</CardTitle></CardHeader><CardContent className="space-y-2">
          <PartialNote truncated={data.o4.truncated} />
          {data.o4.cohorts.length ? <table className="w-full text-sm [&_td]:px-2 [&_td]:py-1 [&_th]:px-2"><thead><tr className="text-muted-foreground"><th className="text-start">أسبوع التفعيل</th>
            <th className="text-start">عملاء</th><th className="text-start">إيميلات</th><th className="text-start">ردود</th><th className="text-start">النسبة</th></tr></thead>
            <tbody>{data.o4.cohorts.map(c => <tr key={c.week} className="border-t"><td><span dir="ltr">{c.week}</span></td><td>{c.customers}</td><td>{c.sends}</td><td>{c.replied}</td>
              <td>{c.open ? 'لسه' : c.ownerReview ? 'أقل من 20 إيميل: يراجعها المالك' : <span className={c.belowTarget ? 'text-destructive' : ''}>{pct(c.rate)}</span>}</td></tr>)}</tbody></table>
            : <p>مفيش مجموعات تفعيل لسه.</p>}
          <p className="text-xs text-muted-foreground">إيميل من غير رد متسجل لحد يوم 14 بيتحسب «مفيش رد». الهدف 4%.</p>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>الصرف مقابل الحد (الفترة الحالية)</CardTitle></CardHeader><CardContent className="space-y-2">
          <p className="text-xs text-muted-foreground">الصرف واحد للعملاء والاختبارات، والاتنين بيتحسبوا من نفس الحد.</p>
          {data.spend.map(s => <div key={s.api} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm">
            <span>{apiLabels[s.api] ?? s.api}</span>
            <span dir="ltr">{amount(s.api, s.spent + s.reserved)} / {amount(s.api, s.total)}</span>
            <span className="text-muted-foreground">المعاينات المجانية {amount(s.api, s.freeUsed)} / {amount(s.api, s.freePool)}</span>
            {s.alert && <Badge variant="destructive">عدّى {s.alert}%</Badge>}
          </div>)}
          {data.spend.filter(s => s.api === 'llm' && s.tasks.length > 0).map(s => <div key="tasks" className="space-y-1 pt-2 text-sm">
            <p className="font-medium">صرف الذكاء الاصطناعي حسب المهمة</p>
            {s.tasks.slice(0, 8).map(t => <p key={t.task} className="flex justify-between gap-2"><span>{taskLabels[t.task] ?? t.task}</span>
              <span className="text-muted-foreground"><span dir="ltr">${(t.spent / 1_000_000).toFixed(3)}</span> · {t.calls} مرة</span></p>)}
          </div>)}
        </CardContent></Card>
        <Card><CardHeader><CardTitle>رقم 99 النهارده حسب النوع</CardTitle></CardHeader><CardContent className="space-y-1 text-sm">
          {Object.keys(data.number.kinds).length ? Object.entries(data.number.kinds).map(([k, v]) => <p key={k}>{kindLabels[k] ?? k}: <span dir="ltr">{v}</span></p>)
            : <p>مفيش إرسال آلي النهارده.</p>}
          <p className="text-xs text-muted-foreground">الحد المشترك {data.number.cap} رسالة آلية في اليوم للرقم؛ ردود سند على رقم 99 ملهاش حد.</p>
        </CardContent></Card>
        <Card className="min-[1000px]:col-span-2"><CardHeader><CardTitle>ردود الذكاء الاصطناعي على أسئلة العملاء آخر 7 أيام</CardTitle></CardHeader><CardContent className="space-y-2 text-sm">
          {!data.aiAnswers ? <p>الأرقام دي لسه بتتجهز.</p> : <>
            <PartialNote truncated={data.aiAnswers.truncated} />
            <div className="grid gap-2 min-[700px]:grid-cols-3">
              {([['ردود اتبعتت', data.aiAnswers.answered], ['فهم الطلب والرد الجاهز اتبعت', data.aiAnswers.understood], ['ردود الفلتر وقفها', data.aiAnswers.rejected]] as [string, number][]).map(([label, n]) =>
                <p key={label} className="rounded-md border p-2">{label}: <span dir="ltr">{n}</span></p>)}
            </div>
            {data.aiAnswers.reasons.length > 0 && <p>أسباب الوقف: {data.aiAnswers.reasons.map(([reason, n]) => `${rejectionLabels[reason] ?? reason} (${n})`).join('، ')}</p>}
            {data.aiAnswers.providers.length > 0 && <p className="text-muted-foreground">مين اللي رد: {data.aiAnswers.providers.map(([id, n]) => `${providerLabels[id] ?? id} (${n})`).join('، ')}</p>}
          </>}
        </CardContent></Card>
        {data.modelCompare && data.modelCompare.models.length > 0 && <Card className="min-[1000px]:col-span-2"><CardHeader><CardTitle>المقارنة بين Claude وGemini</CardTitle></CardHeader><CardContent className="space-y-2 text-sm">
          <PartialNote truncated={data.modelCompare.truncated} />
          <div className="overflow-x-auto"><table className="w-full text-right">
            <thead className="text-muted-foreground"><tr>{['الموديل', 'عملاء رد عليهم', 'وصلوا لبيانات الدفع', 'دفعوا', 'ردود', 'ردود الفلتر وقفها'].map(h => <th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead>
            <tbody>{data.modelCompare.models.map(m => <tr key={m.by} className="border-t">
              <td className="p-2 font-medium">{providerLabels[m.by] ?? m.by}</td><td className="p-2">{m.customers}</td><td className="p-2">{m.toPay} ({pct(m.customers ? m.toPay / m.customers : null)})</td>
              <td className="p-2">{m.paid} ({pct(m.customers ? m.paid / m.customers : null)})</td><td className="p-2">{m.answers}</td><td className="p-2">{m.dropped} ({pct(m.answers ? m.dropped / m.answers : null)})</td></tr>)}</tbody>
          </table></div>
          <p>{data.modelCompare.firstSale ? <>أول بيعة: <strong>{providerLabels[data.modelCompare.firstSale.by] ?? data.modelCompare.firstSale.by}</strong> يوم {new Date(data.modelCompare.firstSale.atMs).toLocaleDateString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo' })}</> : 'لسه مفيش بيعة من ساعة ما المقارنة بدأت.'}</p>
          <p className="text-xs text-muted-foreground">كل عميل بيرد عليه موديل واحد من الأول للآخر، والتقسيم نص ونص. بيعة واحدة ممكن تبقى صدفة؛ الحكم على نسبة اللي وصلوا للدفع لما كل موديل يرد على 100 عميل على الأقل.</p>
        </CardContent></Card>}
        {(scope === 'live' || data.chatCompare?.styles.some(m => m.customers > 0)) && <Card className="min-[1000px]:col-span-2"><CardHeader><CardTitle>المقارنة بين أسلوبين للمحادثة</CardTitle></CardHeader><CardContent className="space-y-2 text-sm">
          {scope === 'live' && <ChatSettings />}
          {data.chatCompare?.styles.some(m => m.customers > 0) ? <>
          <PartialNote truncated={data.chatCompare.truncated} />
          <div className="overflow-x-auto"><table className="w-full text-right">
            <thead className="text-muted-foreground"><tr>{['الأسلوب', 'عملاء جداد', 'شافوا وظايف', 'وصلوا لبيانات الدفع', 'دفعوا'].map(h => <th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead>
            <tbody>{data.chatCompare.styles.map(m => <tr key={m.style} className="border-t">
              <td className="p-2 font-medium">{m.style === 'guided' ? 'الجديد: سؤال سؤال' : 'القديم'}</td><td className="p-2">{m.customers}</td>
              {[m.jobs, m.toPay, m.paid].map((n, i) => <td key={i} className="p-2">{n} ({pct(m.customers ? n / m.customers : null)})</td>)}</tr>)}</tbody>
          </table></div>
          <p className="text-xs text-muted-foreground">كل عميل جديد بيمشي على أسلوب واحد من الأول للآخر. احكم لما كل أسلوب يوصل لـ100 عميل على الأقل.</p>
          </> : <p className="text-muted-foreground">لسه مفيش عملاء على الأسلوبين. الأرقام هتظهر هنا مع أول عميل.</p>}
        </CardContent></Card>}
        <Card className="min-[1000px]:col-span-2"><CardHeader><CardTitle>مسار العميل آخر 7 أيام</CardTitle></CardHeader><CardContent className="space-y-2 text-sm">
          <PartialNote truncated={data.o7.truncated} />
          <div className="grid grid-cols-2 gap-2 min-[700px]:grid-cols-4">
            {([['بدأوا', data.o7.counts.started], ['بعتوا CV أو بياناتهم', data.o7.counts.cv_received], ['شافوا البطاقة', data.o7.counts.card_shown],
              ['أكدوا البطاقة', data.o7.counts.card_confirmed], ['شافوا 3 وظايف', data.o7.counts.preview_shown], ['طلبوا اشتراك', data.o7.counts.subscribe_requested],
              ['اتفعّلوا', data.o7.counts.activated], ['طلبوا مسح', data.o7.counts.erased]] as [string, number][]).map(([label, n]) =>
              <p key={label} className="rounded-md border p-2">{label}: <span dir="ltr">{n}</span></p>)}
          </div>
          <p>المعاينة خلال 5 دقايق من تأكيد البطاقة: {pct(data.o7.previewWithin5Min)} · نسبة اللي راحوا لطلب CV: {pct(data.o7.cvRouteShare)}</p>
        </CardContent></Card>
      </div>
    </>}
  </div>;
}
