'use client';
import { useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Section, DataTable, MoneyText, StateViews, fmtNumber } from '@/components/ds';
import { Button } from '@/components/ui/button';
import type { AdsPerformance, AdRow, ModeratorCell } from '@/lib/brands/ads-performance';

type Report = AdsPerformance & { spendSource: 'meta' | 'none' };
const fieldClass = 'h-10 rounded-lg border border-border bg-surface px-3 text-sm text-text';
const pct = (a: number, b: number) => b ? Math.round((a / b) * 100) + '%' : '—';
const per = (spend: number | null, n: number) => spend === null || !n ? null : Math.round(spend / n);

/** «أداء الإعلانات» — on a click (it reads the period's ad threads and sales). Admin only, like the API. */
export function AdsPerformanceSection({ brandId }: { brandId: string }) {
  const [days, setDays] = useState(7);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  async function load() {
    setBusy(true); setError('');
    try {
      const r = await apiFetch('/api/brands/' + encodeURIComponent(brandId) + '/ads-performance?days=' + days);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'تعذر الاتصال بالسيرفر — جرّب تاني');
      setReport(d);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const team = (rows: ModeratorCell[]) => <DataTable loading={false} data={rows} rowKey={r => r.uid} columns={[
    { header: 'المودريتور', cell: r => r.name },
    { header: 'محادثات من إعلان', cell: r => fmtNumber(r.conversations) },
    { header: 'اشتروا', cell: r => fmtNumber(r.buyers) },
    { header: 'التحويل', cell: r => pct(r.buyers, r.conversations) },
  ]} />;

  return <Section title="أداء الإعلانات">
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="المدة" className={fieldClass} value={days} onChange={e => { setDays(Number(e.target.value)); setReport(null); }}>
          <option value={1}>آخر 24 ساعة</option><option value={7}>آخر 7 أيام</option><option value={30}>آخر 30 يوم</option>
        </select>
        <Button disabled={busy} onClick={load}>{busy ? 'بيتحسب…' : 'اعرض'}</Button>
        <span className="text-xs text-text-muted">كل محادثة جت من إعلان: اشترى ولا لأ، بكام، ومع مين.</span>
      </div>
      <StateViews error={error} />
      {report && <>
        <div className="grid gap-3 sm:grid-cols-4">
          {[['محادثات من إعلانات', fmtNumber(report.totals.conversations)], ['اشتروا', fmtNumber(report.totals.buyers) + ' (' + pct(report.totals.buyers, report.totals.conversations) + ')']].map(([k, v]) =>
            <div key={k} className="rounded-xl border border-border bg-surface p-4"><p className="text-sm text-text-muted">{k}</p><p className="text-2xl font-bold tabular-nums">{v}</p></div>)}
          <div className="rounded-xl border border-border bg-surface p-4"><p className="text-sm text-text-muted">الإيراد</p><p className="text-2xl font-bold"><MoneyText amount={report.totals.revenue} /></p></div>
          <div className="rounded-xl border border-border bg-surface p-4"><p className="text-sm text-text-muted">الصرف</p><p className="text-2xl font-bold">{report.totals.spend === null ? '—' : <MoneyText amount={Math.round(report.totals.spend)} />}</p></div>
        </div>
        {report.spendSource === 'none' && <p className="text-xs text-text-muted">الصرف بيظهر لما تحفظ توكن ميتا في صفحة «إعلانات» للبراند ده.</p>}
        {report.spendSource !== 'none' && report.spendFrom > report.from && <p className="text-xs text-text-muted">الصرف محسوب من {new Date(report.spendFrom).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long' })} بس — من ساعة ما تسجيل الإعلان على المحادثات بدأ — عشان تكلفة المحادثة تبقى صح.</p>}
        {report.spendError && <p className="text-xs text-warning">ميتا: {report.spendError}</p>}
        <DataTable loading={false} data={report.ads} rowKey={r => r.adId} emptyState={<p className="p-4 text-sm text-text-muted">مفيش محادثات من إعلانات في المدة دي. تسجيل الإعلان على أرقام البوابة شغال من 11 أكتوبر.</p>} columns={[
          { header: 'الإعلان', cell: (r: AdRow) => <div className="min-w-0"><p className="font-semibold">{r.adName || r.title || 'إعلان'}</p><p className="text-xs text-text-muted"><bdi dir="ltr">{r.adId}</bdi>{r.campaignName ? ' · ' + r.campaignName : ''}</p></div> },
          { header: 'محادثات', cell: r => fmtNumber(r.conversations) },
          { header: 'اشتروا', cell: r => fmtNumber(r.buyers) + ' (' + pct(r.buyers, r.conversations) + ')' },
          { header: 'الإيراد', cell: r => <MoneyText amount={r.revenue} /> },
          { header: 'الصرف', cell: r => r.spend === null ? '—' : <MoneyText amount={Math.round(r.spend)} /> },
          { header: 'تكلفة المحادثة', cell: r => <MoneyText amount={per(r.spend, r.conversations)} /> },
          { header: 'تكلفة البيعة', cell: r => <MoneyText amount={per(r.spend, r.buyers)} /> },
          { header: '', cell: r => <Button variant="ghost" size="sm" onClick={() => setOpen(o => o === r.adId ? null : r.adId)}>{open === r.adId ? 'إخفاء' : 'مين اتعامل معاه'}</Button> },
        ]} mobileCardFallback={r => <div className="space-y-1 rounded-xl border border-border bg-surface p-3 text-sm">
          <p className="font-semibold">{r.adName || r.title || 'إعلان'} <bdi dir="ltr" className="text-xs text-text-muted">{r.adId}</bdi></p>
          <p>{fmtNumber(r.conversations)} محادثة · {fmtNumber(r.buyers)} اشتروا ({pct(r.buyers, r.conversations)}) · <MoneyText amount={r.revenue} /></p>
          <p className="text-text-muted">الصرف {r.spend === null ? '—' : <MoneyText amount={Math.round(r.spend)} />} · البيعة بـ <MoneyText amount={per(r.spend, r.buyers)} /></p>
          <Button variant="ghost" size="sm" onClick={() => setOpen(o => o === r.adId ? null : r.adId)}>{open === r.adId ? 'إخفاء' : 'مين اتعامل معاه'}</Button>
        </div>} />
        {open && <div className="space-y-2"><p className="text-sm font-semibold">المودريتورز على الإعلان ده</p>{team(report.ads.find(a => a.adId === open)?.moderators ?? [])}</div>}
        {report.moderators.length > 0 && <div className="space-y-2">
          <p className="text-sm font-semibold">كل المودريتورز على كل الإعلانات</p>
          <p className="text-xs text-text-muted">لو إعلان تحويله ضعيف مع كل المودريتورز = المشكلة في الإعلان. لو مودريتور واحد ضعيف على كل الإعلانات = المشكلة عنده.</p>
          {team(report.moderators)}
        </div>}
      </>}
    </div>
  </Section>;
}
