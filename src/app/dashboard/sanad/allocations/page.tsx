'use client';

// Arabic-only internal admin tool; all data and changes use the admin allocations API.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api-client';
import type { AllocConfig } from '@/lib/sanad/alloc/config';
import type { AllocationRunDoc, AllocationRunSummary, DisplayAssignment } from '@/lib/sanad/alloc/run';
import type { Allocation, AllocState, ReleaseReason } from '@/lib/sanad/alloc/types';

type AllocationRow = Pick<Allocation, 'allocId' | 'channel' | 'score' | 'state' | 'needsReview' | 'releaseReason' | 'scope' | 'digestYmd' | 'applyInbox' | 'needsApproval'> & {
  title: string; employerName: string | null;
  customer: { kind: 'gateway'; gatewayConversationId: string | null; session: string | null } | { kind: 'sim'; label: string | null };
};
interface Snapshot {
  config: AllocConfig; runtime: { enabled: boolean; dryRun: boolean };
  today: { digestYmd: string; run: Pick<AllocationRunDoc, 'state' | 'summary' | 'runs' | 'finishedAtMs'> | null };
  counts: Record<AllocState, number>; needsReview: number; items: AllocationRow[];
}
interface ActionResponse {
  error?: string; errors?: string[]; config?: AllocConfig; status?: string;
  digestYmd?: string; summary?: AllocationRunSummary; assignments?: DisplayAssignment[];
}
const STATES: Record<AllocState, string> = {
  reserved: 'محجوز', authorised: 'بيتبعت', consumed: 'اتبعت', delivered: 'اتسلّم', released: 'اتلغى',
};
const RUN_STATES: Record<AllocationRunDoc['state'], string> = { leased: 'شغّال', complete: 'خلص', partial: 'خلص جزء', failed: 'فشل' };
const RELEASE_REASONS: Record<ReleaseReason, string> = {
  content_changed: 'المحتوى اتغيّر بعد الموافقة — الحصة رجعت', digest_excluded: 'ما دخلتش القائمة — الحصة رجعت',
  ack_timeout: 'الرسالة ما وصلتش لحد 1 الضهر', unapproved: 'ما وافقش في نفس اليوم', kit_undelivered: 'الملف ما اتسلّمش',
  declined: 'رفض / وقف', subscription_inactive: 'الاشتراك مش شغّال', vacancy_changed: 'الوظيفة اتغيّرت',
  incomplete_email: 'بيانات إيميل التقديم ناقصة أو غير صالحة', send_failed: 'الإرسال فشل', merged_over_cap: 'الشركة اتدمجت وعدّت الحد', over_cap: 'عدّى الحد', admin: 'اتلغى من الإدارة', review_rejected: 'اترفض في مراجعة الجودة',
};
const REFUSED: Record<string, string> = {
  match_changed: 'الوظيفة ما بقتش مناسبة', customer_inbox_reapply: 'العميل قدّم على نفس الإيميل قبل كده',
  lost_lease: 'التوزيع اتنقل لتشغيل أحدث', stale_version: 'نسخة قديمة من الحجز', over_cap: 'عدّى الحد',
  subscription_inactive: 'الاشتراك مش شغّال', test_excluded: 'مشترك تجريبي مستبعد', final_release: 'حجز اتلغى نهائي',
  funnel_inactive: 'مسار العميل مش نشط', no_apply_consent: 'مفيش موافقة على التقديم', ambiguous_identity: 'هوية الشركة مش واضحة',
  vacancy_ineligible: 'الوظيفة مش مؤهلة', source_ineligible: 'مصدر الوظيفة مش مؤهل', conflicting_contacts: 'بيانات التواصل متعارضة',
  reapply_window: 'مدة إعادة التقديم لسه ما خلصتش', employer_role_active: 'فيه تقديم شغّال لنفس الشركة والتخصص',
  vacancy_full: 'الوظيفة وصلت للحد', employer_role_full: 'الشركة والتخصص وصلوا للحد', customer_day_full: 'العميل وصل لحد حجوزات اليوم',
};
const ERRORS: Record<string, string> = {
  ...REFUSED, forbidden: 'الصفحة دي للأدمن بس.', unauthorized: 'سجّل الدخول تاني عشان تفتح الصفحة.',
  busy: 'فيه توزيع شغّال دلوقتي. استنى يخلص وحاول تاني.', alloc_disabled: 'التوزيع موقوف. شغّله الأول عشان توزّع دلوقتي.',
  invalid_input: 'بيانات الطلب مش صحيحة.', invalid_config: 'راجع الإعدادات وحاول تاني.',
  invalid_alloc_id: 'الحجز مش صالح. حدّث البيانات وحاول تاني.', invalid_verdict: 'اختار نتيجة مراجعة صحيحة.',
  not_found: 'الحجز مش موجود.', not_releasable: 'حالة الحجز اتغيّرت ومش ممكن يتلغى دلوقتي.',
  in_flight_use_review: 'الإرسال بدأ. استخدم «اتبعت» أو «ما اتبعتش» بعد المراجعة.',
  not_in_review: 'الحجز ده مش محتاج مراجعة دلوقتي. حدّث البيانات.', sanad_allocations_failed: 'تعذر تنفيذ الطلب. حاول تاني.',
};
type NumberKey = 'perVacancy' | 'perEmployerRole30d' | 'perInbox7d' | 'perCustomerDaySends' | 'perCustomerDayReservations' | 'reapplyDays';
type TimeKey = 'runAtLocal' | 'ackDeadlineLocal' | 'workStartLocal' | 'workEndLocal';
const NUMBER_FIELDS: { key: NumberKey; label: string; min: number; max: number }[] = [
  { key: 'perVacancy', label: 'حد المشتركين لكل وظيفة', min: 1, max: 3 },
  { key: 'perEmployerRole30d', label: 'حد الشركة والتخصص خلال 30 يوم', min: 1, max: 3 },
  { key: 'perInbox7d', label: 'حد البريد خلال 7 أيام', min: 1, max: 10 },
  { key: 'perCustomerDaySends', label: 'حد الإرسال اليومي للعميل', min: 1, max: 5 },
  { key: 'perCustomerDayReservations', label: 'حد الحجوزات اليومية للعميل', min: 1, max: 10 },
  { key: 'reapplyDays', label: 'أيام إعادة التقديم', min: 60, max: 365 },
];
const TIME_FIELDS: { key: TimeKey; label: string }[] = [
  { key: 'runAtLocal', label: 'موعد التوزيع' }, { key: 'ackDeadlineLocal', label: 'آخر موعد لتأكيد الاستلام' },
  { key: 'workStartLocal', label: 'بداية العمل' }, { key: 'workEndLocal', label: 'نهاية العمل' },
];
type Draft = Record<NumberKey | TimeKey, string> & { includeTest: boolean };
function toDraft(config: AllocConfig): Draft {
  return { perVacancy: String(config.perVacancy), perEmployerRole30d: String(config.perEmployerRole30d),
    perInbox7d: String(config.perInbox7d), perCustomerDaySends: String(config.perCustomerDaySends),
    perCustomerDayReservations: String(config.perCustomerDayReservations), reapplyDays: String(config.reapplyDays),
    runAtLocal: config.runAtLocal, ackDeadlineLocal: config.ackDeadlineLocal, workStartLocal: config.workStartLocal,
    workEndLocal: config.workEndLocal, includeTest: config.includeTest };
}
// Share one formatter, including for digest days; Cairo times and Western digits throughout.
const dateFormat = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
  timeZone: 'Africa/Cairo', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const formatTime = (ms: number | null) => ms === null || !Number.isFinite(ms) ? '—' : dateFormat.format(ms);
function formatDay(ymd: string): string {
  const ms = Date.parse(`${ymd}T12:00:00Z`);
  return Number.isFinite(ms) ? dateFormat.formatToParts(ms).filter(p => !['hour', 'minute', 'dayPeriod'].includes(p.type))
    .map(p => p.value).join('').replace(/[\s،:]+$/, '') : '—';
}
const field = 'w-full min-w-0 rounded-md border bg-background px-2 py-2 text-sm disabled:opacity-50';
const channelLabel = (channel: 'email' | 'kit') => channel === 'email' ? 'إيميل' : 'ملف تقديم';

// Literal targets keep every filter auditable by the Sanad authorisation guard.
function fetchSnapshot(state: AllocState | ''): Promise<Response> {
  const options = { cache: 'no-store' as const };
  switch (state) {
    case 'reserved': return apiFetch('/api/sanad/allocations?state=reserved', options);
    case 'authorised': return apiFetch('/api/sanad/allocations?state=authorised', options);
    case 'consumed': return apiFetch('/api/sanad/allocations?state=consumed', options);
    case 'delivered': return apiFetch('/api/sanad/allocations?state=delivered', options);
    case 'released': return apiFetch('/api/sanad/allocations?state=released', options);
    default: return apiFetch('/api/sanad/allocations', options);
  }
}
function Summary({ summary }: { summary: AllocationRunSummary }) {
  return <div className="space-y-3">
    <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
      <div><dt className="text-xs text-muted-foreground">مشتركين (حقيقي / تجربة)</dt><dd>{summary.profiles.live} / {summary.profiles.test}</dd></div>
      <div><dt className="text-xs text-muted-foreground">وظائف اتراجعت</dt><dd>{summary.vacancies}</dd></div>
      <div><dt className="text-xs text-muted-foreground">اقتراحات</dt><dd>{summary.planned}</dd></div>
      <div><dt className="text-xs text-muted-foreground">اتحجز</dt><dd>{summary.reserved}</dd></div>
      <div><dt className="text-xs text-muted-foreground">كان محجوز</dt><dd>{summary.already}</dd></div>
    </dl>
    {Object.keys(summary.refused).length > 0 && <div className="space-y-1 text-sm"><p className="font-medium">أسباب الرفض</p>
      <ul className="list-disc space-y-1 pr-5">{Object.entries(summary.refused).map(([reason, count]) => <li key={reason}>{REFUSED[reason] ?? reason}: {count}</li>)}</ul>
    </div>}
  </div>;
}

export default function SanadAllocationsPage() {
  const [data, setData] = useState<Snapshot | null>(null), [draft, setDraft] = useState<Draft | null>(null);
  const [state, setState] = useState<AllocState | ''>(''), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [saveErrors, setSaveErrors] = useState<string[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false), [forbidden, setForbidden] = useState(false);
  const [preview, setPreview] = useState<{ digestYmd: string; assignments: DisplayAssignment[]; summary?: AllocationRunSummary } | null>(null);
  const alive = useRef(true), generation = useRef(0), inFlight = useRef(false), reading = useRef(false);
  const load = useCallback(async (filter: AllocState | '') => {
    const token = ++generation.current;
    reading.current = true; setLoading(true); setError('');
    try {
      const response = await fetchSnapshot(filter);
      const body = await response.json();
      if (!alive.current || token !== generation.current) return;
      if (!response.ok) {
        if (response.status === 403) { setForbidden(true); setPreview(null); }
        throw new Error(response.status === 403 ? 'forbidden' : response.status === 401 ? 'unauthorized' : body.error);
      }
      const snapshot = body as Snapshot;
      setForbidden(false); setData(snapshot); setDraft(old => old ?? toDraft(snapshot.config));
    } catch (e) {
      if (alive.current && token === generation.current) {
        setData(null); setError(ERRORS[e instanceof Error ? e.message : ''] ?? 'تعذر تحميل التوزيع. حاول تاني.');
      }
    } finally {
      if (alive.current && token === generation.current) { reading.current = false; setLoading(false); }
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    void load(state);
    return () => { alive.current = false; generation.current++; };
  }, [load, state]);

  async function request(body: Record<string, unknown>): Promise<ActionResponse | null> {
    const response = await apiFetch('/api/sanad/allocations', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json() as ActionResponse;
    if (!alive.current) return null;
    if (!response.ok) {
      if (response.status === 403) { setForbidden(true); setData(null); setPreview(null); }
      if (result.error === 'invalid_config' && Array.isArray(result.errors)) { setSaveErrors(result.errors); setSettingsOpen(true); }
      else setError(ERRORS[response.status === 403 ? 'forbidden' : response.status === 401 ? 'unauthorized' : result.error ?? ''] ?? 'تعذر تنفيذ الطلب. حاول تاني.');
      return null;
    }
    return result;
  }
  async function perform(body: Record<string, unknown>, success: (result: ActionResponse) => Promise<void> | void) {
    // React state alone does not prevent two clicks before the next render.
    if (inFlight.current || reading.current || forbidden) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice(''); setSaveErrors([]);
    try {
      const result = await request(body);
      if (result) await success(result);
    } catch { if (alive.current) setError('تعذر الاتصال بالخادم. حاول تاني.'); }
    finally { inFlight.current = false; if (alive.current) setBusy(false); }
  }
  async function saveConfig(config: AllocConfig, resetDraft: boolean) {
    await perform({ action: 'save_config', config }, async result => {
      if (!result.config) return;
      const saved = result.config;
      setData(old => old && { ...old, config: saved });
      if (resetDraft) setDraft(toDraft(saved));
      setPreview(null); setNotice('الإعدادات اتحفظت.');
      await load(state);
    });
  }
  async function save() {
    if (!data || !draft) return;
    const errors: string[] = [];
    const config = { ...data.config, includeTest: draft.includeTest };
    for (const { key, label, min, max } of NUMBER_FIELDS) {
      const value = Number(draft[key]);
      if (!/^[0-9]+$/.test(draft[key]) || !Number.isInteger(value) || value < min || value > max)
        errors.push(`${label} لازم يكون رقم صحيح من ${min} لـ ${max}`);
      config[key] = value;
    }
    let validTimes = true;
    for (const { key, label } of TIME_FIELDS) {
      if (!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(draft[key])) {
        errors.push(`${label} لازم يكون بصيغة ساعة:دقيقة من 00:00 لـ 23:59`); validTimes = false;
      }
      config[key] = draft[key];
    }
    if (validTimes) {
      if (config.workStartLocal >= config.workEndLocal) errors.push('بداية العمل لازم تكون قبل نهاية العمل');
      if (config.ackDeadlineLocal < config.workStartLocal || config.ackDeadlineLocal > config.workEndLocal)
        errors.push('موعد تأكيد الاستلام لازم يكون داخل ساعات العمل');
      const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
      // Mirrors alloc/config.ts: two 10-minute allocate ticks must fit before ackDeadline − 30 min.
      if (minutes(config.ackDeadlineLocal) - 30 - Math.ceil(minutes(config.runAtLocal) / 10) * 10 <= 10)
        errors.push('موعد التوزيع لازم يسيب وقت لدورتين توزيع (كل 10 دقايق) قبل آخر موعد للاستلام بنص ساعة');
    }
    setSaveErrors(errors); setNotice('');
    if (errors.length) return;
    await saveConfig(config, true);
  }
  async function plan() {
    await perform({ action: 'plan' }, result => {
      setPreview({ digestYmd: result.digestYmd ?? '', assignments: result.assignments ?? [], summary: result.summary });
      setNotice('الخطة التجريبية جاهزة. مفيش حجوزات اتكتبت.');
    });
  }
  async function run() {
    if (!data?.config.enabled || inFlight.current || reading.current || !window.confirm('نوزّع الوظائف دلوقتي ونحجز للمشتركين؟')) return;
    await perform({ action: 'run' }, async result => {
      setPreview(null);
      setNotice(result.status === 'partial' ? 'خلص جزء من التوزيع. راجع ملخص التشغيل.'
        : result.status === 'lost_lease' ? 'التشغيل وقف قبل ما يكمّل. حدّث البيانات وراجع حالة تشغيل اليوم.'
        : result.status === 'done_today' ? 'توزيع اليوم خلص قبل كده.' : 'التوزيع خلص.');
      await load(state);
    });
  }
  async function act(row: AllocationRow, verdict?: 'sent' | 'not_sent') {
    if (inFlight.current || reading.current) return;
    const question = verdict === 'sent' ? 'متأكد إن التقديم اتبعت؟' : verdict === 'not_sent' ? 'متأكد إن التقديم ما اتبعتش؟' : 'تلغي حجز الوظيفة للعميل ده؟';
    if (!window.confirm(question)) return;
    await perform(verdict ? { action: 'resolve_review', allocId: row.allocId, verdict } : { action: 'release', allocId: row.allocId }, async () => {
      setPreview(null); setNotice(verdict ? 'المراجعة اتسجلت.' : 'الحجز اتلغى.'); await load(state);
    });
  }
  const pending = busy || loading;
  const dirty = !!data && !!draft && JSON.stringify(draft) !== JSON.stringify(toDraft(data.config));
  return <div dir="rtl" className="mx-auto w-full min-w-0 max-w-[1680px] space-y-5 p-4 md:p-6">
    <PageHeader title="توزيع الوظائف" description="مين من المشتركين ياخد أنهي وظيفة كل يوم – 3 بالكتير لكل وظيفة" />
    <nav className="flex flex-wrap gap-4 text-sm text-primary underline">
      <Link href="/dashboard/sanad/plans">باقات سند</Link><Link href="/dashboard/sanad/supply">الوظايف المتاحة</Link>
      <Link href="/dashboard/sanad/gateway">رقم بوابة سند</Link><Link href="/dashboard/sanad/sim">محاكي سند</Link>
      <Link href="/dashboard/sanad/tailor">تفصيل السيرة</Link><Link href="/dashboard/sanad/daily">متابعة اليوم</Link><Link href="/dashboard/sanad/allocations" aria-current="page">توزيع الوظائف</Link>
    </nav>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {notice && !forbidden && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
    {loading && <p role="status" className="text-sm text-muted-foreground">بيحمّل…</p>}
    {!forbidden && <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" disabled={pending} onClick={() => void load(state)}>حدّث البيانات</Button>
      {data && <><Button variant="outline" size="sm" disabled={pending} onClick={() => void plan()}>خطة تجريبية</Button>
        <Button size="sm" disabled={pending || !data.config.enabled} onClick={() => void run()}>وزّع دلوقتي</Button></>}
    </div>}
    {!forbidden && data && draft && <>
      <Card className="min-w-0">
        <CardHeader><CardTitle className="text-lg">حالة التوزيع</CardTitle></CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            <div className="space-y-2"><p className="text-xs text-muted-foreground">سند</p><div className="flex flex-wrap gap-2">
              <Badge variant="outline">{data.runtime.enabled ? 'شغّال' : 'موقوف'}</Badge>
              {data.runtime.dryRun && <Badge variant="outline">تجربة – مفيش إرسال</Badge>}</div></div>
            <label className="block space-y-1"><span className="text-xs text-muted-foreground">تشغيل التوزيع</span>
              <select className={field} disabled={pending} value={data.config.enabled ? 'on' : 'off'}
                onChange={e => void saveConfig({ ...data.config, enabled: e.target.value === 'on' }, false)}>
                <option value="off">موقوف</option><option value="on">شغّال</option></select></label>
            <div><p className="text-xs text-muted-foreground">يوم الرسالة</p><p className="mt-2">{formatDay(data.today.digestYmd)}</p></div>
            <div className="space-y-1 text-sm"><p className="text-xs text-muted-foreground">تشغيل اليوم</p>
              <Badge variant="outline">{data.today.run ? RUN_STATES[data.today.run.state] : 'لسه'}</Badge>
              <p>عدد التشغيلات: {data.today.run?.runs ?? 0}</p><p>وقت الانتهاء: {formatTime(data.today.run?.finishedAtMs ?? null)}</p></div>
          </div>
          {data.today.run?.summary && <div className="border-t pt-4"><Summary summary={data.today.run.summary} /></div>}
          <div className="flex flex-wrap gap-2 border-t pt-4">{(Object.keys(STATES) as AllocState[]).map(s => <Badge key={s} variant="outline">{STATES[s]}: {data.counts[s]}</Badge>)}
            <Badge variant={data.needsReview ? 'destructive' : 'outline'}>محتاج مراجعة: {data.needsReview}</Badge></div>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardHeader><div><Button variant="outline" size="sm" aria-expanded={settingsOpen} aria-controls="allocation-settings"
          disabled={pending} onClick={() => setSettingsOpen(open => !open)}>الإعدادات</Button></div></CardHeader>
        {settingsOpen && <CardContent id="allocation-settings" className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{NUMBER_FIELDS.map(({ key, label, min, max }) => <label key={key} className="block min-w-0 space-y-1">
            <span className="text-sm">{label}</span><Input dir="ltr" inputMode="numeric" /* type="number" renders Arabic-Indic digits under lang=ar */
              disabled={pending} value={draft[key]} onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
            <span className="text-xs text-muted-foreground">من {min} لـ {max}</span></label>)}</div>
          <p className="text-xs text-muted-foreground">كل المواعيد بتوقيت القاهرة؛ اكتب ساعة:دقيقة زي 08:45.</p>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{TIME_FIELDS.map(({ key, label }) => <label key={key} className="block min-w-0 space-y-1">
            <span className="text-sm">{label}</span><Input type="text" dir="ltr" placeholder="08:45" maxLength={5} disabled={pending}
              value={draft[key]} onChange={e => setDraft({ ...draft, [key]: e.target.value })} /></label>)}</div>
          <label className="block max-w-sm space-y-1"><span className="text-sm">ندخل المشتركين التجريبيين؟</span>
            <select className={field} disabled={pending} value={draft.includeTest ? 'yes' : 'no'} onChange={e => setDraft({ ...draft, includeTest: e.target.value === 'yes' })}>
              <option value="yes">اه</option><option value="no">لأ</option></select></label>
          {saveErrors.length > 0 && <ul role="alert" className="list-disc space-y-1 pr-5 text-sm text-destructive">{saveErrors.map((message, i) => <li key={i}>{message}</li>)}</ul>}
          <div className="flex flex-wrap gap-2"><Button size="sm" disabled={pending || !dirty} onClick={() => void save()}>احفظ</Button>
            <Button size="sm" variant="outline" disabled={pending || !dirty} onClick={() => { setDraft(toDraft(data.config)); setSaveErrors([]); setNotice(''); }}>رجّع زي ما كان</Button></div>
        </CardContent>}
      </Card>
      {preview && <Card className="min-w-0">
        <CardHeader><CardTitle className="text-lg">الخطة التجريبية</CardTitle><p className="text-sm text-muted-foreground">يوم الرسالة: {formatDay(preview.digestYmd)} – مفيش حجوزات اتكتبت.</p></CardHeader>
        <CardContent className="space-y-4">
          {preview.summary && <Summary summary={preview.summary} />}
          <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm">
            <thead><tr className="border-b text-right text-xs text-muted-foreground">{['الوظيفة', 'القناة', 'الدرجة', 'تجربة / حقيقي', 'الموافقة'].map(label => <th key={label} className="p-3 font-normal">{label}</th>)}</tr></thead>
            <tbody>{preview.assignments.map((a, i) => <tr key={`${a.convId}-${a.vacancyId}-${i}`} className="border-b align-top last:border-0">
              <td className="max-w-sm break-words p-3"><p>{a.title || 'وظيفة'}</p><p className="text-xs text-muted-foreground">{a.employerName || 'سرّية'}</p></td>
              <td className="p-3">{channelLabel(a.channel)}</td><td className="p-3">{a.score}</td><td className="p-3"><Badge variant="outline">{a.scope === 'test' ? 'تجربة' : 'حقيقي'}</Badge></td>
              <td className="p-3">{a.needsApproval ? 'محتاج موافقة العميل' : '—'}</td>
            </tr>)}{preview.assignments.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-muted-foreground">مفيش اقتراحات للتوزيع دلوقتي</td></tr>}</tbody>
          </table></div>
        </CardContent>
      </Card>}
      <Card className="min-w-0">
        <CardHeader><div className="flex flex-wrap items-center justify-between gap-3"><CardTitle className="text-lg">الحجوزات</CardTitle>
          <label className="flex items-center gap-2 text-sm"><span>الحالة</span><select className={`${field} w-40`} disabled={pending} value={state}
            onChange={e => setState(e.target.value as AllocState | '')}><option value="">الكل</option>
            {(Object.keys(STATES) as AllocState[]).map(s => <option key={s} value={s}>{STATES[s]}</option>)}</select></label></div>
          <p className="text-xs text-muted-foreground">آخر 100 حجز حسب الحالة المختارة</p></CardHeader>
        <CardContent><div className="overflow-x-auto"><table className="w-full min-w-[1000px] text-sm" aria-busy={loading}>
          <thead><tr className="border-b text-right text-xs text-muted-foreground">{['العميل', 'الوظيفة', 'القناة', 'الدرجة', 'الحالة', 'يوم الرسالة', 'إجراءات'].map(label => <th key={label} className="p-3 font-normal">{label}</th>)}</tr></thead>
          <tbody>{data.items.map(row => <tr key={row.allocId} className={`border-b align-top last:border-0 ${row.needsReview ? 'bg-amber-500/10' : ''}`}>
            <td className="max-w-48 break-words p-3">{row.customer.kind === 'gateway'
              ? row.customer.gatewayConversationId ? <Link className="text-primary underline" href={`/dashboard/whatsapp?conversation=${encodeURIComponent(row.customer.gatewayConversationId)}&channel=gateway`}>المحادثة</Link> : 'المحادثة مش متاحة'
              : <><p>{row.customer.label || 'عميل تجريبي'}</p><Badge variant="outline">محاكاة</Badge></>}
              <div className="mt-1"><Badge variant="outline">{row.scope === 'test' ? 'تجربة' : 'حقيقي'}</Badge></div></td>
            <td className="max-w-64 break-words p-3"><p>{row.title || 'وظيفة'}</p><p className="text-xs text-muted-foreground">{row.employerName || 'سرّية'}</p></td>
            <td className="max-w-56 p-3">{channelLabel(row.channel)}{row.channel === 'email' && row.applyInbox && <p dir="ltr" className="mt-1 break-all text-start text-xs text-muted-foreground">{row.applyInbox}</p>}
              {row.needsApproval && <p className="mt-1 text-xs text-muted-foreground">محتاج موافقة العميل</p>}</td>
            <td className="p-3">{row.score}</td><td className="max-w-56 p-3"><div className="flex flex-wrap gap-1"><Badge variant="outline">{STATES[row.state]}</Badge>
              {row.needsReview && <Badge variant="destructive">محتاج مراجعة</Badge>}</div>
              {row.releaseReason && <p className="mt-1 text-xs text-muted-foreground">{RELEASE_REASONS[row.releaseReason] ?? row.releaseReason}</p>}</td>
            <td className="whitespace-nowrap p-3">{formatDay(row.digestYmd)}</td>
            <td className="p-3"><div className="flex flex-wrap gap-2">{row.state === 'reserved' && <Button size="sm" variant="outline" disabled={pending} onClick={() => void act(row)}>إلغاء الحجز</Button>}
              {row.needsReview && <><Button size="sm" variant="outline" disabled={pending} onClick={() => void act(row, 'sent')}>اتبعت</Button>
                <Button size="sm" variant="outline" disabled={pending} onClick={() => void act(row, 'not_sent')}>ما اتبعتش</Button></>}</div></td>
          </tr>)}{data.items.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">مفيش حجوزات لسه</td></tr>}</tbody>
        </table></div></CardContent>
      </Card>
    </>}
  </div>;
}
