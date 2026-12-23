'use client';

// Arabic-only internal admin tool, like Sanad's supply, simulator and gateway pages.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { apiFetch } from '@/lib/api-client';
import { SANAD_TRACK_IDS, SANAD_TRACK_LABEL_AR, SANAD_TRACK_PLAN_PREFIX, type SanadTrack } from '@/lib/sanad/tracks';
import type { PaymentMethod, PaymentMethodId } from '@/lib/sanad/plans/types';

type Track = SanadTrack;
interface Plan { id: string; track: Track; labelAr: string; priceEgp: number | null; durationDays: number; returning: boolean; active: boolean;
  trial?: { jobs: number; maxExtensions: number } }
interface Config {
  paymentInstructionsAr: string;
  /** Missing = not known here: a save without the key keeps the stored methods, a save with [] deletes them. */
  paymentMethods?: PaymentMethod[];
  freePreview: { maxExtractionAttempts: number; maxReplacementUploads: number; llmMonthlyMicroUsd: number; jsearchMonthlyRequests: number };
  version: 1; plans: Plan[]; seats: Record<Track, number | null>;
  guarantee: { target: Record<Track, number>; extendStepDays: number; guarantee2ApprovedSends: number };
  updatedBy: string | null; updatedAtMs: number | null;
}
interface SubscriptionRow {
  convId: string; transport: 'gateway' | 'sim'; test: boolean; status: 'active' | 'expired' | 'ended'; track: Track | null;
  planId: string | null; endsAtMs: number | null; expiredAtMs: number | null;
  flags: { guaranteeExtended?: boolean; guarantee2?: 'due' | 'granted' };
  guarantee: { target: number; count: number } | null; clientName: string | null; gatewayConversationId: string | null; stage: string | null;
}
interface Snapshot {
  config: Config; defaultsUsed: boolean; invalidConfig: boolean; seats: Record<Track, { held: number; cap: number | null }>;
  subscriptions: SubscriptionRow[];
  waitlist: { convId: string; track: Track; atMs: number; clientName: string | null; gatewayConversationId: string | null }[];
  pendingActivations: { activationId: string; status: string; abandonedReason?: string | null; planId: string; labelAr: string; priceEgp: number | null;
    paymentMethod: string | null; gatewayConversationId: string | null; createdAtMs: number; by: { name: string | null } }[];
  audit: { byName: string; atMs: number }[];
}
const TRACK: Record<Track, string> = SANAD_TRACK_LABEL_AR;
/** What the monthly guarantee counts per track (engineering: email sends; the rest: kits or sends). */
const GUARANTEE_UNIT = (t: Track) => t === 'engineering' ? 'تقديمات بالإيميل في الشهر' : 'وظايف بملف مفصّل أو إيميل';
const STATUS: Record<SubscriptionRow['status'], string> = { active: 'نشط', expired: 'خلص', ended: 'اتلغى' };
const PENDING: Record<string, string> = { needs_review: 'محتاج مراجعة المسؤول – سجل البيع محفوظ؛ متسجّلش دفع جديد', awaiting_approval: 'مستني موافقة الأدمن', reserved: 'محجوز – لسه البيع', sale_recorded: 'البيع اتسجل', subscribed: 'مستني رسالة سند', abandoned: 'الطلب اترفض أو اتلغى' };
const PAYMENT: Record<string, string> = { vodafone_cash: 'فودافون كاش', e_wallet: 'محفظة إلكترونية', kashier: 'كاشير', other: 'طريقة تانية' };
/** What «إضافة طريقة» starts from. The bracket stands for the owner's account; a save is refused while it is there (`noAccount`). */
const METHOD: Record<PaymentMethodId, { labelAr: string; textAr: string }> = {
  vodafone_cash: { labelAr: 'فودافون كاش', textAr: 'حوّل {amount} على رقم فودافون كاش ده 👇\n[اكتب الرقم هنا]' },
  instapay: { labelAr: 'إنستاباي', textAr: 'حوّل {amount} على إنستاباي 👇\n[اكتب عنوان إنستاباي أو اللينك هنا]' },
  card: { labelAr: 'فيزا أو ماستركارد', textAr: 'ادفع {amount} بالكارت من اللينك ده 👇\n[اكتب لينك الدفع هنا]' },
  bank: { labelAr: 'تحويل بنكي', textAr: 'حوّل {amount} على الحساب البنكي ده 👇\n[اكتب اسم البنك ورقم الحساب واسم صاحبه هنا]' },
};
const METHOD_IDS = Object.keys(METHOD) as PaymentMethodId[];
/** The skeleton as it came, or a text with no number, address or link in it: the customer would have nowhere to pay. */
const noAccount = (text: string) => text.includes('[اكتب') || !/[\d٠-٩@/]/.test(text);
const ERRORS: Record<string, string> = {
  self_approval: 'مينفعش توافق على طلبك بنفسك؛ لازم أدمن تاني.', already_approved: 'الطلب ده اتوافق عليه خلاص.',
  subscription_changed: 'حالة الاشتراك اتغيّرت. ارفض الطلب ده واطلب من المشرف يعمل طلب جديد.',
  no_seat: 'مفيش مكان فاضي دلوقتي.', sale_failed: 'تعذر تسجيل البيع. كمّل التفعيل من المحادثة.',
  stopped: 'التفعيل متوقف على المحادثة دي.', runtime_disabled: 'سند متوقف أو في وضع التجربة دلوقتي.',
  forbidden: 'الصفحة دي للأدمن بس.', not_active: 'الاشتراك مش نشط.', other_activation_pending: 'فيه تفعيل لسه بيكمّل على المحادثة دي.',
  activation_in_progress: 'الاشتراك لسه شغال: فيه تفعيل أو تجديد مش مكتمل عليه. كمّله أو راجعه من المحادثة الأول، وبعدين أنهِ الاشتراك.',
  guarantee2_not_due: 'ضمان 2 مش مستحق.', invalid_days: 'عدد الأيام لازم يكون من 1 لـ 90.', invalid_reason: 'السبب طويل (200 حرف بالكتير).',
  period_limit: 'الاشتراك وصل لأقصى عدد فترات.', no_subscription: 'مفيش اشتراك.', invalid_extension: 'بيانات المدّ مش صحيحة.',
};
// One formatter for the page (a formatter per call leaked memory on the server before).
const dateFormat = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'numeric', year: 'numeric' });
const dateTimeFormat = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit' });
const field = 'w-full min-w-0 rounded-md border bg-background px-2 py-1.5 text-sm';
const numberOrNull = (value: string): number | null => value.trim() === '' ? null : Number(value);

function NumberField({ label, value, onChange, placeholder }: { label: string; value: number | null; onChange(v: number | null): void; placeholder?: string }) {
  return <label className="block min-w-0 space-y-1"><span className="text-xs text-muted-foreground">{label}</span>
    <input className={field} inputMode="numeric" dir="ltr" value={value === null || Number.isNaN(value) ? '' : String(value)}
      placeholder={placeholder} onChange={e => onChange(numberOrNull(e.target.value))} /></label>;
}

/** The order of the list is the number the customer sends. */
function PaymentMethodsEditor({ methods, onChange }: { methods: PaymentMethod[] | undefined; onChange(next: PaymentMethod[]): void }) {
  const list = methods ?? [], unused = METHOD_IDS.filter(id => !list.some(m => m.id === id));
  const patch = (index: number, change: Partial<PaymentMethod>) => onChange(list.map((m, i) => i === index ? { ...m, ...change } : m));
  const move = (from: number, to: number) => { const next = [...list]; next.splice(to, 0, ...next.splice(from, 1)); onChange(next); };
  return <section aria-labelledby="payment-methods" className="space-y-3 border-t pt-4">
    <div className="space-y-1">
      <h3 id="payment-methods" className="text-sm font-medium">طرق الدفع</h3>
      <p className="text-xs text-muted-foreground">العميل بيختار رقم الطريقة، وبيوصله نصّها هي بس. <bdi dir="ltr">{'{amount}'}</bdi> بيتبدّل بالسعر لوحده، وطلب صورة التحويل بيتضاف لوحده.</p>
      {!methods && <p className="text-xs text-destructive">لو فيه طرق محفوظة فهي مش ظاهرة هنا، وهتفضل زي ما هي طول ما ماضفتش طريقة.</p>}
    </div>
    {list.length > 0 && <ol className="space-y-3">{list.map((m, i) => {
      const name = m.labelAr.trim() || METHOD[m.id].labelAr;
      return <li key={m.id} className="grid min-w-0 gap-3 rounded-md border p-3 md:grid-cols-[15rem_minmax(0,1fr)]">
        <div className="min-w-0 space-y-2">
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">رقم {i + 1} في القايمة – الاسم</span>
            <input className={field} maxLength={40} value={m.labelAr} onChange={e => patch(i, { labelAr: e.target.value })} /></label>
          <div className="flex gap-2">
            <Button size="icon" variant="outline" aria-label={`طلّع «${name}» لفوق`} disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp /></Button>
            <Button size="icon" variant="outline" aria-label={`نزّل «${name}» لتحت`} disabled={i === list.length - 1} onClick={() => move(i, i + 1)}><ArrowDown /></Button>
            <Button size="icon" variant="outline" aria-label={`امسح «${name}»`} onClick={() => onChange(list.filter((_, n) => n !== i))}><Trash2 /></Button>
          </div>
        </div>
        <label className="block min-w-0 space-y-1"><span className="text-xs text-muted-foreground">النص اللي بيوصل العميل لما يختارها</span>
          <textarea className={`${field} min-h-[6rem] [field-sizing:content]`} rows={4} maxLength={600} value={m.textAr} onChange={e => patch(i, { textAr: e.target.value })} /></label>
      </li>;
    })}</ol>}
    {unused.length > 0 && <div role="group" aria-label="إضافة طريقة دفع" className="flex flex-wrap items-center gap-2">
      <span className="text-sm">إضافة طريقة:</span>
      {unused.map(id => <Button key={id} size="sm" variant="outline" onClick={() => onChange([...list, { id, ...METHOD[id] }])}>{METHOD[id].labelAr}</Button>)}
    </div>}
  </section>;
}

export default function SanadPlansPage() {
  const [data, setData] = useState<Snapshot | null>(null), [draft, setDraft] = useState<Config | null>(null);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [saveErrors, setSaveErrors] = useState<string[]>([]), [saved, setSaved] = useState(false);
  const [extend, setExtend] = useState<{ convId: string; days: string; reason: string; opId: string } | null>(null);
  const [confirmEnd, setConfirmEnd] = useState<string | null>(null);
  const [newTrack, setNewTrack] = useState<Track>('engineering');
  const alive = useRef(true);
  const load = useCallback(async () => {
    const response = await apiFetch('/api/sanad/plans', { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    // An unreadable stored config arrives as the defaults: their empty list is not the owner's, and saving it would delete the stored accounts.
    if (body.invalidConfig) delete body.config.paymentMethods;
    if (alive.current) { setData(body); setDraft(structuredClone(body.config)); }
  }, []);
  useEffect(() => {
    alive.current = true;
    void load().catch(e => setError(ERRORS[e.message] ?? 'تعذر تحميل الباقات.')).finally(() => setLoading(false));
    return () => { alive.current = false; };
  }, [load]);
  const dirty = useMemo(() => !!data && !!draft && JSON.stringify(data.config) !== JSON.stringify(draft), [data, draft]);
  const savedIds = useMemo(() => new Set(data?.config.plans.map(p => p.id) ?? []), [data]);
  const planLabel = (id: string | null) => data?.config.plans.find(p => p.id === id)?.labelAr ?? id ?? '—';
  const setPlan = (index: number, patch: Partial<Plan>) => setDraft(d => d && { ...d, plans: d.plans.map((p, i) => i === index ? { ...p, ...patch } : p) });
  function addPlan(track: Track) {
    setDraft(d => {
      if (!d) return d;
      const prefix = SANAD_TRACK_PLAN_PREFIX[track];
      let n = 1; while (d.plans.some(p => p.id === `${prefix}${n}`)) n++;
      return { ...d, plans: [...d.plans, { id: `${prefix}${n}`, track, labelAr: `سند ${TRACK[track]} – باقة جديدة`, priceEgp: null, durationDays: 30, returning: false, active: true }] };
    });
  }
  async function post(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    setBusy(true); setError('');
    try {
      const response = await apiFetch('/api/sanad/plans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) {
        if (result.error === 'invalid_config' && Array.isArray(result.errors)) setSaveErrors(result.errors);
        else setError(ERRORS[result.error] ?? 'تعذر تنفيذ الطلب. حاول تاني.');
        return null;
      }
      return result;
    } catch { setError('تعذر الاتصال بالخادم.'); return null; }
    finally { if (alive.current) setBusy(false); }
  }
  async function save() {
    if (!draft) return;
    setSaveErrors([]); setSaved(false);
    // JSON turns NaN into null, which the server reads as "no price" / "no seat limit": refuse it here instead.
    const bad = (v: number | null, nullable: boolean) => v === null ? !nullable : !Number.isInteger(v);
    const local = [
      ...draft.plans.flatMap(p => [bad(p.priceEgp, true) ? `سعر "${p.labelAr}" لازم يكون رقم صحيح أو فاضي` : '',
        bad(p.durationDays, false) ? `أيام "${p.labelAr}" لازم تكون رقم صحيح` : '',
        p.trial && (bad(p.trial.jobs, false) || bad(p.trial.maxExtensions, false)) ? `ضمان تجربة "${p.labelAr}" لازم يكون أرقام صحيحة` : '']),
      ...SANAD_TRACK_IDS.map(t => bad(draft.seats[t], true) ? `أماكن «${TRACK[t]}» لازم تكون رقم صحيح أو فاضية` : ''),
      ...SANAD_TRACK_IDS.map(t => bad(draft.guarantee.target[t], false) ? `ضمان «${TRACK[t]}» لازم يكون رقم صحيح` : ''),
      ...Object.values(draft.freePreview).map(v => bad(v, false) ? 'حدود المعاينة لازم تكون أرقام صحيحة' : ''),
      bad(draft.guarantee.extendStepDays, false) ? 'أيام المدّ لازم تكون رقم صحيح' : '',
      bad(draft.guarantee.guarantee2ApprovedSends, false) ? 'رقم ضمان 2 لازم يكون رقم صحيح' : '',
      ...(draft.paymentMethods ?? []).map(m => noAccount(m.textAr) ? `نص طريقة الدفع «${m.labelAr.trim() || METHOD[m.id].labelAr}» لسه من غير رقم حساب أو لينك؛ اكتبه مكان الكلام اللي بين القوسين` : ''),
    ].filter(Boolean);
    if (local.length) { setSaveErrors(local); return; }
    if (await post({ action: 'save', config: draft })) { await load(); setSaved(true); }
  }
  async function act(body: Record<string, unknown>) {
    const result = await post(body);
    if (result) { setExtend(null); setConfirmEnd(null); }
    if (result || body.action === 'approve_activation' || body.action === 'reject_activation') await load();
  }
  if (loading) return <div dir="rtl" className="p-6 text-sm text-muted-foreground">بيحمّل…</div>;
  return <div dir="rtl" className="mx-auto max-w-6xl space-y-5 p-4 md:p-6">
    <PageHeader title="باقات سند" description="الأسعار والأماكن والضمان، والمشتركين وقائمة الانتظار. السعر بيتحدد من هنا بس." />
    <nav className="flex flex-wrap gap-4 text-sm text-primary underline">
      <Link href="/dashboard/sanad/supply">الوظايف المتاحة</Link><Link href="/dashboard/sanad/sim">محاكي سند</Link>
      <Link href="/dashboard/sanad/gateway">رقم بوابة سند</Link>
      <Link href="/dashboard/sanad/tailor">تفصيل السيرة</Link><Link href="/dashboard/sanad/daily">متابعة اليوم</Link><Link href="/dashboard/sanad/allocations">توزيع الوظائف</Link>
    </nav>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {draft && data && <>
      {data.defaultsUsed && !data.invalidConfig && <p className="rounded-md border bg-muted p-3 text-sm">دي الإعدادات المبدئية؛ لسه محدش حفظ إعدادات. أول «احفظ» بيثبّتها.</p>}
      {data.invalidConfig && <p role="alert" className="rounded-md border border-destructive p-3 text-sm">الإعدادات المحفوظة مش صحيحة؛ شغّالين بالإعدادات المبدئية. راجعها واحفظ من جديد.</p>}
      <Card className="min-w-0">
        <CardHeader><CardTitle className="text-lg">الباقات والأسعار</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead><tr className="border-b text-right text-xs text-muted-foreground">
                <th className="p-2 font-normal">الاسم</th><th className="p-2 font-normal">التخصص</th><th className="w-28 p-2 font-normal">السعر (جنيه)</th>
                <th className="w-20 p-2 font-normal">الأيام</th><th className="w-36 p-2 font-normal">تجديد / عميل سابق</th><th className="w-28 p-2 font-normal">الحالة</th>
              </tr></thead>
              <tbody>{draft.plans.map((p, i) => <tr key={p.id} className="border-b align-top last:border-0">
                <td className="p-2"><input className={field} value={p.labelAr} maxLength={60} onChange={e => setPlan(i, { labelAr: e.target.value })} />
                  {p.active && p.priceEgp === null && <p className="mt-1 text-xs text-destructive">السعر مش متحدد – مش هيتباع</p>}
                  {!p.returning && <label className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                    <input type="checkbox" checked={!!p.trial} onChange={e => setPlan(i, { trial: e.target.checked ? { jobs: 7, maxExtensions: 1 } : undefined })} />
                    تجربة: مرة واحدة للعميل، وبتبدأ من أول قايمة وظايف</label>}
                  {p.trial && <div className="mt-1 grid grid-cols-2 gap-2">
                    <NumberField label="ضمان: وظايف في القوايم" value={p.trial.jobs} onChange={v => setPlan(i, { trial: { ...p.trial!, jobs: v ?? NaN } })} />
                    <NumberField label="مرات المدّ لو ماكملش" value={p.trial.maxExtensions} onChange={v => setPlan(i, { trial: { ...p.trial!, maxExtensions: v ?? NaN } })} />
                  </div>}</td>
                <td className="p-2">{savedIds.has(p.id) ? <span className="inline-block py-1.5">{TRACK[p.track]}</span>
                  : <select className={field} value={p.track} onChange={e => setPlan(i, { track: e.target.value as Track })}>
                    {SANAD_TRACK_IDS.map(t => <option key={t} value={t}>{TRACK[t]}</option>)}</select>}</td>
                <td className="p-2"><input className={field} inputMode="numeric" dir="ltr" placeholder="مش متحدد"
                  value={p.priceEgp === null ? '' : String(p.priceEgp)} onChange={e => setPlan(i, { priceEgp: numberOrNull(e.target.value) })} /></td>
                <td className="p-2"><input className={field} inputMode="numeric" dir="ltr" value={Number.isNaN(p.durationDays) ? '' : String(p.durationDays)}
                  onChange={e => setPlan(i, { durationDays: Number(e.target.value) })} /></td>
                <td className="p-2"><select className={field} value={p.returning ? 'yes' : 'no'} onChange={e => setPlan(i, e.target.value === 'yes' ? { returning: true, trial: undefined } : { returning: false })}>
                  <option value="no">لا</option><option value="yes">أيوه</option></select></td>
                <td className="p-2"><select className={field} value={p.active ? 'on' : 'off'} onChange={e => setPlan(i, { active: e.target.value === 'on' })}>
                  <option value="on">مفعّلة</option><option value="off">موقوفة</option></select></td>
              </tr>)}</tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select className={`${field} w-auto`} aria-label="تخصص الباقة الجديدة" value={newTrack} onChange={e => setNewTrack(e.target.value as Track)}>
              {SANAD_TRACK_IDS.map(t => <option key={t} value={t}>{TRACK[t]}</option>)}</select>
            <Button size="sm" variant="outline" onClick={() => addPlan(newTrack)}>إضافة باقة {TRACK[newTrack]}</Button>
          </div>
          <p className="text-xs text-muted-foreground">السعر بيتسجّل وقت التفعيل؛ تغييره مش بيغيّر اشتراكات اتفعّلت قبل كده. الباقة مبتتمسحش — وقّفها بدل كده.</p>
          {/* Unknown here and nothing added: still unknown, not «delete them all». */}
          <PaymentMethodsEditor methods={draft.paymentMethods} onChange={next =>
            setDraft(d => d && { ...d, paymentMethods: next.length || data.config.paymentMethods ? next : undefined })} />
          <label className="block space-y-1 border-t pt-4">
            <span className="text-sm">تعليمات الدفع (احتياطي)</span>
            <textarea className={field} rows={5} maxLength={2000} value={draft.paymentInstructionsAr}
              onChange={e => setDraft(d => d && { ...d, paymentInstructionsAr: e.target.value })} />
          </label>
          <p className="text-xs text-muted-foreground">النص ده بيتبعت بس لو مفيش طرق دفع فوق: سند بيبعته كله مع سعر باقات تخصص العميل ويطلب صورة التحويل. لو الاتنين فاضيين أو السعر مش متحدد، هيحوّل للفريق. تأكيد الدفع وتفعيل الاشتراك مسؤولية الفريق.</p>
        </CardContent>
      </Card>
      <div className="grid min-w-0 gap-5 md:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader><CardTitle className="text-lg">الأماكن</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">{SANAD_TRACK_IDS.map(t => <div key={t} className="flex min-w-0 items-end gap-3">
            <div className="min-w-0 flex-1"><NumberField label={`أماكن «${TRACK[t]}»`} value={draft.seats[t]} placeholder="بدون حد"
              onChange={v => setDraft(d => d && { ...d, seats: { ...d.seats, [t]: v } })} /></div>
            <p className="shrink-0 pb-2 text-sm text-muted-foreground">محجوز {data.seats[t]?.held ?? 0}</p>
          </div>)}</CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader><CardTitle className="text-lg">الضمان</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {SANAD_TRACK_IDS.map(t => <NumberField key={t} label={`${TRACK[t]}: ${GUARANTEE_UNIT(t)}`} value={draft.guarantee.target[t]}
              onChange={v => setDraft(d => d && { ...d, guarantee: { ...d.guarantee, target: { ...d.guarantee.target, [t]: v ?? NaN } } })} />)}
            <NumberField label="أيام المدّ لو الضمان ماكملش" value={draft.guarantee.extendStepDays}
              onChange={v => setDraft(d => d && { ...d, guarantee: { ...d.guarantee, extendStepDays: v ?? NaN } })} />
            <NumberField label="ضمان 2: تقديمات موافق عليها من غير مقابلة" value={draft.guarantee.guarantee2ApprovedSends}
              onChange={v => setDraft(d => d && { ...d, guarantee: { ...d.guarantee, guarantee2ApprovedSends: v ?? NaN } })} />
          </CardContent>
        </Card>
      </div>
      <Card className="min-w-0">
        <CardHeader><CardTitle className="text-lg">حدود المعاينة المجانية</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {([
            ['maxExtractionAttempts', 'محاولات قراءة السيرة لكل رقم (من 1 لـ 20)'],
            ['maxReplacementUploads', 'مرات تبديل السيرة لكل رقم (من 0 لـ 20)'],
            ['llmMonthlyMicroUsd', 'ميزانية الذكاء الاصطناعي الشهرية بالمايكرو دولار (من 0 لـ 30000000؛ الدولار = مليون)'],
            ['jsearchMonthlyRequests', 'طلبات البحث المجانية في دورة الشهر (من 0 لـ 200)'],
          ] as const).map(([key, label]) => <NumberField key={key} label={label} value={draft.freePreview[key]}
            onChange={v => setDraft(d => d && { ...d, freePreview: { ...d.freePreview, [key]: v ?? NaN } })} />)}
          <p className="text-xs text-muted-foreground sm:col-span-2">كل رقم ليه معاينة مجانية واحدة. الحدود دي لمحاولاتها، والميزانية مشتركة بين كل المعاينات. تغييرها مش بيصفّر الاستخدام اللي اتسجّل.</p>
        </CardContent>
      </Card>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={busy || !dirty} onClick={() => void save()}>{busy ? 'بيحفظ…' : 'احفظ'}</Button>
        {dirty && <Button variant="outline" disabled={busy} onClick={() => { setDraft(structuredClone(data.config)); setSaveErrors([]); }}>رجّع زي ما كان</Button>}
        {saved && !dirty && <span role="status" className="text-sm text-muted-foreground">اتحفظ ✓</span>}
        {data.audit[0] && <span className="text-xs text-muted-foreground">آخر تعديل: {data.audit[0].byName} – {dateTimeFormat.format(data.audit[0].atMs)}</span>}
      </div>
      {saveErrors.length > 0 && <ul role="alert" className="list-disc space-y-1 pr-5 text-sm text-destructive">{saveErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>}

      <Card className="min-w-0">
        <CardHeader><CardTitle className="text-lg">المشتركين</CardTitle></CardHeader>
        <CardContent>{data.subscriptions.length === 0 ? <p className="text-sm text-muted-foreground">مفيش مشتركين لسه.</p> :
          <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-sm">
            <thead><tr className="border-b text-right text-xs text-muted-foreground">
              <th className="p-2 font-normal">العميل</th><th className="p-2 font-normal">الباقة</th><th className="p-2 font-normal">الحالة</th>
              <th className="p-2 font-normal">لحد</th><th className="p-2 font-normal">الضمان</th><th className="p-2 font-normal">إجراءات</th>
            </tr></thead>
            <tbody>{data.subscriptions.map(s => <tr key={s.convId} className="border-b align-top last:border-0">
              <td className="p-2">{s.gatewayConversationId
                ? <Link className="text-primary underline" href={`/dashboard/whatsapp?conversation=${encodeURIComponent(s.gatewayConversationId)}&channel=gateway`}>{s.clientName || 'محادثة'}</Link>
                : <span>{s.clientName || '—'}</span>}
                {s.track && <p className="text-xs text-muted-foreground">{TRACK[s.track]}</p>}</td>
              <td className="p-2">{planLabel(s.planId)}</td>
              <td className="p-2"><div className="flex flex-wrap gap-1">
                <Badge variant={s.status === 'active' ? 'secondary' : 'outline'}>{STATUS[s.status]}</Badge>
                {s.test && <Badge variant="outline">تجربة</Badge>}</div></td>
              <td className="p-2 whitespace-nowrap">{s.endsAtMs ? dateFormat.format(s.endsAtMs) : '—'}</td>
              <td className="p-2">{s.guarantee ? `${s.guarantee.count} من ${s.guarantee.target}` : '—'}
                <div className="text-xs text-muted-foreground">{[s.flags.guaranteeExtended && 'الضمان اتمد',
                  s.flags.guarantee2 === 'due' && 'ضمان 2 مستحق', s.flags.guarantee2 === 'granted' && 'ضمان 2 اتمنح'].filter(Boolean).join(' · ')}</div></td>
              <td className="p-2">{s.status !== 'active' ? null : extend?.convId === s.convId
                ? <div className="flex min-w-[260px] flex-wrap items-end gap-2">
                  <div className="w-20"><NumberField label="أيام" value={numberOrNull(extend.days)} onChange={v => setExtend({ ...extend, days: v === null ? '' : String(v) })} /></div>
                  <label className="block min-w-0 flex-1 space-y-1"><span className="text-xs text-muted-foreground">السبب</span>
                    <input className={field} maxLength={200} value={extend.reason} onChange={e => setExtend({ ...extend, reason: e.target.value })} /></label>
                  <Button size="sm" disabled={busy || !extend.days} onClick={() => void act({ action: 'extend', convId: s.convId, days: Number(extend.days), reasonAr: extend.reason, opId: extend.opId })}>تأكيد</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setExtend(null)}>إلغاء</Button></div>
                : confirmEnd === s.convId
                ? <div className="flex flex-wrap items-center gap-2"><span className="text-xs">ينتهي دلوقتي؟</span>
                  <Button size="sm" variant="destructive" disabled={busy} onClick={() => void act({ action: 'end', convId: s.convId })}>أيوه، انهيه</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmEnd(null)}>لا</Button></div>
                : <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => { setConfirmEnd(null); setExtend({ convId: s.convId, days: '7', reason: '', opId: crypto.randomUUID() }); }}>مدّ أيام</Button>
                  {s.flags.guarantee2 === 'due' && <Button size="sm" variant="outline" disabled={busy} onClick={() => void act({ action: 'grant_guarantee2', convId: s.convId })}>منحة شهر (ضمان 2)</Button>}
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => { setExtend(null); setConfirmEnd(s.convId); }}>إنهاء الاشتراك</Button></div>}</td>
            </tr>)}</tbody>
          </table></div>}</CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader><CardTitle className="text-lg">قائمة الانتظار</CardTitle></CardHeader>
        <CardContent>{data.waitlist.length === 0 ? <p className="text-sm text-muted-foreground">القائمة فاضية.</p> :
          <ul className="divide-y text-sm">{data.waitlist.map(w => <li key={w.convId} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>{w.gatewayConversationId
              ? <Link className="text-primary underline" href={`/dashboard/whatsapp?conversation=${encodeURIComponent(w.gatewayConversationId)}&channel=gateway`}>{w.clientName || 'محادثة'}</Link>
              : w.clientName || '—'} · {TRACK[w.track]} · من {dateFormat.format(w.atMs)}</span>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void act({ action: 'remove_waitlist', convId: w.convId })}>شيل من القائمة</Button>
          </li>)}</ul>}</CardContent>
      </Card>

      {data.pendingActivations.length > 0 && <Card className="min-w-0">
        <CardHeader><CardTitle className="text-lg">طلبات التفعيل</CardTitle></CardHeader>
        <CardContent><ul className="divide-y text-sm">{data.pendingActivations.map(a => <li key={a.activationId} className="py-2">
          {a.labelAr} · {a.abandonedReason === 'approval_lapsed' ? 'الطلب ده اتلغى لأنه ماتراجعش خلال 24 ساعة' : PENDING[a.status] ?? a.status} · {a.by.name ?? ''} · {dateTimeFormat.format(a.createdAtMs)}
          <p className="text-xs text-muted-foreground">{a.priceEgp ?? '—'} جنيه · {PAYMENT[a.paymentMethod ?? ''] ?? '—'}</p>
          <span className="text-xs text-muted-foreground" dir="ltr"> ({a.activationId.slice(4, 12)})</span>
          {a.gatewayConversationId && <Link className="mr-2 text-primary underline" href={`/dashboard/whatsapp?conversation=${encodeURIComponent(a.gatewayConversationId)}&channel=gateway`}>افتح المحادثة</Link>}
          {a.status === 'awaiting_approval' && <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void act({ action: 'approve_activation', activationId: a.activationId })}>وافق وفعّل</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void act({ action: 'reject_activation', activationId: a.activationId })}>ارفض</Button>
          </div>}
        </li>)}</ul>
        <p className="mt-2 text-xs text-muted-foreground">طلبات المشرفين مستنية موافقة أدمن تاني. بعد الموافقة التفعيل بيكمّل، ولو اتعطّل استخدم زرار «كمّل» في المحادثة.</p></CardContent>
      </Card>}
    </>}
  </div>;
}
