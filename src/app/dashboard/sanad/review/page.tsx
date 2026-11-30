'use client';

// Arabic-only internal view for the Sanad quality reviewers (آيات, آية) and admins. All data flows through the API.
import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api-client';

type Label = { kind: 'gateway'; gatewayConversationId: string | null; session: string | null } | { kind: 'sim'; label: string } | undefined;
interface QueueItem { applicationId: string; channel: 'email' | 'kit'; scope: 'live' | 'test'; reviewReasons: string[]; customer: Label;
  approvedByCustomer: boolean; waitingMs: number; title: string; employer: string | null; validationOk: boolean }
interface JobItem { postingId: string; source: string | null; publisher: string | null; title: string; employerName: string | null;
  disposition: string | null; channel: string | null; reasons: string[]; applyEmail: string | null; applyUrl: string | null;
  ageLabel: string | null; description: string }
interface View { admin: boolean; queue: { items: QueueItem[]; truncated: boolean }; jobs: { items: JobItem[]; done: number };
  config: { onDutyFromLocal: string; onDutyUntilLocal: string; samplePct: number; jobSamplePct: number; reviewerCount: number; reviewerUids?: string[]; humanReview?: boolean };
  staff?: { uid: string; name: string; role: string }[] }
interface Detail { id: string; channel: 'email' | 'kit'; contentHash: string; reviewReasons: string[]; scope: string;
  email: { subject: { text: string }; body: { text: string } } | null; kit: { cover: { text: string }; applyUrl: string } | null;
  validation: { ok: boolean } | null; pdfUrl: string | null; pageCount: number | null;
  post: { title: string; employerName: string | null; city: string | null; applyEmail: string | null; applyUrl: string | null; description: string } | null;
  masterClauses: { id: string; kind: string; text: string }[] }

const reasonLabels: Record<string, string> = { first_three: 'من أول 3 سير للعميل', sample: 'عينة عشوائية 5%',
  master_unverified: 'السيرة الأساسية من صورة أو فويس', translation: 'ترجمة' };
const rejectReasons: [string, string][] = [['invented_claim', 'فيها معلومة مش في سيرة العميل'], ['wrong_match', 'الوظيفة مش مناسبة له'],
  ['bad_pdf', 'شكل الملف فيه مشكلة'], ['bad_email', 'الإيميل فيه مشكلة'], ['language', 'مشكلة لغة'], ['other', 'سبب تاني']];
const jobReasons: [string, string][] = [['not_a_job', 'مش وظيفة'], ['wrong_role', 'التخصص غلط'], ['wrong_place', 'المكان غلط'],
  ['fee_or_scam', 'فلوس أو نصب'], ['wrong_email', 'الإيميل غلط'], ['stale', 'قديمة'], ['other', 'سبب تاني']];
const dispositionLabels: Record<string, string> = { email_auto: 'إيميل تلقائي', email_needs_approval: 'إيميل بموافقة العميل', kit: 'ملف تقديم',
  rejected: 'مرفوضة', flagged: 'متعلّمة', ineligible: 'مش مناسبة' };
function customerLabel(c: Label) {
  if (!c) return 'عميل';
  return c.kind === 'sim' ? `محاكاة: ${c.label}` : `بوابة: ${c.gatewayConversationId ?? 'محادثة'} · ${c.session ?? '—'}`;
}
const hours = (ms: number) => ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} دقيقة` : `${Math.round(ms / 3_600_000)} ساعة`;

export default function SanadReviewPage() {
  const [view, setView] = useState<View | null>(null), [detail, setDetail] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [reject, setReject] = useState('invented_claim'), [jobReason, setJobReason] = useState<Record<string, string>>({});
  const [settings, setSettings] = useState<{ reviewerUids: string[]; humanReview: boolean; samplePct: number; jobSamplePct: number; onDutyFromLocal: string; onDutyUntilLocal: string } | null>(null);
  const saving = useRef(false);
  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      const response = await apiFetch('/api/sanad/review', { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setView(body);
      if (body.admin) setSettings({ reviewerUids: body.config.reviewerUids ?? [], humanReview: body.config.humanReview === true, samplePct: body.config.samplePct,
        jobSamplePct: body.config.jobSamplePct, onDutyFromLocal: body.config.onDutyFromLocal, onDutyUntilLocal: body.config.onDutyUntilLocal });
    } catch (e) {
      setError(e instanceof Error && e.message === 'forbidden' ? 'الصفحة دي للمراجعين المحددين والأدمن بس.' : 'تعذر التحميل. حاول تاني.');
    } finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const open = async (id: string) => {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await apiFetch(`/api/sanad/review?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setDetail(body);
    } catch { setError('العنصر ده مبقاش محتاج مراجعة أو اتغيّر. حدّث القائمة.'); setDetail(null); }
    finally { setBusy(false); }
  };
  const post = async (payload: Record<string, unknown>, done: string) => {
    if (saving.current) return;
    saving.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const response = await apiFetch('/api/sanad/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error);
      setNotice(done); setDetail(null); await load();
    } catch (e) {
      setError(e instanceof Error && e.message === 'stale' ? 'المحتوى اتغيّر من ساعة ما فتحته. افتحه تاني.' : 'تعذر الحفظ. حدّث الصفحة وحاول تاني.');
    } finally { saving.current = false; setBusy(false); }
  };
  return <div dir="rtl" className="mx-auto w-full min-w-0 max-w-[1500px] space-y-5 [overflow-wrap:anywhere]">
    <PageHeader title="مراجعة جودة سند" description="أي سيرة أو إيميل هنا مش بيتبعت لحد ما تراجعه. راجع إن كل معلومة موجودة في سيرة العميل الأصلية." />
    {view && <p className="text-sm text-muted-foreground">مواعيد المراجعة {view.config.onDutyFromLocal}–{view.config.onDutyUntilLocal} أيام الشغل بتوقيت القاهرة.
      {view.config.reviewerCount === 0 && ' مفيش مراجعين محددين لسه، فكل العناصر مستنية.'}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {busy && <p role="status">جاري التحميل…</p>}
    {view && <div className="grid grid-cols-1 gap-4 min-[1100px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Card><CardHeader><CardTitle>مستني مراجعة ({view.queue.items.length})</CardTitle></CardHeader><CardContent className="space-y-2">
        {view.queue.items.length ? view.queue.items.map(item => <button type="button" key={item.applicationId} disabled={busy}
          onClick={() => void open(item.applicationId)}
          className={`w-full space-y-1 rounded-md border p-3 text-start hover:bg-muted ${detail?.id === item.applicationId ? 'border-primary' : ''}`}>
          <p className="font-medium">{item.title || 'وظيفة'}{item.employer ? ` — ${item.employer}` : ''}</p>
          <p className="text-sm text-muted-foreground">{customerLabel(item.customer)} · مستني من {hours(item.waitingMs)}</p>
          <div className="flex flex-wrap gap-1">
            <Badge variant="outline">{item.channel === 'email' ? 'إيميل' : 'ملف تقديم'}</Badge>
            {item.approvedByCustomer && <Badge>العميل وافق</Badge>}
            {item.scope === 'test' && <Badge variant="outline">اختبار</Badge>}
            {item.reviewReasons.map(r => <Badge key={r} variant="outline">{reasonLabels[r] ?? r}</Badge>)}
          </div>
        </button>) : <p>مفيش حاجة مستنية مراجعة.</p>}
        {view.queue.truncated && <p className="text-sm">المعروض من آخر 200 سيرة.</p>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>{detail ? 'المراجعة' : 'اختار عنصر من القائمة'}</CardTitle></CardHeader><CardContent className="space-y-4">
        {detail && <>
          <div className="flex flex-wrap gap-2">{detail.reviewReasons.map(r => <Badge key={r} variant="outline">{reasonLabels[r] ?? r}</Badge>)}
            <Badge variant={detail.validation?.ok ? 'outline' : 'destructive'}>{detail.validation?.ok ? 'الفحص الآلي سليم' : 'الفحص الآلي فيه مشكلة'}</Badge></div>
          {detail.post && <section className="space-y-1 rounded-md border p-3">
            <h3 className="font-semibold">الوظيفة</h3>
            <p>{detail.post.title}{detail.post.employerName ? ` — ${detail.post.employerName}` : ''}{detail.post.city ? ` · ${detail.post.city}` : ''}</p>
            {detail.post.applyEmail && <p dir="ltr" className="text-sm">{detail.post.applyEmail}</p>}
            {detail.post.applyUrl && <a dir="ltr" className="block text-sm text-primary underline" href={detail.post.applyUrl} target="_blank" rel="noreferrer noopener">{detail.post.applyUrl}</a>}
            {detail.post.description && <details><summary className="cursor-pointer text-sm">نص الإعلان</summary>
              <p className="whitespace-pre-wrap text-sm">{detail.post.description}</p></details>}
          </section>}
          <section className="space-y-1 rounded-md border p-3">
            <h3 className="font-semibold">اللي هيتبعت</h3>
            {detail.pdfUrl ? <a className="text-primary underline" href={detail.pdfUrl} target="_blank" rel="noreferrer noopener">افتح السيرة المفصّلة (PDF{detail.pageCount ? `، ${detail.pageCount} صفحة` : ''})</a>
              : <p>مفيش ملف.</p>}
            <p className="text-xs text-muted-foreground">اللينك صالح 5 دقايق؛ لو انتهى افتح العنصر تاني.</p>
            {detail.email && <div className="space-y-1"><p className="text-sm font-medium" dir="auto">{detail.email.subject.text}</p>
              <p className="whitespace-pre-wrap text-sm" dir="auto">{detail.email.body.text}</p></div>}
            {detail.kit && <div className="space-y-1"><p className="whitespace-pre-wrap text-sm" dir="auto">{detail.kit.cover.text}</p>
              <p dir="ltr" className="text-sm">{detail.kit.applyUrl}</p></div>}
          </section>
          <details className="rounded-md border p-3"><summary className="cursor-pointer font-semibold">سيرة العميل الأصلية ({detail.masterClauses.length} جملة)</summary>
            <ul className="mt-2 space-y-1 text-sm">{detail.masterClauses.map(c => <li key={c.id} dir="auto">• {c.text}</li>)}</ul>
          </details>
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={busy} onClick={() => void post({ action: 'decide', applicationId: detail.id, contentHash: detail.contentHash, verdict: 'approved' }, 'اتسجّل: تمام، هيتبعت بعد موافقة العميل.')}>تمام، يتبعت</Button>
            <select aria-label="سبب الرفض" className="rounded-md border bg-background p-2 text-sm" value={reject} onChange={e => setReject(e.target.value)}>
              {rejectReasons.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <Button variant="destructive" disabled={busy} onClick={() => void post({ action: 'decide', applicationId: detail.id, contentHash: detail.contentHash, verdict: 'rejected', reason: reject }, 'اتسجّل: مرفوض، ومش هيتبعت.')}>ارفض</Button>
          </div>
        </>}
      </CardContent></Card>
    </div>}
    {view && <Card><CardHeader><CardTitle>عينة قرارات الوظائف ({view.jobs.items.length} مستنية · {view.jobs.done} اتراجعت)</CardTitle></CardHeader><CardContent className="space-y-2">
      <p className="text-sm text-muted-foreground">دي عينة من الوظائف اللي الكود قرر فيها لوحده آخر 7 أيام. قرارك هنا بيتسجل للمتابعة ومش بيوقف حاجة.</p>
      {view.jobs.items.length ? view.jobs.items.map(job => <div key={job.postingId} className="space-y-2 rounded-md border p-3">
        <p className="font-medium">{job.title}{job.employerName ? ` — ${job.employerName}` : ''}</p>
        <div className="flex flex-wrap gap-1"><Badge variant="outline">{dispositionLabels[job.disposition ?? ''] ?? job.disposition ?? '—'}</Badge>
          {job.source && <Badge variant="outline">{job.source}</Badge>}{job.ageLabel && <Badge variant="outline">{job.ageLabel}</Badge>}</div>
        {job.applyEmail && <p dir="ltr" className="text-sm">{job.applyEmail}</p>}
        {job.applyUrl && <a dir="ltr" className="block text-sm text-primary underline" href={job.applyUrl} target="_blank" rel="noreferrer noopener">{job.applyUrl}</a>}
        {job.description && <details><summary className="cursor-pointer text-sm">نص الإعلان</summary><p className="whitespace-pre-wrap text-sm">{job.description}</p></details>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void post({ action: 'job', postingId: job.postingId, verdict: 'ok' }, 'اتسجّل.')}>القرار صح</Button>
          <select aria-label="سبب الخطأ" className="rounded-md border bg-background p-2 text-sm" value={jobReason[job.postingId] ?? 'other'}
            onChange={e => setJobReason(prev => ({ ...prev, [job.postingId]: e.target.value }))}>
            {jobReasons.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <Button variant="outline" disabled={busy} onClick={() => void post({ action: 'job', postingId: job.postingId, verdict: 'wrong', reason: jobReason[job.postingId] ?? 'other' }, 'اتسجّل.')}>القرار غلط</Button>
        </div>
      </div>) : <p>مفيش وظايف في العينة دلوقتي.</p>}
    </CardContent></Card>}
    {view?.admin && settings && <Card><CardHeader><CardTitle>إعدادات المراجعة (للأدمن)</CardTitle></CardHeader><CardContent className="space-y-3">
      <fieldset className="space-y-2"><legend className="text-sm font-medium">المراجعين</legend>
        <div className="grid grid-cols-1 gap-2 min-[600px]:grid-cols-2 xl:grid-cols-3">
          {(view.staff ?? []).map(u => <label key={u.uid} className="flex items-center gap-2 rounded-md border p-2 text-sm">
            <input type="checkbox" checked={settings.reviewerUids.includes(u.uid)} disabled={busy}
              onChange={e => setSettings(s => s && ({ ...s, reviewerUids: e.target.checked ? [...s.reviewerUids, u.uid] : s.reviewerUids.filter(x => x !== u.uid) }))} />
            <span>{u.name || u.uid}</span></label>)}
        </div></fieldset>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={settings.humanReview} disabled={busy}
        onChange={e => setSettings(s => s && ({ ...s, humanReview: e.target.checked }))} />
        <span>مراجعة بشرية لأول 3 سير والعينة (لو مقفولة، سند هو اللي بيراجع)</span></label>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="space-y-1">عينة السير %<input type="number" min={0} max={100} className="block w-24 rounded-md border bg-background p-2" value={settings.samplePct}
          onChange={e => setSettings(s => s && ({ ...s, samplePct: Number(e.target.value) }))} /></label>
        <label className="space-y-1">عينة الوظايف %<input type="number" min={0} max={100} className="block w-24 rounded-md border bg-background p-2" value={settings.jobSamplePct}
          onChange={e => setSettings(s => s && ({ ...s, jobSamplePct: Number(e.target.value) }))} /></label>
        <label className="space-y-1">من<input type="time" dir="ltr" className="block rounded-md border bg-background p-2" value={settings.onDutyFromLocal}
          onChange={e => setSettings(s => s && ({ ...s, onDutyFromLocal: e.target.value }))} /></label>
        <label className="space-y-1">لحد<input type="time" dir="ltr" className="block rounded-md border bg-background p-2" value={settings.onDutyUntilLocal}
          onChange={e => setSettings(s => s && ({ ...s, onDutyUntilLocal: e.target.value }))} /></label>
      </div>
      <Button disabled={busy} onClick={() => void post({ action: 'config', ...settings }, 'اتحفظت الإعدادات.')}>احفظ</Button>
    </CardContent></Card>}
  </div>;
}
