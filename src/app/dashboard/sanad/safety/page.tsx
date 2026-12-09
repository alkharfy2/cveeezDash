'use client';

// Arabic-only internal view. All reads and mutations use the admin API.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api-client';
import type { SafetyAdminView } from '@/lib/sanad/safety/admin';
import type { KillReason } from '@/lib/sanad/safety/kill';

const reasons: [KillReason, string][] = [['complaint', 'شكوى'], ['quality', 'مشكلة جودة'], ['payment', 'مشكلة دفع'],
  ['safety', 'أمان'], ['other', 'سبب تاني']];
const LEAVE_DRY_WORDS = 'إرسال حقيقي';
type Customer = SafetyAdminView['customers'][number];
type SafetyView = SafetyAdminView & { dogfood: { enabled: boolean; count: number }; staffTesters?: { count: number } };
function customerLabel(c: Customer['customer']) {
  return c.kind === 'sim' ? `محاكاة: ${c.label}` : `بوابة: ${c.gatewayConversationId ?? 'محادثة'} · ${c.session ?? '—'}`;
}
function Condition({ ok, label }: { ok: boolean; label: string }) {
  return <li className="flex items-center gap-2"><span aria-hidden>{ok ? '✅' : '⛔'}</span><span>{label}</span></li>;
}

export default function SanadSafetyPage() {
  const [data, setData] = useState<SafetyView | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [confirm, setConfirm] = useState<'unkill' | 'wet' | null>(null), [typed, setTyped] = useState('');
  const [reason, setReason] = useState<Record<string, KillReason>>({});
  const saving = useRef(false);
  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      const response = await apiFetch('/api/sanad/safety', { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setData(body);
    } catch (e) {
      setError(e instanceof Error && e.message === 'forbidden' ? 'الصفحة دي للأدمن بس.' : 'تعذر التحميل. حاول تاني.');
    } finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const post = async (payload: Record<string, unknown>) => {
    if (saving.current) return;
    saving.current = true; setBusy(true); setError(''); setConfirm(null); setTyped('');
    try {
      const response = await apiFetch('/api/sanad/safety', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload) });
      if (!response.ok && response.status !== 409) throw new Error();
      await load();
    } catch { setError('تعذر الحفظ. حدّث الصفحة وحاول تاني.'); }
    finally { saving.current = false; setBusy(false); }
  };
  const c = data?.conditions;
  return <div dir="rtl" className="mx-auto w-full min-w-0 max-w-[1400px] space-y-5 [overflow-wrap:anywhere]">
    <PageHeader title="أمان سند" description="إيقاف سند كله، إيقاف عميل واحد، والتجربة الجافة. كل تغيير بيتسجل باسم اللي عمله." />
    <nav className="flex flex-wrap gap-4 text-sm text-primary underline">
      <Link href="/dashboard/sanad/daily">متابعة اليوم</Link><Link href="/dashboard/sanad/allocations">توزيع الوظائف</Link>
      <Link href="/dashboard/sanad/plans">باقات سند</Link><Link href="/dashboard/sanad/gateway">رقم بوابة سند</Link>
    </nav>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {busy && <p role="status">جاري التحميل…</p>}
    {data && c && <>
      <p className="text-sm">تجربة الفريق بس: {data.dogfood.enabled ? 'شغّالة' : 'مقفولة'} · عدد معرّفات الفريق: {data.dogfood.count} · أرقام الفريق اللي بتفضل تستلم قوايم تجربة بعد التشغيل: {data.staffTesters?.count ?? 0}</p>
      <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-2">
        <Card><CardHeader><CardTitle>إيقاف الطوارئ (سند كله)</CardTitle></CardHeader><CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Badge variant={data.runtime.killed ? 'destructive' : 'outline'}>{data.runtime.killed ? 'سند موقوف دلوقتي' : 'مفيش إيقاف طوارئ'}</Badge>
            {c.envKill && <Badge variant="destructive">موقوف من إعدادات السيرفر</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">الإيقاف بيوصل لكل النسخ الشغالة قبل الرسالة أو الإيميل اللي بعده. أي رسالة بتتبعت في نفس اللحظة مش بتتلغي.</p>
          {c.docKill
            ? <Button variant="outline" disabled={busy} onClick={() => setConfirm('unkill')}>رجّع سند يشتغل</Button>
            : <Button variant="destructive" disabled={busy} onClick={() => void post({ action: 'runtime', key: 'killed', value: true })}>وقّف سند كله دلوقتي</Button>}
          {confirm === 'unkill' && <div role="alertdialog" aria-label="تأكيد التشغيل" className="space-y-3 rounded-md border p-3">
            <p>متأكد إن سبب الإيقاف اتحل؟ سند هيرجع يكمّل الشغل المتأجل.</p>
            <div className="flex flex-wrap gap-3"><Button disabled={busy} onClick={() => void post({ action: 'runtime', key: 'killed', value: false })}>أيوه، رجّعه</Button>
              <Button variant="outline" disabled={busy} onClick={() => setConfirm(null)}>رجوع</Button></div>
          </div>}
        </CardContent></Card>
        <Card><CardHeader><CardTitle>التجربة الجافة</CardTitle></CardHeader><CardContent className="space-y-3">
          <Badge variant="outline">{data.runtime.dryRun ? 'جاف: مفيش إرسال حقيقي' : 'الإرسال الحقيقي مسموح'}</Badge>
          <p className="text-sm">الإرسال الحقيقي محتاج الأربعة دول مع بعض:</p>
          <ul className="space-y-1 text-sm">
            <Condition ok={c.enabled} label="سند متفعّل على السيرفر" />
            <Condition ok={c.production} label="بيئة الإنتاج" />
            <Condition ok={c.envDryRunOff} label="إعداد السيرفر يسمح بالإرسال الحقيقي" />
            <Condition ok={c.docDryRunOff} label="المفتاح ده يسمح بالإرسال الحقيقي" />
          </ul>
          <ul className="space-y-1 text-sm">
            <Condition ok={c.liveDelivery} label="التوصيل اليومي للعملاء المشتركين اشتراك فعلي متفعّل على السيرفر" />
          </ul>
          {c.docDryRunOff
            ? <Button variant="outline" disabled={busy} onClick={() => void post({ action: 'runtime', key: 'dryRun', value: true })}>رجّعه جاف</Button>
            : <Button variant="outline" disabled={busy} onClick={() => setConfirm('wet')}>اسمح بالإرسال الحقيقي</Button>}
          {confirm === 'wet' && <div role="alertdialog" aria-label="تأكيد الإرسال الحقيقي" className="space-y-3 rounded-md border p-3">
            <p>اكتب «{LEAVE_DRY_WORDS}» للتأكيد. ده لوحده مش بيبعت حاجة طول ما إعداد السيرفر جاف.</p>
            <input aria-label="كلمة التأكيد" className="block w-full max-w-xs rounded-md border bg-background p-2" value={typed} onChange={e => setTyped(e.target.value)} />
            <div className="flex flex-wrap gap-3"><Button disabled={busy || typed.trim() !== LEAVE_DRY_WORDS}
              onClick={() => void post({ action: 'runtime', key: 'dryRun', value: false, confirm: 'real-sends' })}>أكّد</Button>
              <Button variant="outline" disabled={busy} onClick={() => setConfirm(null)}>رجوع</Button></div>
          </div>}
        </CardContent></Card>
      </div>
      <Card><CardHeader><CardTitle>إيقاف عميل واحد</CardTitle></CardHeader><CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">العميل الموقوف مش بيوصله أي رسالة أو إيميل أو ملف من سند. رسايله بتتسجل، و«وقف» و«امسح بياناتي» بيشتغلوا عادي. الرسايل اللي كانت مستنية بتتلغي، والإيميلات اللي وافق عليها بتستنى لحد ما ترجّعه.</p>
        {data.customers.length ? <div className="space-y-2">{data.customers.map(row => <div key={row.convId}
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3">
          <div className="min-w-0 space-y-1"><p>{customerLabel(row.customer)}</p>
            <div className="flex flex-wrap gap-2">
              {row.killed && <Badge variant="destructive">موقوف · {reasons.find(([key]) => key === row.reason)?.[1] ?? 'سبب تاني'}</Badge>}
              {row.subscribed ? <Badge variant="outline">مشترك</Badge> : <Badge variant="outline">مش مشترك</Badge>}
              {row.test && <Badge variant="outline">اختبار</Badge>}
            </div></div>
          {row.killed
            ? <Button variant="outline" disabled={busy} onClick={() => void post({ action: 'customer', convId: row.convId, killed: false })}>رجّعه</Button>
            : <div className="flex flex-wrap items-center gap-2">
              <select aria-label="سبب الإيقاف" className="rounded-md border bg-background p-2 text-sm" value={reason[row.convId] ?? 'other'}
                onChange={e => setReason(prev => ({ ...prev, [row.convId]: e.target.value as KillReason }))}>
                {reasons.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
              <Button variant="destructive" disabled={busy}
                onClick={() => void post({ action: 'customer', convId: row.convId, killed: true, reason: reason[row.convId] ?? 'other' })}>وقّفه</Button>
            </div>}
        </div>)}</div> : <p>مفيش مشتركين دلوقتي.</p>}
        {data.truncated && <p className="text-sm">المعروض أول 200 مشترك و200 عميل موقوف.</p>}
      </CardContent></Card>
    </>}
  </div>;
}
