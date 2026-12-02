'use client';

// Arabic-only internal view. All reads and mutations use the admin API.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api-client';
import type { DailyAdminView } from '@/lib/sanad/daily/admin';
import type { DailySwitch } from '@/lib/sanad/daily/config';

const switches: [DailySwitch, string][] = [['enabled', 'الحلقة اليومية'], ['sendEnabled', 'قائمة الإرسال'],
  ['autopilotEnabled', 'التقديم التلقائي'], ['statusPageEnabled', 'صفحة حالة العميل'], ['testScope', 'تضمين الاختبارات']];
const reasons: Record<string, string> = { erased: 'مسح البيانات', stopped: 'إيقاف', handoff: 'مع الفريق',
  not_active: 'غير نشط', not_opted_in: 'بدون موافقة نشطة', gateway_control: 'إيقاف من البوابة',
  no_ready_items: 'مفيش وظائف جاهزة', awaiting_translation: 'مستني ترجمة السيرة', no_reply: 'بدون رد جاهز', nothing_to_say: 'مفيش جديد',
  autopilot_disabled: 'التلقائي موقوف', unavailable: 'غير متاح', other: 'سبب آخر' };
function customerLabel(customer: DailyAdminView['alerts']['items'][number]['customer']) {
  return customer.kind === 'sim' ? `محاكاة: ${customer.label}` : `بوابة: ${customer.gatewayConversationId ?? 'محادثة'} · ${customer.session ?? '—'}`;
}
export default function SanadDailyPage() {
  const [data, setData] = useState<DailyAdminView | null>(null), [day, setDay] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [confirm, setConfirm] = useState<DailySwitch | null>(null);
  const generation = useRef(0), saving = useRef(false);
  const load = useCallback(async (ymd: string) => {
    const version = ++generation.current;
    setBusy(true); setError('');
    try {
      const response = await apiFetch(`/api/sanad/daily?${ymd ? `ymd=${encodeURIComponent(ymd)}` : ''}`, { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      if (version === generation.current) { setData(body); setDay(body.ymd); }
    } catch (e) {
      if (version === generation.current) setError(e instanceof Error && e.message === 'forbidden' ? 'الصفحة دي للأدمن بس.' : 'تعذر تحميل اليوم. حاول تاني.');
    } finally { if (version === generation.current) setBusy(false); }
  }, []);
  useEffect(() => { void load(''); }, [load]);
  const toggle = async (key: DailySwitch, value: boolean) => {
    if (saving.current) return;
    saving.current = true; setBusy(true); setError(''); setConfirm(null);
    try {
      const response = await apiFetch('/api/sanad/daily', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ switch: key, value }) });
      if (!response.ok) throw new Error();
      await load(day);
    } catch { setError('تعذر حفظ الإعداد. حدّث البيانات وحاول تاني.'); }
    finally { saving.current = false; setBusy(false); }
  };
  const decideSuppression = async (suppressionId: string, action: 'confirm' | 'release') => {
    if (saving.current) return;
    saving.current = true; setBusy(true); setError('');
    try {
      const response = await apiFetch('/api/sanad/daily', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ suppressionId, action }) });
      if (!response.ok) throw new Error();
      await load(day);
    } catch { setError('تعذر حفظ قرار الإيقاف. حدّث البيانات وحاول تاني.'); }
    finally { saving.current = false; setBusy(false); }
  };
  const counters: [string, number][] = data ? [
    ['قوائم صباح جاهزة', data.digests.built], ['قوائم صباح متخطّاة', data.digests.skipped], ['قوائم صباح وصلت', data.digests.delivered],
    ['موافقات مستنية الإرسال', data.queue.approvedWaiting], ['إيميلات اتبعتت في اليوم', data.queue.sentToday],
    ['إرسالات جافة في اليوم', data.queue.dryToday], ['محتاج مراجعة', data.queue.needsReview], ['نتيجة إرسال غير مؤكدة', data.queue.ambiguous],
    ['ملخصات جاهزة', data.summaries.built], ['ملخصات متخطّاة', data.summaries.skipped], ['ملخصات وصلت', data.summaries.delivered],
    ['ملفات تقديم وصلت', data.kitsDelivered], ['عناوين اتوقفت في اليوم', data.bounce.suppressedAdded],
    ['عمليات تحرير بسبب الارتداد لسه مستنية', data.bounce.releasesPending], ['تنبيهات عدم الاستلام', data.alerts.count],
    ['عملاء التلقائي', data.autopilotCustomers],
    ['مستنيين موافقة على الـ CV', data.masterApproval.waiting],
    ['تذكيرات الـ CV اتبعتت النهارده', data.masterApproval.sentToday],
  ] : [];
  return <div dir="rtl" className="mx-auto w-full min-w-0 max-w-[1680px] space-y-5 [overflow-wrap:anywhere]">
    <PageHeader title="متابعة يوم سند" description="المواعيد والأيام بتوقيت القاهرة. العدادات تخص اليوم المختار؛ الانتظار والمراجعة والتلقائي بتعرض الوضع الحالي." />
    <nav className="flex flex-wrap gap-4 text-sm text-primary underline">
      <Link href="/dashboard/sanad/allocations">توزيع الوظائف</Link><Link href="/dashboard/sanad/sim">المحاكي</Link>
      <Link href="/dashboard/sanad/plans">باقات سند</Link><Link href="/dashboard/sanad/gateway">رقم بوابة سند</Link>
      <Link href="/dashboard/sanad/supply">الوظائف المتاحة</Link><Link href="/dashboard/sanad/tailor">تفصيل السيرة</Link>
      <Link href="/dashboard/sanad/safety">أمان سند</Link><Link href="/dashboard/sanad/metrics">أرقام سند</Link><Link href="/dashboard/sanad/review">مراجعة الجودة</Link>
    </nav>
    <p className="rounded-lg border p-4 text-sm">الإنتاج يفضل تجربة جافة من غير إرسال حقيقي لحد اكتمال مرحلة ربط جيميل، حتى لو مفاتيح الإرسال أو التلقائي اشتغلت هنا.</p>
    <div className="flex flex-wrap items-end gap-3">
      <label className="space-y-1 text-sm">اليوم بتوقيت القاهرة
        <input aria-label="اليوم بتوقيت القاهرة" type="date" dir="ltr" className="block max-w-full rounded-md border bg-background p-2" value={day}
          disabled={busy} onChange={e => { setDay(e.target.value); }} />
      </label>
      <Button disabled={busy || !day} onClick={() => void load(day)}>عرض اليوم</Button>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {busy && <p role="status">جاري التحميل…</p>}
    {data && <>
      <p className="text-sm text-muted-foreground">المعروض ليوم <span dir="ltr">{data.ymd}</span> بتوقيت القاهرة.</p>
      {data.tariffWarnings.length > 0 && <div role="alert" className="space-y-2 rounded-lg border p-4 text-sm">
        <p>راجع أسعار مزوّدي الذكاء الاصطناعي: في تسعيرة انتهت أو فاضل عليها 60 يوم أو أقل. أقرب انتهاء ظاهر الأول.</p>
        {data.tariffWarnings.map(tariff => <p key={tariff.id}><span dir="ltr">{tariff.provider}</span> · آخر صلاحية: <span dir="ltr">{tariff.validUntil}</span></p>)}
      </div>}
      <Card><CardHeader><CardTitle>التشغيل</CardTitle></CardHeader><CardContent className="space-y-4">
        {!data.configValid && <p role="alert" className="text-destructive">إعدادات اليوم المحفوظة فيها خطأ. بنستخدم الإعدادات الافتراضية الآمنة، والحلقة اليومية والإرسال والتلقائي وصفحة الحالة موقوفين لحد ما الإعدادات تتصلّح.</p>}
        <div className="flex flex-wrap gap-2"><Badge>{data.runtime.enabled ? 'سند شغّال' : 'سند موقوف'}</Badge>
          <Badge variant="outline">{data.runtime.dryRun ? 'تجربة جافة' : 'تشغيل رطب مسموح'}</Badge>
          <Badge variant="outline">{data.runtime.killed ? 'إيقاف طوارئ' : 'مفيش إيقاف طوارئ'}</Badge></div>
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-3">
          {switches.map(([key, label]) => <div key={key} className="flex items-center justify-between gap-3 rounded-md border p-3">
            <span>{label}</span><Button variant="outline" disabled={busy} onClick={() => {
              if (!data.config[key] && ['sendEnabled', 'autopilotEnabled'].includes(key)) setConfirm(key);
              else void toggle(key, !data.config[key]);
            }}>{data.config[key] ? 'إيقاف' : 'تشغيل'}</Button>
          </div>)}
        </div>
        {confirm && <div role="alertdialog" aria-label="تأكيد التشغيل" className="space-y-3 rounded-md border p-4">
          <p>تأكد من تشغيل {switches.find(([key]) => key === confirm)?.[1]}؟ الإنتاج يفضل جاف لحد اكتمال ربط جيميل.</p>
          <div className="flex gap-3"><Button disabled={busy} onClick={() => void toggle(confirm, true)}>أكّد التشغيل</Button>
            <Button variant="outline" disabled={busy} onClick={() => setConfirm(null)}>رجوع</Button></div>
        </div>}
        <p className="text-sm text-muted-foreground">قائمة الصباح {data.config.digestAtLocal} · آخر استلام {data.config.ackDeadlineLocal} · الإرسال {data.config.workStartLocal}–{data.config.workEndLocal} · الملخص {data.config.summaryAtLocal}–{data.config.summaryUntilLocal} · فاصل {data.config.minGapMinutes}–{data.config.maxGapMinutes} دقيقة</p>
      </CardContent></Card>
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4">
        {counters.map(([title, count]) => <Card key={title}><CardContent className="space-y-2 p-4"><p className="text-sm text-muted-foreground">{title}</p><p className="text-2xl font-semibold" dir="ltr">{count}</p></CardContent></Card>)}
      </div>
      <div className="grid grid-cols-1 gap-4 min-[800px]:grid-cols-2">
        {([['أسباب تخطّي قائمة الصباح', data.digests], ['أسباب تخطّي الملخص', data.summaries]] as const).map(([title, value]) => <Card key={title}>
          <CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent>
            {Object.entries(value.skippedByReason).length ? Object.entries(value.skippedByReason).map(([reason, count]) => <p key={reason}>{reasons[reason] ?? 'سبب آخر'}: {count}</p>) : <p>مفيش تخطّي.</p>}
          </CardContent></Card>)}
      </div>
      <Card><CardHeader><CardTitle>مراجعة الإيميلات اللي رجعت</CardTitle></CardHeader><CardContent className="space-y-3">
        <p className="text-sm">بلاغ العميل بيوقف الإرسال للعنوان ده عنده بس. تأكيد الأدمن بيوقفه عند الكل؛ رفع الإيقاف بيفتحه للكل. المحاكاة بتفضل منفصلة عن العملاء.</p>
        {data.inboxSuppressions.items.length ? data.inboxSuppressions.items.map(item => <div key={item.id} className="space-y-2 rounded-md border p-3">
          <p>كود العنوان: <span dir="ltr">{item.id}</span></p>
          <p>{item.scope === 'test' ? 'محاكاة' : 'عملاء'} · البلاغات: {item.reports} · {item.status === 'confirmed' ? 'إيقاف عام مؤكّد' : 'مستني تأكيد الإيقاف العام'}</p>
          <div className="flex flex-wrap gap-3">
            {item.status === 'pending' && <Button disabled={busy} onClick={() => void decideSuppression(item.id, 'confirm')}>أكّد الإيقاف العام</Button>}
            <Button variant="outline" disabled={busy} onClick={() => void decideSuppression(item.id, 'release')}>ارفع الإيقاف للكل</Button>
          </div>
        </div>) : <p>مفيش عناوين مستنية مراجعة.</p>}
        {data.inboxSuppressions.truncated && <p>المعروض أول 200 عنوان. راجعهم وحدّث البيانات عشان تشوف الباقي.</p>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>قائمة المراجعة</CardTitle></CardHeader><CardContent className="space-y-3">
        {data.queue.items.length ? data.queue.items.map((item, index) => <div className="space-y-2 rounded-md border p-3" key={index}>
          <p>{customerLabel(item.customer)}</p><Badge variant="outline">{item.ambiguous ? 'نتيجة غير مؤكدة' : item.reviewReason === 'content_changed_after_approval' ? 'المحتوى اتغيّر بعد الموافقة' : 'مراجعة الفريق'}</Badge>
        </div>) : <p>مفيش عناصر محتاجة مراجعة.</p>}
        {data.queue.truncated && <p>المعروض أول 200 عنصر. العداد فوق بيشمل الكل.</p>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>تنبيهات عدم وصول القائمة</CardTitle></CardHeader><CardContent className="space-y-3">
        {data.alerts.items.length ? data.alerts.items.map((item, index) => <p key={index}>{customerLabel(item.customer)}</p>) : <p>مفيش تنبيهات في اليوم ده.</p>}
        {data.alerts.truncated && <p>المعروض أول 200 تنبيه. العداد بيشمل الكل.</p>}
      </CardContent></Card>
    </>}
  </div>;
}
