'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, Section, StatusBadge, StateViews } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { resolveRegistryBrand } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { businessYmd } from '@/lib/tz';

type Row = { conversationId: string; channel: 'gateway' | 'official'; name: string; phoneLast4: string; at: number; reason: 'lost' | 'one_question' | 'unqualified'; detail: string | null };
type Report = { month: string; scanned: number; checkedThreads: number; truncated: boolean; lost: Row[]; oneQuestion: Row[]; unqualified: Row[]; audience: { id: string; lastSyncAt: string | null; lastCount: number | null } | null };
const fieldClass = 'h-10 rounded-lg border border-border bg-surface px-3 text-sm text-text';

/** The last 6 months, newest first ('YYYY-MM'), in Cairo time. */
function recentMonths(): string[] {
  const [y, m] = businessYmd().split('-').map(Number);
  return Array.from({ length: 6 }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - i, 1)); return d.toISOString().slice(0, 7); });
}

export default function BrandAudiencesPage() {
  const { brandId } = useParams<{ brandId: string }>();
  const registry = useBrandRegistry();
  const { user } = useUser();
  const months = recentMonths();
  const [month, setMonth] = useState(months[1]);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const label = resolveRegistryBrand(brandId, registry)?.label || brandId;
  const base = '/api/brands/' + encodeURIComponent(brandId) + '/audiences';

  async function run(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function json(r: Response) {
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'تعذر الاتصال بالسيرفر — جرّب تاني');
    return d;
  }
  if (user && user.role !== 'admin') return <Unauthorized />;

  const load = () => run(async () => setReport(await json(await apiFetch(base + '?month=' + month))));
  const download = () => run(async () => {
    const r = await apiFetch(base + '?format=csv&month=' + month);
    if (!r.ok) await json(r);
    const url = URL.createObjectURL(await r.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `exclusion-${brandId}-${month}.csv` });
    a.click(); URL.revokeObjectURL(url);
  });
  const sync = () => run(async () => {
    const d = await json(await apiFetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'sync', month }) }));
    setNotice(`اتضاف ${d.sent} رقم لجمهور الاستبعاد في ميتا`);
    setReport(r => r && { ...r, audience: { id: d.audienceId, lastSyncAt: new Date().toISOString(), lastCount: d.sent } });
  });
  const total = report ? report.lost.length + report.oneQuestion.length + (report.unqualified?.length ?? 0) : 0;
  const table = (rows: Row[], empty: string) => rows.length === 0 ? <p className="text-sm text-text-muted">{empty}</p> : (
    <ul className="divide-y divide-border rounded-lg border border-border text-sm">
      {rows.slice(0, 200).map(r => <li key={r.conversationId} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-2">
        <span className="min-w-0 flex-1 truncate font-semibold">{r.name || 'بدون اسم'}</span>
        <bdi dir="ltr" className="tabular-nums text-text-muted">…{r.phoneLast4}</bdi>
        <span className="text-text-muted">{new Date(r.at).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' })}</span>
        <StatusBadge label={r.channel === 'official' ? 'الخط الرسمي' : 'البوابة'} variant="default" />
        {r.detail && <span className="w-full text-xs text-text-muted sm:w-auto">السبب: {r.detail}</span>}
      </li>)}
      {rows.length > 200 && <li className="p-2 text-xs text-text-muted">وكمان {rows.length - 200} — كلهم في الملف.</li>}
    </ul>);

  return <main dir="rtl" className="mx-auto max-w-4xl space-y-5 p-4 text-start text-text sm:p-6">
    <PageHeader title={'جمهور الاستبعاد — ' + label} description="الناس اللي مالهاش لازمة تتصرف عليهم إعلانات: اللي اتصنّفوا «خسران»، واللي بعتوا سؤال واحد واترد عليهم ومارجعوش تاني." actions={<Link className="underline" href="/dashboard/brands">رجوع للبراندات</Link>} />
    <StateViews error={error} />
    {notice && <p role="status" className="rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-success">{notice}</p>}

    <Section title="الشهر">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="الشهر" className={fieldClass} value={month} onChange={e => { setMonth(e.target.value); setReport(null); }}>
          {months.map(m => <option key={m} value={m}>{new Date(m + '-15').toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' })}</option>)}
        </select>
        <Button disabled={busy} onClick={load}>{busy && !report ? 'بيتحسب…' : 'اعرض التقرير'}</Button>
        <span className="text-xs text-text-muted">بيقرا محادثات الشهر كلها، فبيتحسب لما تدوس بس.</span>
      </div>
    </Section>

    {report && <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-surface p-4"><p className="text-sm text-text-muted">خسران</p><p className="text-2xl font-bold tabular-nums">{report.lost.length}</p></div>
        <div className="rounded-xl border border-border bg-surface p-4"><p className="text-sm text-text-muted">سؤال واحد ومردّش</p><p className="text-2xl font-bold tabular-nums">{report.oneQuestion.length}</p></div>
        <div className="rounded-xl border border-border bg-surface p-4"><p className="text-sm text-text-muted">غير مهم (الذكاء الاصطناعي)</p><p className="text-2xl font-bold tabular-nums">{report.unqualified?.length ?? 0}</p></div>
        <div className="rounded-xl border border-border bg-surface p-4"><p className="text-sm text-text-muted">محادثات الشهر اللي اتراجعت</p><p className="text-2xl font-bold tabular-nums">{report.scanned}</p></div>
      </div>

      <Section title="إرسال لميتا">
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || total === 0} onClick={sync}>إضافة {total} رقم لجمهور الاستبعاد في ميتا</Button>
            <Button variant="outline" disabled={busy || total === 0} onClick={download}>تنزيل الملف (CSV)</Button>
          </div>
          {report.audience
            ? <p className="text-text-muted">الجمهور موجود في ميتا (رقم <bdi dir="ltr" className="tabular-nums">{report.audience.id}</bdi>){report.audience.lastSyncAt && ' · آخر إضافة ' + new Date(report.audience.lastSyncAt).toLocaleString('ar-EG-u-nu-latn') + ' (' + report.audience.lastCount + ' رقم)'}.</p>
            : <p className="text-text-muted">أول مرة بيتعمل جمهور جديد اسمه «استبعاد — {label}» في أول حساب إعلانات متسجل للبراند.</p>}
          <ul className="list-disc space-y-1 ps-5 text-text-muted">
            <li>الأرقام بتتبعت متشفّرة (SHA-256) — ميتا بتطابقها من غير ما تشوف الرقم نفسه. الملف كمان متشفّر.</li>
            <li>لو ميتا رجّعت خطأ عن «الشروط» أو «Terms»: افتح مدير الإعلانات ← الجماهير ← إنشاء جمهور ← قائمة عملاء، ووافق على شروط الجماهير المخصصة مرة واحدة، وبعدين دوس الزرار تاني.</li>
            <li>بعد ما الجمهور يتعمل: في كل مجموعة إعلانات ← الجمهور ← «استبعاد» ← اختار «استبعاد — {label}».</li>
            <li>الإضافة كل شهر بتزوّد على نفس الجمهور، والأرقام المكررة ميتا بتتجاهلها.</li>
          </ul>
        </div>
      </Section>

      <Section title={'خسران (' + report.lost.length + ')'}>{table(report.lost, 'مفيش حد اتصنّف «خسران» الشهر ده.')}</Section>
      <Section title={'سؤال واحد ومردّش (' + report.oneQuestion.length + ')'}>
        <p className="mb-2 text-xs text-text-muted">كتب في أول ربع ساعة بس، اترد عليه، وساكت من أكتر من 7 أيام. المحادثات اللي إحنا بدأناها (حملات) والمشترين مش هنا.</p>
        {report.truncated && <p className="mb-2 text-xs text-warning">الشهر ده كبير: اتراجع أول {report.checkedThreads} محادثة بس، فالعدد الحقيقي أكبر شوية.</p>}
        {table(report.oneQuestion, 'مفيش حد بالشكل ده الشهر ده.')}
      </Section>
      <Section title={'غير مهم — حكم الذكاء الاصطناعي (' + (report.unqualified?.length ?? 0) + ')'}>
        <p className="mb-2 text-xs text-text-muted">المودريتور ماصنّفتهمش خلال المدة اللي في صفحة «إعلانات»، والذكاء الاصطناعي حكم إنهم مش مهتمين. مابيتبعتوش لميتا كحدث، بس بيتضافوا هنا للاستبعاد.</p>
        {table(report.unqualified ?? [], 'مفيش حد اتحكم عليه «غير مهم» الشهر ده.')}
      </Section>
    </>}
  </main>;
}
