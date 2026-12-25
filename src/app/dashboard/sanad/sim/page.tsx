'use client';

// Arabic-only internal staff tool; deliberately outside the i18n surface.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ds';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';
import { SYNTHETIC_CVS } from '@/lib/sanad/funnel/fixtures';
import type { FunnelEvent, FunnelStage, FunnelState, HandoffEvent } from '@/lib/sanad/funnel/types';
import type { SimTranscriptMessage } from '@/lib/sanad/funnel/sim-api';
import type { simCapabilities } from '@/lib/sanad/funnel/sim-api';
import type { FunnelSummary } from '@/lib/sanad/funnel/report';

interface Conversation { label: string; stage: FunnelStage; owner: string; synthetic: boolean; updatedAtMs: number }
interface Snapshot {
  conversations: Conversation[]; state?: FunnelState | null; transcript?: SimTranscriptMessage[];
  moderatorActive?: boolean; previewClaim?: { status: string; attempts: number; replacements: number } | null;
  handoffs?: HandoffEvent[]; events?: FunnelEvent[];
  capabilities?: ReturnType<typeof simCapabilities>;
  plans?: { id: string; labelAr: string; priceEgp: number | null; durationDays: number }[];
  subscription?: { status: string; planId: string | null; endsAtMs: number | null } | null;
}
const STAGE: Record<FunnelStage, string> = {
  confirming_control: 'تأكيد الإيقاف أو مسح البيانات',
  new: 'جديدة', routing: 'تحديد الطلب', job_search: 'ترشيحات مبدئية', consent: 'الموافقة', awaiting_cv: 'منتظر السيرة', collecting: 'تجميع السيرة',
  card: 'مراجعة البيانات', editing: 'تعديل البيانات', paywall: 'بعد المعاينة', onboarding: 'أسئلة الاشتراك', cv_review: 'مراجعة السيرة', active: 'نشط',
  refused: 'رفض الموافقة', stopped: 'متوقف', erased: 'طلب مسح البيانات',
};
const EVENT: Record<string, string> = {
  started: 'بدأت المحادثة', ad_lead: 'جاي من إعلان', routing_asked: 'سؤال تحديد الطلب', routed_job: 'طلب وظايف', routed_cv: 'طلب سيرة ذاتية',
  consent_asked: 'طلب الموافقة', consent_granted: 'وافق على المعالجة', consent_refused: 'رفض المعالجة', cv_received: 'استلام السيرة',
  extraction_failed: 'تعذر استخراج البيانات', card_shown: 'عرض البيانات', card_edited: 'تعديل البيانات', card_confirmed: 'تأكيد البيانات',
  master_sent: 'عرض السيرة', master_approved: 'موافقة على السيرة', master_edited: 'تعديل السيرة', master_failed: 'تعذر تجهيز السيرة',
  master_edit_failed: 'تعديل الـ CV ماتمش',
  preview_shown: 'عرض المعاينة', preview_none: 'مفيش نتائج معاينة', preview_used_before: 'المعاينة مستخدمة قبل كده', pitch_sent: 'عرض الاشتراك',
  subscribe_requested: 'طلب الاشتراك', handoff: 'تحويل للفريق', returned_to_sanad: 'رجوع لسند', activated: 'تفعيل الاشتراك', renewed: 'تجديد', expired: 'انتهاء الاشتراك',
  onboarding_done: 'اكتمال أسئلة الاشتراك', apply_consent_granted: 'وافق على التقديم', apply_consent_refused: 'رفض التقديم', erased: 'طلب المسح', stopped: 'إيقاف',
  jobs_listed: 'عرض وظايف', job_chosen: 'اختار وظيفة', guided_method: 'اختار طريقة البيانات', guided_answer: 'جاوب سؤال', guided_ready: 'بياناته كملت', guided_nudged: 'رسالة متابعة',
  payment_method_sent: 'وصلته طريقة الدفع', talent_offered: 'اتعرضت عليه شبكة المواهب', sharing_refused: 'رفض مشاركة ملفه',
};
const REASON: Record<string, string> = {
  ad_lead: 'إعلان', cv_request: 'طلب سيرة ذاتية', linkedin_request: 'طلب LinkedIn', both: 'شغل وسيرة ذاتية', no_cv: 'مفيش سيرة ذاتية', price_cv: 'سعر السيرة',
  mixed: 'طلب مختلط', no_track: 'خارج التخصصات', subscribe: 'اشتراك', price: 'سعر الاشتراك', payment: 'دفع', paywall_media: 'مرفق بعد المعاينة',
  distress: 'كلام عن إيذاء النفس', unclassified: 'ردود غير مفهومة', edit_rounds: 'استنفاد التعديلات', extraction_failed: 'تعذر قراءة السيرة', preview_failed: 'تعذر المعاينة',
  master_edit_failed: 'تعديل الـ CV ماتمش (عطل)', master_edit_unclear: 'طلب تعديل CV مش واضح',
};
const ERROR: Record<string, string> = {
  disabled: 'محاكي سند مش متفعّل على السيرفر دلوقتي.', id_key_missing: 'مفتاح حماية مُعرّفات سند مش متظبط. محتاج مسؤول السيرفر يظبطه.',
  storage_unconfigured: 'التخزين الخاص بسند مش متظبط. محتاج مسؤول السيرفر يكمّل إعداده.', forbidden: 'الصفحة دي للأدمن بس.',
  synthetic_no_files: 'المحادثة الوهمية بتقبل نصوص بس. استخدم السير التجريبية الجاهزة.', invalid_label: 'اكتب اسم من حرف لـ٤٠ حرف: حروف أو أرقام أو مسافات أو شرطة.',
  invalid_text: 'اكتب رسالة لحد ٤٠٠٠ حرف.', file_too_large: 'الملف أكبر من ١٠ ميجا.', invalid_file: 'اختار ملف صالح.', not_found: 'المحادثة مش موجودة.', no_subscription: 'مفيش اشتراك نشط.', plan_unavailable: 'الباقة دي مش متاحة.', invalid_plan_id: 'اختار باقة.', track_change: 'التجديد لازم يكون بنفس التخصص.',
};
const date = (ms: number) => new Date(ms).toLocaleString('ar-EG-u-nu-latn');
const field = 'w-full min-w-0 rounded-md border bg-background p-2 text-sm';
const MEDIAN_LABEL: Record<keyof FunnelSummary['mediansMs'], string> = {
  consentToCv: 'الموافقة ← استلام السيرة', cvToCard: 'استلام السيرة ← عرض البيانات',
  cardToPreview: 'تأكيد البيانات ← المعاينة', previewToSubscribe: 'المعاينة ← طلب الاشتراك',
  subscribeToActivation: 'طلب الاشتراك ← التفعيل',
};

export default function SanadSimulatorPage() {
  const [data, setData] = useState<Snapshot>({ conversations: [] });
  const [report, setReport] = useState<{ summary: FunnelSummary; truncated: boolean } | null>(null);
  const [reportError, setReportError] = useState('');
  const [selected, setSelected] = useState('');
  const [draftLabel, setDraftLabel] = useState('');
  const [synthetic, setSynthetic] = useState(true);
  const [adLead, setAdLead] = useState(false);
  /** The guided chat (#171) is what half of the new customers get; a conversation keeps the style it began with. */
  const [guided, setGuided] = useState(true);
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [planId, setPlanId] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const state = data.state;
  const isSynthetic = state?.synthetic ?? synthetic;
  const label = selected || draftLabel.trim();
  const refresh = useCallback(async (chosen: string) => {
    const token = ++generation.current;
    // Static API target keeps the staff-page authorisation audit simple; GET also supports ?label=.
    const response = await apiFetch('/api/sanad/sim', { headers: chosen ? { 'x-sanad-sim-label': encodeURIComponent(chosen) } : {}, cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    if (token === generation.current) {
      setData(body as Snapshot);
      if (body.state) { setSynthetic(Boolean(body.state.synthetic)); setAdLead(false); }
    }
  }, []);
  // Loaded on open and on demand only — not after every message (each load reads the week's events).
  const loadReport = useCallback(async () => {
    try {
      const response = await apiFetch('/api/sanad/funnel-report?days=7', { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setReport(body); setReportError('');
    } catch { setReportError('تعذر تحميل تقرير القمع.'); }
  }, []);
  useEffect(() => { void loadReport(); }, [loadReport]);
  useEffect(() => { void refresh('').catch(e => setNotice(ERROR[e.message] ?? 'مقدرناش نحمّل المحادثات. جرّب تحديث الصفحة.')); }, [refresh]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [data.transcript]);
  const choose = async (chosen: string) => {
    if (inFlight.current) return;
    inFlight.current = true; setPending(true);
    setSelected(chosen); setText(''); setFile(null); setConfirmReset(false); setNotice('');
    setData(old => ({ conversations: old.conversations, capabilities: old.capabilities }));
    if (picker.current) picker.current.value = '';
    try { await refresh(chosen); }
    catch (e) { setNotice(ERROR[e instanceof Error ? e.message : ''] ?? 'مقدرناش نحمّل المحادثة.'); }
    finally { inFlight.current = false; setPending(false); }
  };
  const send = async (fixture?: string) => {
    if (inFlight.current || !label || (!(fixture ?? text).trim() && !file)) return;
    inFlight.current = true; setPending(true); setNotice('');
    try {
      const inboundId = crypto.randomUUID();
      let init: RequestInit;
      if (file && !fixture) {
        const form = new FormData(); form.set('label', label); form.set('file', file); form.set('caption', text);
        form.set('inboundId', inboundId); form.set('synthetic', String(isSynthetic)); form.set('adLead', String(adLead && !state)); form.set('style', guided ? 'guided' : 'classic');
        init = { method: 'POST', body: form };
      } else init = { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label, text: fixture ?? text, inboundId, synthetic: isSynthetic, adLead: adLead && !state, style: guided ? 'guided' : 'classic' }) };
      const response = await apiFetch('/api/sanad/sim', init);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      if (body.message) setNotice(body.message);
      if (body.status === 'busy') setNotice('سند لسه بيرد على الرسالة اللي فاتت');
      else {
        setSelected(label); setText(''); setFile(null); setAdLead(false);
        if (picker.current) picker.current.value = '';
      }
      await refresh(label);
    } catch (e) { setNotice(ERROR[e instanceof Error ? e.message : ''] ?? 'حصلت مشكلة في الإرسال. جرّب تاني.'); }
    finally { inFlight.current = false; setPending(false); }
  };
  const action = async (actionName: string, value?: boolean) => {
    if (!selected || inFlight.current) return;
    inFlight.current = true; setPending(true); setNotice('');
    try {
      const response = await apiFetch('/api/sanad/sim/action', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: selected, action: actionName, value, ...(actionName === 'activate' ? { planId: planId || data.plans?.[0]?.id } : {}) }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      if (body.message) setNotice(body.message);
      if (body.status === 'busy') setNotice('سند لسه بيرد على الرسالة اللي فاتت');
      if (actionName === 'reset') { setSelected(''); setDraftLabel(selected); setConfirmReset(false); await refresh(''); }
      else await refresh(selected);
    } catch (e) { setNotice(ERROR[e instanceof Error ? e.message : ''] ?? 'مقدرناش ننفّذ الإجراء. جرّب تاني.'); }
    finally { inFlight.current = false; setPending(false); }
  };
  return <div dir="rtl" className="mx-auto w-full min-w-0 max-w-[1680px] space-y-4 [overflow-wrap:anywhere]">
    <PageHeader title="محاكي سند — تجربة داخلية" description="مفيش أي رسالة بتتبعت لحد. البيانات اللي هنا بتتعامل زي بيانات العملاء." />
    <Card><CardHeader><CardTitle>تجربة يوم سند</CardTitle></CardHeader><CardContent className="space-y-3">
      <p className="text-sm text-muted-foreground">تشتغل للمحادثة المختارة بس، حتى لو الحلقة اليومية موقوفة. باقي مفاتيح التلقائي والاختبار تفضل مطلوبة. كل المواعيد بتوقيت القاهرة.</p>
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4">
        {([
          ['load_fixtures', 'حمّل وظائف تجريبية', 'يضيف 6 وظائف خيالية عامة للمحاكي ويحدّثها لو موجودة.'],
          ['seed_jobs', 'جهّز وظائف وهمية', 'يحجز لحد 3 وظائف اختبار مناسبة للاشتراك التجريبي.'],
          ['digest_now', 'قائمة الصباح دلوقتي', 'يبني قائمة اليوم ويعرضها هنا من غير انتظار الساعة 09:00.'],
          ['autopilot_tick', 'راجع التلقائي', 'يراجع موافقات التلقائي؛ مهلة الساعتين بعد الاستلام تفضل مطلوبة.'],
          ['summary_now', 'ملخص اليوم دلوقتي', 'يقفل قائمة اليوم ويعرض الملخص والملفات الجاهزة هنا.'],
        ] as const).map(([key, title, note]) => <div key={key} className="space-y-2">
          <Button variant="outline" className="w-full" disabled={pending || !selected} onClick={() => void action(key)}>{title}</Button>
          <p className="text-xs text-muted-foreground">{note}</p>
        </div>)}
      </div>
    </CardContent></Card>
    <nav className="flex flex-wrap gap-4 text-sm text-primary underline">
      <Link href="/dashboard/sanad/plans">باقات سند</Link><Link href="/dashboard/sanad/supply">الوظايف المتاحة</Link>
      <Link href="/dashboard/sanad/gateway">رقم بوابة سند</Link><Link href="/dashboard/sanad/tailor">تفصيل السيرة</Link><Link href="/dashboard/sanad/daily">متابعة اليوم</Link><Link href="/dashboard/sanad/allocations">توزيع الوظائف</Link>
    </nav>
    {notice && <div role="alert" className="rounded-lg border bg-muted p-3 text-sm">{notice}</div>}
    <div className="grid min-w-0 gap-4 xl:grid-cols-[230px_minmax(0,1fr)_320px]">
      <Card className="min-w-0"><CardHeader><CardTitle className="text-base">المحادثات</CardTitle></CardHeader><CardContent className="space-y-4">
        <div className="space-y-2">
          {data.conversations.map(c => <button key={c.label} disabled={pending} onClick={() => void choose(c.label)}
            className={`w-full rounded-md border p-2 text-start text-sm ${selected === c.label ? 'bg-muted' : ''}`}>
            <span className="block font-medium">{c.label}</span><span className="text-xs text-muted-foreground">{STAGE[c.stage]}</span>
            {c.synthetic && <Badge variant="outline" className="ms-1">وهمية</Badge>}
          </button>)}
          {!data.conversations.length && <p className="text-xs text-muted-foreground">لسه مفيش محادثات.</p>}
        </div>
        <form className="space-y-3 border-t pt-3" onSubmit={e => { e.preventDefault(); void choose(draftLabel.trim()); }}>
          <label className="block text-sm">اسم المحادثة<input className={field} value={draftLabel} maxLength={40} disabled={pending} onChange={e => setDraftLabel(e.target.value)} /></label>
          <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={synthetic} disabled={pending || Boolean(state)} onChange={e => setSynthetic(e.target.checked)} />بيانات وهمية بس (CV تجريبي)</label>
          <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={adLead} disabled={pending || Boolean(state)} onChange={e => setAdLead(e.target.checked)} />جاي من إعلان (أول رسالة بس)</label>
          <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={state ? state.style === 'guided' : guided} disabled={pending || Boolean(state)} onChange={e => setGuided(e.target.checked)} />الأسلوب الجديد (سؤال سؤال)</label>
          <Button type="submit" variant="outline" size="sm" disabled={pending || !draftLabel.trim()}>افتح المحادثة</Button>
        </form>
      </CardContent></Card>
      <Card className="min-w-0"><CardHeader><CardTitle className="text-base">{label ? `المحادثة: ${label}` : 'ابدأ محادثة باسم جديد'}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div role="log" aria-label="سجل المحادثة" aria-live="polite" className="h-[420px] space-y-3 overflow-y-auto rounded-md border p-3 xl:h-[560px]">
            {data.transcript?.map(m => <div key={m.seq} className={`flex ${m.dir === 'in' ? 'justify-start' : m.dir === 'out' ? 'justify-end' : 'justify-center'}`}>
              <div className={`max-w-[92%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${m.dir === 'in' ? 'bg-primary/10' : 'bg-muted'} ${m.dir === 'note' ? 'w-full text-xs text-muted-foreground' : ''}`}>
                <p className="mb-1 text-xs font-medium">{m.dir === 'in' ? 'العميل التجريبي' : m.dir === 'out' ? 'سند' : 'ملاحظة للفريق'}</p>
                {m.text}{m.fileUrl && <p><a className="underline" href={m.fileUrl} target="_blank" rel="noreferrer">افتح الملف</a></p>}
                {m.kind !== 'text' && m.dir === 'in' && <p className="mt-1 text-xs">مرفق {({ pdf: 'ملف PDF', image: 'صورة', voice: 'صوت', file: 'ملف', other: 'غير مدعوم' } as Record<string, string>)[m.kind]}</p>}
              </div>
            </div>)}
            {!data.transcript?.length && <p className="text-sm text-muted-foreground">الرسائل هتظهر هنا. ابدأ بتحية أو طلب شغل.</p>}<div ref={end} />
          </div>
          {data.capabilities && <div className="space-y-1 text-xs text-muted-foreground">
            {!isSynthetic && !data.capabilities.customerAi && <p>مفيش مزوّد AI مدفوع متفعّل لسه (Anthropic أو Gemini مدفوع)، فالـCV الحقيقي مش هيتقري. جرّب «بيانات وهمية».</p>}
            {!isSynthetic && !data.capabilities.voice && <p>الرسايل الصوتية مش متاحة لسه.</p>}
            {isSynthetic && !data.capabilities.publicAi && <p>مفيش مزوّد AI متاح للبيانات الوهمية.</p>}
            {!data.capabilities.search && <p>البحث الإضافي في JSearch مقفول، والمعاينة من الوظايف المتخزنة بس.</p>}
          </div>}
          <textarea aria-label="رسالتك لسند" className={field} rows={3} maxLength={4000} placeholder="اكتب رسالة كأنك العميل…" value={text} disabled={pending || !label}
            onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
          {isSynthetic && <p className="text-xs text-muted-foreground">المحادثة الوهمية ممكن تروح لمزوّد مجاني — متكتبش أي بيانات حقيقية.</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={pending || !label || (!text.trim() && !file)} onClick={() => void send()}>{pending ? 'بيستنى الرد…' : 'ابعت'}</Button>
            {!isSynthetic && <label className="min-w-0 text-xs">ملف خاص<input ref={picker} type="file" className="mt-1 block w-full min-w-0 max-w-[240px] text-xs" disabled={pending || !label}
              accept=".pdf,image/jpeg,image/png,image/webp,audio/ogg,audio/wav" onChange={e => setFile(e.target.files?.[0] ?? null)} /></label>}
          </div>
          {isSynthetic && <div className="flex flex-wrap gap-2">{SYNTHETIC_CVS.map(cv => <Button key={cv.labelAr} variant="outline" size="sm" className="h-auto whitespace-normal py-2" disabled={pending || !label} onClick={() => void send(cv.text)}>{cv.labelAr}</Button>)}</div>}
        </CardContent>
      </Card>
      <Card className="min-w-0"><CardHeader><CardTitle className="text-base">حالة سند</CardTitle></CardHeader><CardContent className="space-y-4 text-sm">
        {state ? <>
          <p>المرحلة: <strong>{STAGE[state.stage]}</strong><br />المسؤول: {state.owner === 'human' ? 'الفريق' : 'سند'}</p>
          <p>موافقة المعالجة: {state.consent ? `${state.consent.version} · ${date(state.consent.atMs)}` : 'لسه مفيش'}</p>
          {state.applyConsent && <p>موافقة التقديم: {state.applyConsent.decision === 'granted' ? 'موافق' : 'رافض'} · {date(state.applyConsent.atMs)}</p>}
          {state.profile && <div className="space-y-2 border-t pt-3"><p className="font-medium">{state.profile.summaryAr}</p>{state.profile.facts.map(f => <p key={f.id} className="text-xs">{f.valueAr} {f.confirmed && <Badge variant="outline">متأكد</Badge>}</p>)}</div>}
          <div className="border-t pt-3">المعاينة: {data.previewClaim ? <>
            {({ claimed: 'محجوزة', shown: 'اتعرضت', none: 'مفيش نتائج' } as Record<string, string>)[data.previewClaim.status] ?? '—'}
            <p className="text-xs text-muted-foreground">محاولات: {data.previewClaim.attempts} · استبدالات: {data.previewClaim.replacements}</p></> : 'لسه مفيش'}</div>
          {data.handoffs?.[0] && <div className="border-t pt-3"><p className="font-medium">آخر تحويل: {REASON[data.handoffs[0].reason]}</p><p className="whitespace-pre-wrap text-xs text-muted-foreground">{data.handoffs[0].noteAr}</p></div>}
          <div className="space-y-2 border-t pt-3">
            <label className="block space-y-1"><span className="text-xs text-muted-foreground">الباقة</span>
              <select className={field} value={planId || data.plans?.[0]?.id || ''} disabled={pending} onChange={e => setPlanId(e.target.value)}>
                {(data.plans ?? []).map(p => <option key={p.id} value={p.id}>{p.labelAr} – {p.priceEgp === null ? 'من غير سعر' : `${p.priceEgp} جنيه`} – {p.durationDays} يوم</option>)}
              </select></label>
            {data.subscription && data.subscription.status !== 'none' && <p className="text-xs text-muted-foreground">
              الاشتراك: {data.subscription.status === 'active' ? 'نشط' : 'خلص'}
              {data.subscription.endsAtMs ? ` · لحد ${date(data.subscription.endsAtMs)}` : ''}</p>}
            <div className="flex flex-wrap gap-2"><Button size="sm" disabled={pending || !data.plans?.length} onClick={() => void action('activate')}>
              {data.subscription?.status === 'active' ? 'تجديد (محاكاة)' : 'تفعيل (محاكاة)'}</Button>
              {data.subscription?.status === 'active' && <Button variant="outline" size="sm" disabled={pending} onClick={() => void action('expire')}>انهي الاشتراك (محاكاة)</Button>}
              <Button variant="outline" size="sm" disabled={pending} onClick={() => void action('return')}>رجّع لسند</Button></div>
            <label className="flex items-center gap-2"><input type="checkbox" role="switch" checked={data.moderatorActive !== false} disabled={pending} onChange={e => void action('set_moderator', e.target.checked)} />فيه مودريتور شغال؟</label>
            {confirmReset ? <div role="alert" className="space-y-2 rounded-md border p-2"><p>هنمسح سجل المحادثة ونحذف ملفاتها الخاصة، وتقدر تبدأ بنفس الاسم من جديد. متأكد؟</p><div className="flex flex-wrap gap-2"><Button size="sm" variant="destructive" disabled={pending} onClick={() => void action('reset')}>أيوه، امسح</Button><Button size="sm" variant="outline" disabled={pending} onClick={() => setConfirmReset(false)}>إلغاء</Button></div></div>
              : <Button variant="ghost" size="sm" className="text-destructive" disabled={pending} onClick={() => setConfirmReset(true)}>امسح المحادثة دي</Button>}
          </div>
          <details className="border-t pt-3"><summary className="cursor-pointer">آخر الأحداث ({data.events?.length ?? 0})</summary><ol className="mt-2 max-h-64 space-y-2 overflow-y-auto">{data.events?.map((e, i) => <li key={i} className="text-xs">{EVENT[e.name]}<span className="block text-muted-foreground">{date(e.atMs)}</span></li>)}</ol></details>
        </> : <p className="text-muted-foreground">الحالة هتظهر بعد أول رسالة.</p>}
      </CardContent></Card>
    </div>
    <Card><CardHeader className="flex flex-row items-center justify-between gap-2 pb-2"><CardTitle className="text-base">قمع سند — آخر 7 أيام</CardTitle>
      <Button variant="outline" size="sm" onClick={() => void loadReport()}>تحديث</Button></CardHeader>
      <CardContent className="text-xs">
        {reportError ? <p className="text-muted-foreground">{reportError}</p> : report ? <div className="grid gap-4 sm:grid-cols-2">
          <ul className="space-y-1">{Object.entries(report.summary.counts).map(([name, count]) =>
            <li key={name} className="flex justify-between gap-4"><span>{EVENT[name]}</span><span className="tabular-nums">{count}</span></li>)}</ul>
          <div className="space-y-2"><p className="font-medium">وسيط المدة بالدقائق</p>
            {Object.entries(report.summary.mediansMs).map(([key, ms]) => <p key={key} className="flex justify-between gap-4">
              <span>{MEDIAN_LABEL[key as keyof typeof MEDIAN_LABEL]}</span><span>{ms === null ? '—' : (ms / 60_000).toFixed(1)}</span></p>)}
            <p className="text-muted-foreground">المعاينة خلال ٥ دقائق: {report.summary.previewWithin5Min === null ? '—' : `${(report.summary.previewWithin5Min * 100).toFixed(0)}٪`}</p>
            <p className="text-muted-foreground">حصة طلبات السيرة: {report.summary.cvRouteShare === null ? '—' : `${(report.summary.cvRouteShare * 100).toFixed(0)}٪`}</p>
            {report.truncated && <p className="text-muted-foreground">التقرير محدود بأول ٥٠٠٠ حدث في الفترة.</p>}
          </div>
        </div> : <p className="text-muted-foreground">تحميل التقرير…</p>}
      </CardContent>
    </Card>
  </div>;
}
