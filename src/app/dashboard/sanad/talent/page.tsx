'use client';

// «مواهب سند»: people who agreed that their file goes to hiring companies. Arabic-only internal view.
// The list is loaded once and filtered in the browser, so a filter costs no Firestore read.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Download, Search, X } from 'lucide-react';
import { PageHeader, Section, StatCard } from '@/components/ds';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api-client';
import { GOVERNORATE_IDS, type Governorate } from '@/lib/sanad/jobs/places';
import { SANAD_ROLES, SANAD_ROLE_IDS, type SanadRoleId } from '@/lib/sanad/jobs/roles';
import { SANAD_CERTIFICATE_IDS, SANAD_SKILL_IDS, type SanadSkillId } from '@/lib/sanad/jobs/vocab';
import { CERTIFICATE_LABEL_AR, GOVERNORATE_LABEL_AR, ROLE_LABEL_AR, SKILL_LABEL } from '@/lib/sanad/match/reasons';
import { matchesTalent, MILITARY_LABEL_AR, NO_FILTERS, NOTICE_LABEL_AR, yearsAr, type TalentFilters, type TalentRow } from '@/lib/sanad/talent/row';
import { SANAD_TRACK_IDS, SANAD_TRACK_LABEL_AR } from '@/lib/sanad/tracks';

interface CompanyRequest {
  id: string; company: string; contactName: string; phone: string; jobTitle: string; place: string; salary: string; note: string;
  convIds: string[]; status: 'new' | 'done'; atMs: number;
}
interface Data {
  rows: TalentRow[]; truncated: boolean; requests: CompanyRequest[];
  shares: { id: string; company: string; jobTitle: string; atMs: number; count: number }[];
}
const EXPORT_CAP = 100, PAGE = 50;
const day = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' });
const SELECT = 'h-10 w-full rounded-md border border-input bg-background px-2 text-sm';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block space-y-1 text-sm"><span className="text-text-muted">{label}</span>{children}</label>;
}
function Tick({ checked, onChange, label }: { checked: boolean; onChange: (on: boolean) => void; label: string }) {
  return <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm"><Checkbox checked={checked} onCheckedChange={on => onChange(on === true)} />{label}</label>;
}

export default function SanadTalentPage() {
  const [data, setData] = useState<Data | null>(null), [error, setError] = useState(''), [note, setNote] = useState('');
  const [f, setF] = useState<TalentFilters>(NO_FILTERS), [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(PAGE), [busy, setBusy] = useState(false), [sending, setSending] = useState(false);
  const [company, setCompany] = useState(''), [jobTitle, setJobTitle] = useState('');
  const [nowMs, setNowMs] = useState(0);
  const load = useCallback(async () => {
    try {
      const response = await apiFetch('/api/sanad/talent', { cache: 'no-store' }), body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setData(body); setNowMs(Date.now()); setError('');
    } catch (e) { setError(e instanceof Error && e.message === 'forbidden' ? 'الصفحة دي للأدمن بس.' : 'تعذر التحميل. حاول تاني.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const set = (patch: Partial<TalentFilters>) => { setF(old => ({ ...old, ...patch })); setShown(PAGE); };
  const number = (value: string) => value.trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value);

  const rows = useMemo(() => (data?.rows ?? []).filter(row => matchesTalent(row, f, nowMs)), [data, f, nowMs]);
  const roles = SANAD_ROLE_IDS.filter(id => f.track && SANAD_ROLES[id].track === f.track);
  const filtered = JSON.stringify(f) !== JSON.stringify(NO_FILTERS);
  const toggle = (id: string) => setPicked(old => { const next = new Set(old); if (!next.delete(id)) next.add(id); return next; });
  const post = async (payload: unknown) => {
    const response = await apiFetch('/api/sanad/talent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error);
    return response;
  };
  const act = async (payload: unknown, done: string) => {
    if (busy) return;
    setBusy(true); setError(''); setNote('');
    try { await post(payload); setNote(done); await load(); }
    catch { setError('تعذر الحفظ. حاول تاني.'); }
    finally { setBusy(false); }
  };
  const download = async () => {
    if (busy) return;
    setBusy(true); setError(''); setNote('');
    try {
      const response = await post({ action: 'export', ids: [...picked], company: company.trim(), jobTitle: jobTitle.trim() });
      const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
      link.href = url; link.download = `مرشحين - ${company.trim().replace(/[\\/:*?"<>|]/g, ' ')}.xlsx`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      const [count, skipped, noPhone] = ['count', 'skipped', 'no-phone'].map(name => Number(response.headers.get(`x-talent-${name}`) ?? 0));
      setNote([`نزل ملف فيه ${count} واتسجل إنه اتبعت لـ «${company.trim()}».`, skipped ? `${skipped} اتشالوا لأنهم وقفوا أو مسحوا بياناتهم.` : '',
        noPhone ? `${noPhone} من غير رقم ظاهر، كلمهم من المحادثة.` : ''].filter(Boolean).join(' '));
      setPicked(new Set()); setSending(false); await load();
    } catch (e) { setSending(false); setError(e instanceof Error && e.message === 'nobody' ? 'كل اللي اخترتهم وقفوا أو مسحوا بياناتهم.' : 'تعذر تجهيز الملف. حاول تاني.'); }
    finally { setBusy(false); }
  };

  const openRequests = data?.requests.filter(r => r.status === 'new') ?? [];
  return <div dir="rtl" className="mx-auto w-full min-w-0 max-w-[1500px] space-y-5 [overflow-wrap:anywhere]">
    <PageHeader title="مواهب سند" description="ناس وافقت إن ملفها يتبعت لشركات بتوظّف. فلتر، اختار، ونزّل ملف للشركة." />
    {error && <p role="alert" className="text-destructive">{error} {!data && <Button variant="outline" size="sm" onClick={() => void load()}>حاول تاني</Button>}</p>}
    {note && <p role="status" className="rounded-md border bg-surface p-3 text-sm">{note}</p>}
    {!data && !error && <p role="status">جاري التحميل…</p>}
    {data && <>
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
        <StatCard label="موافقين على المشاركة" value={data.rows.length} />
        <StatCard label="أكدوا بياناتهم" value={data.rows.filter(row => row.confirmed).length} />
        <StatCard label="لسه ماتبعتوش لحد" value={data.rows.filter(row => !row.sharedWith.length).length} />
        <StatCard label="طلبات شركات جديدة" value={openRequests.length} />
      </div>
      {data.truncated && <p className="text-sm text-destructive">العدد عدّى الحد اللي الصفحة بتقراه، فاللي ظاهر مش الكل.</p>}

      {openRequests.length > 0 && <Section title="طلبات من الموقع">
        <ul className="divide-y divide-border">{openRequests.map(r => <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
          <div className="min-w-0 space-y-1 text-sm">
            <p className="font-semibold">{r.company} · {r.jobTitle}</p>
            <p className="text-text-muted">{[r.place, r.salary, day.format(r.atMs)].filter(Boolean).join(' · ')}</p>
            <p>{r.contactName} · <a dir="ltr" className="text-primary underline" href={`tel:${r.phone}`}>{r.phone}</a></p>
            {r.note && <p>{r.note}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {r.convIds.length > 0 && <Button size="sm" onClick={() => { setF(NO_FILTERS); setPicked(new Set(r.convIds.filter(id => data.rows.some(row => row.id === id)))); setCompany(r.company); setJobTitle(r.jobTitle); }}>اختار اللي طلبهم ({r.convIds.length})</Button>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void act({ action: 'request', id: r.id, status: 'done' }, 'الطلب اتقفل.')}>خلّصته</Button>
          </div>
        </li>)}</ul>
        <p className="text-sm text-text-muted">اتأكد إن الشركة حقيقية قبل ما تبعت لها أي ملف.</p>
      </Section>}

      <Section title="الفلاتر">
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
          <Field label="بحث"><div className="relative"><Search aria-hidden className="absolute start-2 top-3 h-4 w-4 text-text-muted" /><Input className="ps-8" value={f.text} placeholder="مثلًا: كول سنتر المعادي" onChange={e => set({ text: e.target.value })} /></div></Field>
          <Field label="المجال"><select className={SELECT} value={f.track} onChange={e => set({ track: e.target.value as TalentFilters['track'], roleId: '' })}>
            <option value="">كل المجالات</option>{SANAD_TRACK_IDS.map(id => <option key={id} value={id}>{SANAD_TRACK_LABEL_AR[id]}</option>)}<option value="other">مجال تاني</option></select></Field>
          <Field label="الوظيفة"><select className={SELECT} disabled={!roles.length} value={f.roleId} onChange={e => set({ roleId: e.target.value as SanadRoleId | '' })}>
            <option value="">{roles.length ? 'كل الوظايف' : 'اختار المجال الأول'}</option>{roles.map(id => <option key={id} value={id}>{ROLE_LABEL_AR[id]}</option>)}</select></Field>
          <Field label="المحافظة"><select className={SELECT} value="" onChange={e => { const id = e.target.value as Governorate; if (id) set({ governorates: [...f.governorates, id] }); }}>
            <option value="">{f.governorates.length ? 'ضيف محافظة كمان' : 'كل المحافظات'}</option>{GOVERNORATE_IDS.filter(id => !f.governorates.includes(id)).map(id => <option key={id} value={id}>{GOVERNORATE_LABEL_AR[id]}</option>)}</select></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="خبرة من (سنين)"><Input inputMode="numeric" value={f.minYears ?? ''} onChange={e => set({ minYears: number(e.target.value) })} /></Field>
            <Field label="لحد"><Input inputMode="numeric" value={f.maxYears ?? ''} onChange={e => set({ maxYears: number(e.target.value) })} /></Field>
          </div>
          <Field label="مرتب الشركة (جنيه)"><Input inputMode="numeric" value={f.salaryEgp ?? ''} placeholder="يشيل اللي طالب أكتر" onChange={e => set({ salaryEgp: number(e.target.value) })} /></Field>
          <Field label="يقدر يبدأ"><select className={SELECT} value={f.notice} onChange={e => set({ notice: e.target.value as TalentFilters['notice'] })}>
            <option value="">أي وقت</option>{(['immediate', 'two_weeks', 'one_month'] as const).map(id => <option key={id} value={id}>{NOTICE_LABEL_AR[id]}</option>)}</select></Field>
          <Field label="المهارات واللغات"><select className={SELECT} value="" onChange={e => { const id = e.target.value as SanadSkillId; if (id) set({ skills: [...f.skills, id] }); }}>
            <option value="">{f.skills.length ? 'ضيف مهارة كمان' : 'أي مهارات'}</option>{SANAD_SKILL_IDS.filter(id => !f.skills.includes(id)).map(id => <option key={id} value={id}>{SKILL_LABEL[id]}</option>)}</select></Field>
          <Field label="شهادة أو رخصة"><select className={SELECT} value={f.certificate} onChange={e => set({ certificate: e.target.value as TalentFilters['certificate'] })}>
            <option value="">مش شرط</option>{SANAD_CERTIFICATE_IDS.map(id => <option key={id} value={id}>{CERTIFICATE_LABEL_AR[id]}</option>)}</select></Field>
          <Field label="التجنيد"><select className={SELECT} value={f.military} onChange={e => set({ military: e.target.value as TalentFilters['military'] })}>
            <option value="">مش شرط</option>{Object.entries(MILITARY_LABEL_AR).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>
          <Field label="آخر تفاعل"><select className={SELECT} value={f.seenWithinDays ?? ''} onChange={e => set({ seenWithinDays: number(e.target.value) })}>
            <option value="">أي وقت</option><option value="7">آخر 7 أيام</option><option value="14">آخر أسبوعين</option><option value="30">آخر 30 يوم</option></select></Field>
        </div>
        <div className="flex flex-wrap items-center gap-x-6">
          <Tick checked={f.confirmedOnly} onChange={confirmedOnly => set({ confirmedOnly })} label="أكدوا بياناتهم بس" />
          <Tick checked={f.notSharedOnly} onChange={notSharedOnly => set({ notSharedOnly })} label="ماتبعتوش لحد قبل كده" />
          <Tick checked={f.includeUnknown} onChange={includeUnknown => set({ includeUnknown })} label="اعرض كمان اللي بياناتهم ناقصة" />
        </div>
        {(f.governorates.length > 0 || f.skills.length > 0 || filtered) && <div className="flex flex-wrap items-center gap-2">
          {f.governorates.map(id => <Button key={id} size="sm" variant="outline" onClick={() => set({ governorates: f.governorates.filter(g => g !== id) })}>{GOVERNORATE_LABEL_AR[id]} <X aria-label="شيل" className="h-3 w-3" /></Button>)}
          {f.skills.map(id => <Button key={id} size="sm" variant="outline" onClick={() => set({ skills: f.skills.filter(s => s !== id) })}>{SKILL_LABEL[id]} <X aria-label="شيل" className="h-3 w-3" /></Button>)}
          <Button size="sm" variant="ghost" onClick={() => { setF(NO_FILTERS); setShown(PAGE); }}>امسح الفلاتر</Button>
        </div>}
      </Section>

      <Section title={`النتايج: ${rows.length}`}>
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-border bg-surface py-2">
          <Button size="sm" variant="outline" disabled={!rows.length} onClick={() => setPicked(new Set([...picked, ...rows.map(row => row.id)].slice(0, EXPORT_CAP)))}>اختار النتايج كلها</Button>
          <Button size="sm" disabled={!picked.size || picked.size > EXPORT_CAP || busy} onClick={() => setSending(true)}><Download aria-hidden className="h-4 w-4" /> جهّز ملف لشركة ({picked.size})</Button>
          {picked.size > 0 && <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>الغي الاختيار</Button>}
          {picked.size >= EXPORT_CAP && <span className="text-sm text-text-muted">أقصى عدد في الملف الواحد {EXPORT_CAP}.</span>}
        </div>
        {!rows.length && <p className="py-8 text-center text-text-muted">{data.rows.length ? 'مفيش حد مطابق. قلل الفلاتر أو اعرض اللي بياناتهم ناقصة.' : 'لسه مفيش حد وافق على المشاركة. القائمة بتتملي من العملاء الجداد بعد ما سؤال الموافقة الجديد يشتغل.'}</p>}
        <ul className="divide-y divide-border">{rows.slice(0, shown).map(row => <li key={row.id} className="flex items-start gap-3 py-3">
          <Checkbox className="mt-1" aria-label="اختار" checked={picked.has(row.id)} onCheckedChange={() => toggle(row.id)} />
          <div className="min-w-0 flex-1 space-y-1 text-sm">
            <p className="flex flex-wrap items-center gap-2"><span className="font-semibold">{row.roleIds.map(id => ROLE_LABEL_AR[id]).join('، ') || (row.track ? SANAD_TRACK_LABEL_AR[row.track] : 'مجال تاني')}</span>
              {!row.confirmed && <Badge variant="outline">ما أكدش بياناته</Badge>}
              {row.sharedWith.length > 0 && <Badge variant="outline">اتبعت لـ {row.sharedWith.map(s => s.company).join('، ')}</Badge>}</p>
            <p className="text-text-muted">{[row.years === null ? yearsAr(null) : `خبرة ${yearsAr(row.years)}`, row.governorate ? GOVERNORATE_LABEL_AR[row.governorate] : row.cityText ?? 'المدينة مش معروفة',
              row.salaryFloorEgp !== null && `طالب ${row.salaryFloorEgp} جنيه`, row.noticePeriod && `يبدأ ${NOTICE_LABEL_AR[row.noticePeriod]}`,
              row.militaryStatus && row.militaryStatus !== 'not_applicable' && MILITARY_LABEL_AR[row.militaryStatus], `آخر كلام ${day.format(row.lastSeenAtMs)}`].filter(Boolean).join(' · ')}</p>
            {row.summaryAr && <p>{row.summaryAr}</p>}
            {(row.skills.length > 0 || row.certificates.length > 0) && <p className="text-text-muted">{[...row.certificates.map(id => CERTIFICATE_LABEL_AR[id]), ...row.skills.map(id => SKILL_LABEL[id])].slice(0, 10).join('، ')}</p>}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1 text-sm">
            {row.gatewayConversationId && <Link className="text-primary underline" href={`/dashboard/whatsapp?conversation=${encodeURIComponent(row.gatewayConversationId)}&channel=gateway`}>المحادثة</Link>}
            <button type="button" className="text-text-muted underline" disabled={busy} onClick={() => void act({ action: 'out', id: row.id, out: true }, 'اتشال من القائمة ومن الموقع.')}>شيله من القائمة</button>
          </div>
        </li>)}</ul>
        {rows.length > shown && <Button variant="outline" className="w-full" onClick={() => setShown(shown + PAGE)}>اعرض كمان ({rows.length - shown})</Button>}
      </Section>

      {data.shares.length > 0 && <Section title="اتبعت لمين قبل كده">
        <ul className="divide-y divide-border text-sm">{data.shares.map(s => <li key={s.id} className="flex flex-wrap justify-between gap-2 py-2"><span>{s.company}{s.jobTitle && ` · ${s.jobTitle}`}</span><span className="text-text-muted">{s.count} مرشح · {day.format(s.atMs)}</span></li>)}</ul>
      </Section>}
    </>}

    <Dialog open={sending} onOpenChange={setSending}>
      <DialogContent dir="rtl">
        <DialogHeader className="pr-8 text-start sm:text-start"><DialogTitle>ملف لشركة ({picked.size})</DialogTitle>
          <DialogDescription>الملف فيه الاسم والموبايل والخبرة. بنسجل مين اتبعت لمين عشان نقدر نرد لو حد سأل.</DialogDescription></DialogHeader>
        <Field label="اسم الشركة"><Input value={company} maxLength={120} onChange={e => setCompany(e.target.value)} /></Field>
        <Field label="الوظيفة (اختياري)"><Input value={jobTitle} maxLength={120} onChange={e => setJobTitle(e.target.value)} /></Field>
        <DialogFooter className="gap-2"><Button disabled={busy || company.trim().length < 2} onClick={() => void download()}>{busy ? 'بيتجهز…' : 'نزّل الملف'}</Button>
          <Button variant="outline" onClick={() => setSending(false)}>رجوع</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
