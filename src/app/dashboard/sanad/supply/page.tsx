'use client';

// Sanad Phase B — supply report (PLAN.md v1.4 B9). Internal, admin-only staff screen for the Phase B
// demo; Arabic-only like the rest of the Sanad staff tools (owner-facing, not part of the i18n surface).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api-client';
import type { MatchPreviewReport } from '@/lib/sanad/match/preview-report';
import { ROLE_LABEL_AR } from '@/lib/sanad/match/reasons';
import { TelegramChannels } from './telegram-channels';
import type { BoardsSummary } from '@/lib/sanad/jobs/collect-boards';
import type { TanqeebSummary } from '@/lib/sanad/jobs/collect-tanqeeb';
import type { TelegramOcrResult } from '@/lib/sanad/jobs/telegram-ocr';

interface Bucket { vacancies: number; fresh: number; freshEmail: number; freshKit: number }
interface ApifyStatus {
  enabled: boolean; lastRunAtMs: number | null; newPostings: number; spentMicroUsd: number; capMicroUsd: number;
}
interface TanqeebStatus {
  enabled: boolean; lastRunAtMs: number | null; summary: TanqeebSummary | null;
}
interface TelegramOcrStatus {
  enabled: boolean; lastRunAtMs: number | null; summary: TelegramOcrResult['summary'] | null;
  stoppedBy: TelegramOcrResult['stoppedBy'];
}
interface BoardsStatus {
  enabled: boolean; linkedinEnabled: boolean; indeedEnabled: boolean; lastRunAtMs: number | null; summary: BoardsSummary | null;
}
interface Report {
  generatedAtMs: number;
  totalVacancies: number;
  ambiguous: number;
  byTrack: Record<string, Bucket>;
  byRole: Record<string, Bucket>;
  byMetro: Record<string, Bucket>;
  bySeniority: Record<string, Bucket>;
  seats: Record<'accounting' | 'engineering', { freshPerWorkingDay: number; guaranteePerWorkingDay: number; seats: number }>;
  searches: { complete: number; failed: number; requests: number };
}
interface Posting {
  id: string; source: string | null; title: string; employerName: string | null; roleId: string | null; governorate: string | null;
  metro: string | null; seniority: string | null; publisher: string | null; ageLabel: string | null;
  disposition: string; reasons: string[]; applyUrl: string | null;
}

const LABEL: Record<string, string> = {
  jsearch: 'JSearch', serpapi: 'SerpApi', telegram: 'Telegram', apify: 'Apify',
  wuzzuf: 'Wuzzuf', bayt: 'Bayt', tanqeeb: 'تنقيب', linkedin: 'LinkedIn', indeed: 'Indeed', forward: 'إعادة توجيه',
  // Every canonical role (25), so a new role never shows as its raw id; the short labels below override.
  ...ROLE_LABEL_AR,
  accounting: 'محاسبة', engineering: 'هندسة', other: 'أخرى',
  acc_general: 'محاسب', acc_cost: 'محاسب تكاليف', acc_audit: 'مراجع', eng_civil: 'مهندس مدني', eng_architect: 'معماري',
  eng_mechanical: 'ميكانيكا', eng_electrical: 'كهرباء', eng_site: 'مهندس موقع', eng_technical_office: 'مكتب فني', eng_sales: 'مهندس مبيعات',
  greater_cairo: 'القاهرة الكبرى', alexandria: 'إسكندرية', cairo: 'القاهرة', giza: 'الجيزة',
  qalyubia: 'القليوبية', sharqia: 'الشرقية', suez: 'السويس', ismailia: 'الإسماعيلية', port_said: 'بورسعيد',
  dakahlia: 'الدقهلية', gharbia: 'الغربية', monufia: 'المنوفية', beheira: 'البحيرة', red_sea: 'البحر الأحمر',
  south_sinai: 'جنوب سينا', damietta: 'دمياط',
  kafr_el_sheikh: 'كفر الشيخ', fayoum: 'الفيوم', beni_suef: 'بني سويف', minya: 'المنيا', assiut: 'أسيوط', sohag: 'سوهاج',
  qena: 'قنا', luxor: 'الأقصر', aswan: 'أسوان', matrouh: 'مطروح', new_valley: 'الوادي الجديد', north_sinai: 'شمال سينا',
  fresh_grad: 'حديث تخرج', junior_1_3: '1–3 سنين', mid_3_5: '3–5 سنين', senior_5_plus: '5+ سنين', unspecified: 'مش محدد',
  email_auto: 'إيميل (أوتوماتيك)', email_needs_approval: 'إيميل (بموافقة العميل)', kit: 'ملف جاهز', drop: 'اتشالت', hold: 'متعلّقة',
};
const L = (k: string | null | undefined) => (k ? LABEL[k] ?? k : '—');

interface RunBody {
  ok?: boolean; partial?: boolean; error?: string; skipped?: string; ms?: number;
  telegram?: { postings?: number; newPostings?: number; errors?: string[]; error?: string };
  jsearch?: { error?: string; skipped?: string; fetched?: number; cached?: number; failed?: number; requests?: number; postings?: number; newPostings?: number; providerRemaining?: number | null; stoppedBy?: string | null; errors?: string[] };
}
const SKIP: Record<string, string> = { disabled: 'سند أو التجميع مش متفعّل على السيرفر', busy: 'فيه تشغيل شغال دلوقتي — استنى يخلص', no_key: 'مفيش مفتاح JSearch' };
const STOP: Record<string, string> = {
  deadline: 'الوقت خلص قبل ما يكمّل', provider_quota: 'حصة JSearch خلصت', provider_quota_unknown: 'مقدرناش نقرا حصة JSearch',
  budget: 'وصلنا لسقف الشهر', quota_or_auth: 'JSearch رفض الطلب (حصة أو مفتاح)',
};

/** One short Arabic line for the owner after a manual run. */
function describeRun(b: RunBody): string {
  if (b.skipped) return SKIP[b.skipped] ?? b.skipped;
  const parts: string[] = [];
  const t = b.telegram;
  if (t) parts.push(t.error ? `تليجرام: فشل (${t.error})` : `تليجرام: ${t.postings ?? 0} وظيفة (${t.newPostings ?? 0} جديدة)`);
  const j = b.jsearch;
  if (j?.error) parts.push('JSearch: التجميع فشل، جرّب تاني بعد شوية');
  else if (j?.skipped) parts.push(`JSearch: ${SKIP[j.skipped] ?? j.skipped}`);
  else if (j) {
    parts.push(`JSearch: ${j.postings ?? 0} وظيفة (${j.newPostings ?? 0} جديدة) · ${j.requests ?? 0} طلب اتصرف · ${j.cached ?? 0} بحث متخزّن ببلاش`
      + (j.failed ? ` · ${j.failed} فشل` : '')
      + (j.providerRemaining != null ? ` · فاضل ${Math.max(0, j.providerRemaining - (j.requests ?? 0))}` : ''));
    if (j.stoppedBy) parts.push(`وقف: ${STOP[j.stoppedBy] ?? j.stoppedBy}`);
  }
  const errs = [...(t?.errors ?? []), ...(j?.errors ?? [])];
  if (errs.length) parts.push(`${errs.length} خطأ (أولهم: ${errs[0]})`);
  return parts.join(' — ');
}

function BucketTable({ title, data }: { title: string; data: Record<string, Bucket> }) {
  const rows = Object.entries(data).sort((a, b) => b[1].fresh - a[1].fresh);
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">{title}</CardTitle></CardHeader>
      <CardContent>
        <table className="w-full text-sm">
          <thead><tr className="text-muted-foreground"><th className="text-start font-normal">البند</th><th className="font-normal">الكل</th><th className="font-normal">جديدة</th><th className="font-normal">إيميل</th><th className="font-normal">ملف جاهز</th></tr></thead>
          <tbody>
            {rows.map(([k, b]) => (
              <tr key={k} className="border-t"><td className="py-1">{L(k)}</td><td className="text-center">{b.vacancies}</td><td className="text-center font-medium">{b.fresh}</td><td className="text-center">{b.freshEmail}</td><td className="text-center">{b.freshKit}</td></tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} className="py-2 text-center text-muted-foreground">مفيش بيانات لسه</td></tr>}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

export default function SanadSupplyPage() {
  const [data, setData] = useState<{ report: Report; postings: Posting[]; apify: ApifyStatus; tanqeeb: TanqeebStatus; boards: BoardsStatus; telegramOcr: TelegramOcrStatus } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/sanad/supply-report');
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setData({ report: body.report, postings: body.postings, apify: body.apify, tanqeeb: body.tanqeeb, boards: body.boards, telegramOcr: body.telegramOcr });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const [running, setRunning] = useState(false);
  const [runNote, setRunNote] = useState<string | null>(null);
  const runNow = async () => {
    if (!window.confirm('تشغيل التجميع دلوقتي؟\nأول تشغيل في اليوم بيصرف لحد 20 طلب من حصة JSearch، وأي تشغيل تاني في نفس اليوم ببلاش (البحث متخزّن). مفيش أي رسالة بتتبعت لحد.')) return;
    setRunning(true);
    setRunNote('بيجمّع… ممكن ياخد لحد 4 دقايق');
    try {
      const res = await apiFetch('/api/sanad/collect-now', { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as RunBody;
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setRunNote(`${body.partial ? 'التجميع مكملش' : 'خلص'}: ${describeRun(body)}`);
      await load();
    } catch (e) {
      setRunNote(`فشل التشغيل: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRunning(false);
    }
  };

  const r = data?.report;
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrNote, setOcrNote] = useState<string | null>(null);
  const runOcrNow = async () => {
    setOcrRunning(true);
    setOcrNote('بيقرأ الصور… ممكن ياخد لحد 7 دقايق');
    try {
      const res = await apiFetch('/api/sanad/collect-now?source=telegram_ocr', { method: 'POST' });
      const body = await res.json();
      if (!res.ok) throw new Error('collection_failed');
      setOcrNote(body.skipped ? `متشغّلش: ${SKIP[body.skipped] ?? body.skipped}`
        : `${body.summary?.newPostings ?? 0} وظيفة جديدة · ${body.summary?.errors ?? 0} خطأ${body.stoppedBy ? ` · ${body.stoppedBy}` : ''}`);
      await load();
    } catch { setOcrNote('فشل التشغيل، جرّب تاني بعد شوية'); }
    finally { setOcrRunning(false); }
  };
  const [apifyRunning, setApifyRunning] = useState(false);
  const [apifyNote, setApifyNote] = useState<string | null>(null);
  const runApifyNow = async () => {
    setApifyRunning(true);
    setApifyNote('بيجمّع… ممكن ياخد لحد 4 دقايق');
    try {
      const res = await apiFetch('/api/sanad/collect-now?source=apify', { method: 'POST' });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setApifyNote(body.skipped ? `متشغّلش: ${SKIP[body.skipped] ?? body.skipped}`
        : `${body.summary?.newPostings ?? 0} وظيفة جديدة · ${body.summary?.errors?.length ?? 0} خطأ${body.summary?.capReached ? ' · وصل لسقف الصرف' : ''}`);
      await load();
    } catch {
      setApifyNote('فشل التشغيل، جرّب تاني بعد شوية');
    } finally {
      setApifyRunning(false);
    }
  };
  const [tanqeebRunning, setTanqeebRunning] = useState(false);
  const [tanqeebNote, setTanqeebNote] = useState<string | null>(null);
  const runTanqeebNow = async () => {
    setTanqeebRunning(true);
    setTanqeebNote('بيجمّع… ممكن ياخد لحد 7 دقايق');
    try {
      const res = await apiFetch('/api/sanad/collect-now?source=tanqeeb', { method: 'POST' });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setTanqeebNote(body.skipped ? `متشغّلش: ${SKIP[body.skipped] ?? body.skipped}`
        : `${body.summary?.newPostings ?? 0} وظيفة جديدة · ${body.summary?.errors?.length ?? 0} خطأ`);
      await load();
    } catch {
      setTanqeebNote('فشل التشغيل، جرّب تاني بعد شوية');
    } finally { setTanqeebRunning(false); }
  };
  const [boardsRunning, setBoardsRunning] = useState(false);
  const [boardsNote, setBoardsNote] = useState<string | null>(null);
  const runBoardsNow = async () => {
    setBoardsRunning(true);
    setBoardsNote('بيجمّع… ممكن ياخد لحد 7 دقايق');
    try {
      const res = await apiFetch('/api/sanad/collect-now?source=boards', { method: 'POST' });
      const body = await res.json();
      if (!res.ok) throw new Error('collection_failed');
      setBoardsNote(body.skipped ? `متشغّلش: ${SKIP[body.skipped] ?? body.skipped}`
        : `${(body.summary?.linkedin?.newPostings ?? 0) + (body.summary?.indeed?.newPostings ?? 0)} وظيفة جديدة`);
      await load();
    } catch { setBoardsNote('فشل التشغيل، جرّب تاني بعد شوية'); }
    finally { setBoardsRunning(false); }
  };
  const [matchPreview, setMatchPreview] = useState<MatchPreviewReport | null>(null);
  const [matchLoading, setMatchLoading] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);
  const tryMatching = async () => {
    setMatchLoading(true);
    setMatchError(null);
    try {
      const res = await apiFetch('/api/sanad/match-preview');
      const body = await res.json();
      if (!res.ok) throw new Error(res.status === 403 ? 'forbidden' : body?.error ?? `HTTP ${res.status}`);
      setMatchPreview(body.report);
    } catch (e) {
      setMatchError(e instanceof Error && e.message === 'forbidden' ? 'الصفحة دي للأدمن بس.' : 'حصلت مشكلة في تجربة المطابقة. جرّب تاني.');
    } finally {
      setMatchLoading(false);
    }
  };
  return (
    <div className="space-y-4">
      <PageHeader title="سند — الوظايف المتاحة" description="المرحلة B: وظايف عامة بتتجمع أوتوماتيك كل يوم شغل (تجربة جافة — مفيش أي رسالة بتتبعت)." />
      <nav className="flex flex-wrap gap-4 text-sm text-primary underline">
        <Link href="/dashboard/sanad/sim">محاكي سند</Link>
        <Link href="/dashboard/sanad/gateway">رقم بوابة سند</Link>
        <Link href="/dashboard/sanad/plans">باقات سند</Link>
        <Link href="/dashboard/sanad/tailor">تفصيل السيرة</Link><Link href="/dashboard/sanad/daily">متابعة اليوم</Link><Link href="/dashboard/sanad/allocations">توزيع الوظائف</Link>
      </nav>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>{loading ? 'بيحمّل…' : 'تحديث'}</Button>
        <Button size="sm" onClick={() => void runNow()} disabled={running}>{running ? 'بيجمّع…' : 'شغّل التجميع دلوقتي'}</Button>
        {r && <span className="text-xs text-muted-foreground">آخر تحديث: {new Date(r.generatedAtMs).toLocaleString('ar-EG-u-nu-latn')}</span>}
      </div>
      {runNote && <p className="text-sm text-muted-foreground">{runNote}</p>}
      {error && <p className="text-sm text-destructive">{error === 'forbidden' ? 'الصفحة دي للأدمن بس.' : `حصلت مشكلة: ${error}`}</p>}
      <TelegramChannels refreshKey={r?.generatedAtMs} />
      {data?.apify && <Card>
        <CardContent className="flex flex-wrap items-center gap-3 pt-4 text-sm">
          <span className="font-medium">Wuzzuf وBayt (Apify)</span>
          <Badge variant="outline">{data.apify.enabled ? 'شغّال' : 'مقفول'}</Badge>
          <span>آخر تشغيل: {data.apify.lastRunAtMs ? new Date(data.apify.lastRunAtMs).toLocaleString('ar-EG-u-nu-latn') : 'لسه'}</span>
          <span>{data.apify.newPostings} وظيفة جديدة</span>
          <span>صرف الشهر: ${(data.apify.spentMicroUsd / 1_000_000).toFixed(4)} من ${(data.apify.capMicroUsd / 1_000_000).toFixed(2)}</span>
          <Button size="sm" onClick={() => void runApifyNow()} disabled={apifyRunning || !data.apify.enabled}>{apifyRunning ? 'بيجمّع…' : 'شغّل دلوقتي'}</Button>
          {apifyNote && <span className="text-muted-foreground">{apifyNote}</span>}
        </CardContent>
      </Card>}
      {data?.boards && <Card>
        <CardHeader><CardTitle>LinkedIn وIndeed — تجميع مباشر مجاني</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3 text-sm">
          <span>آخر تشغيل: {data.boards.lastRunAtMs ? new Date(data.boards.lastRunAtMs).toLocaleString('ar-EG-u-nu-latn') : 'لسه'}</span>
          {(['linkedin', 'indeed'] as const).map(site => {
            const s = data.boards.summary?.[site];
            const enabled = site === 'linkedin' ? data.boards.linkedinEnabled : data.boards.indeedEnabled;
            return <div key={site} className="w-full flex flex-wrap gap-3">
              <Badge variant="outline">{LABEL[site]}: {enabled ? 'شغّال' : 'مقفول'}</Badge>
              {s && <>
                <span>{s.queries} بحث · {s.cards} إعلان · {s.fresh} حديث · {s.alreadyStored} متخزّن · {s.details} تفاصيل · {s.postings} اتخزّن</span>
                <span>{s.newPostings} وظيفة جديدة · {s.withEmail} ببريد</span>
                {s.errors.length > 0 && <span className="text-destructive">{s.errors.join(' · ')}</span>}
              </>}
            </div>;
          })}
          <Button size="sm" onClick={() => void runBoardsNow()} disabled={boardsRunning || !data.boards.enabled}>{boardsRunning ? 'بيجمّع…' : 'شغّل دلوقتي'}</Button>
          {boardsNote && <span className="text-muted-foreground">{boardsNote}</span>}
        </CardContent>
      </Card>}

      {data?.tanqeeb && <Card>
        <CardContent className="flex flex-wrap items-center gap-3 pt-4 text-sm">
          <span className="font-medium">تنقيب مصر (مجاني)</span>
          <Badge variant="outline">{data.tanqeeb.enabled ? 'شغّال' : 'مقفول'}</Badge>
          <span>آخر تشغيل: {data.tanqeeb.lastRunAtMs ? new Date(data.tanqeeb.lastRunAtMs).toLocaleString('ar-EG-u-nu-latn') : 'لسه'}</span>
          <span>{data.tanqeeb.summary?.newPostings ?? 0} وظيفة جديدة</span>
          <span>{data.tanqeeb.summary?.withContactEmail ?? 0} ببيانات بريد للتواصل</span>
          <span>{data.tanqeeb.summary?.nonEgypt ?? 0} خارج مصر أو مكان غير مؤكد</span>
          {data.tanqeeb.summary && <>
            <span>{data.tanqeeb.summary.listingPages} صفحة · {data.tanqeeb.summary.cards} إعلان · {data.tanqeeb.summary.freshCards} حديث · {data.tanqeeb.summary.alreadyStored} متخزّن · {data.tanqeeb.summary.details} تفاصيل · {data.tanqeeb.summary.postings} اتخزّن</span>
            <span>{Object.entries(data.tanqeeb.summary.bySource).map(([source, count]) => `${source}: ${count}`).join(' · ')}</span>
            {data.tanqeeb.summary.errors.length > 0 && <span className="text-destructive">{data.tanqeeb.summary.errors.join(' · ')}</span>}
          </>}
          <Button size="sm" onClick={() => void runTanqeebNow()} disabled={tanqeebRunning || !data.tanqeeb.enabled}>{tanqeebRunning ? 'بيجمّع…' : 'شغّل دلوقتي'}</Button>
          {tanqeebNote && <span className="text-muted-foreground">{tanqeebNote}</span>}
        </CardContent>
      </Card>}
      {data?.telegramOcr && <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">صور تليجرام</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3 text-sm">
          <Badge variant="outline">{data.telegramOcr.enabled ? 'مفعّل' : 'متوقف'}</Badge>
          <span className="text-muted-foreground">الإيميلات المقروءة من الصور تحتاج موافقة العميل</span>
          <span>آخر تشغيل: {data.telegramOcr.lastRunAtMs ? new Date(data.telegramOcr.lastRunAtMs).toLocaleString('ar-EG-u-nu-latn') : '—'}</span>
          {data.telegramOcr.summary && <>
            <span>{data.telegramOcr.summary.channels} قناة · {data.telegramOcr.summary.candidates} مرشح · {data.telegramOcr.summary.alreadyStored} متخزّن</span>
            <span>{data.telegramOcr.summary.images} صورة · {data.telegramOcr.summary.ocrCalls} طلب قراءة · {data.telegramOcr.summary.jobPosts} إعلان وظيفة</span>
            <span>{data.telegramOcr.summary.postings} وظيفة · {data.telegramOcr.summary.newPostings} جديدة · {data.telegramOcr.summary.enriched ?? 0} اتكملت من الصور</span>
            <span>{data.telegramOcr.summary.withEmail} بإيميل · {data.telegramOcr.summary.withUrl} برابط خارجي · {data.telegramOcr.summary.phoneOnly} بتليفون فقط</span>
            <span>{data.telegramOcr.summary.errors} خطأ{data.telegramOcr.stoppedBy ? ` · ${data.telegramOcr.stoppedBy}` : ''}</span>
          </>}
          <Button size="sm" onClick={() => void runOcrNow()} disabled={ocrRunning || !data.telegramOcr.enabled}>{ocrRunning ? 'بيقرأ…' : 'شغّل دلوقتي'}</Button>
          {ocrNote && <span className="text-muted-foreground">{ocrNote}</span>}
        </CardContent>
      </Card>}
      {r && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {(['engineering', 'accounting'] as const).map((t) => (
              <Card key={t}>
                <CardHeader className="pb-1"><CardTitle className="text-sm text-muted-foreground">{L(t)}: وظايف جديدة في اليوم</CardTitle></CardHeader>
                <CardContent>
                  <div className="text-2xl font-semibold">{r.seats[t].freshPerWorkingDay}</div>
                  <div className="text-xs text-muted-foreground">تكفي حوالي {r.seats[t].seats} مشترك · للضمان: {r.seats[t].guaranteePerWorkingDay}/يوم</div>
                </CardContent>
              </Card>
            ))}
            <Card>
              <CardHeader className="pb-1"><CardTitle className="text-sm text-muted-foreground">وظايف آخر 10 أيام</CardTitle></CardHeader>
              <CardContent><div className="text-2xl font-semibold">{r.totalVacancies}</div><div className="text-xs text-muted-foreground">منهم {r.ambiguous} مش واضح صاحبها (مش بتتوزع)</div></CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1"><CardTitle className="text-sm text-muted-foreground">عمليات البحث</CardTitle></CardHeader>
              <CardContent><div className="text-2xl font-semibold">{r.searches.requests}</div><div className="text-xs text-muted-foreground">طلب · {r.searches.complete} نجح · {r.searches.failed} فشل</div></CardContent>
            </Card>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <BucketTable title="حسب المسمى" data={r.byRole} />
            <BucketTable title="حسب المكان" data={r.byMetro} />
            <BucketTable title="حسب الخبرة" data={r.bySeniority} />
            <BucketTable title="حسب المجال" data={r.byTrack} />
          </div>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">آخر الوظايف اللي اتجمعت</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {data!.postings.map((p) => (
                <div key={p.id} className="flex flex-wrap items-center gap-2 border-t pt-2 text-sm">
                  <span className="font-medium">{p.title}</span>
                  {p.source && <Badge variant="outline">{L(p.source)}</Badge>}
                  <span className="text-muted-foreground">{p.employerName ?? 'شركة مش معلنة'} · {L(p.governorate ?? p.metro)} · {p.ageLabel ?? '—'} · {p.publisher ?? '—'}</span>
                  <Badge variant="outline">{L(p.roleId)}</Badge>
                  <Badge variant={p.disposition === 'drop' ? 'destructive' : 'outline'}>{L(p.disposition)}</Badge>
                  {p.reasons.length > 0 && <span className="text-xs text-muted-foreground">({p.reasons.join('، ')})</span>}
                </div>
              ))}
              {data!.postings.length === 0 && <p className="text-sm text-muted-foreground">لسه مفيش وظايف — التجميع بيبدأ أول ما يتفعّل على السيرفر.</p>}
            </CardContent>
          </Card>
        </>
      )}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">تجربة المطابقة — عملاء وهميين</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">بنجرّب محرك المطابقة على 5 عملاء وهميين ضد الوظايف الحقيقية. مفيش أي رسالة بتتبعت، وكل ضغطة بتقرا الوظايف مرة واحدة.</p>
          <Button size="sm" variant="outline" onClick={() => void tryMatching()} disabled={matchLoading}>{matchLoading ? 'بيجرّب…' : 'جرّب المطابقة'}</Button>
          {matchError && <p role="alert" className="text-sm text-destructive">{matchError}</p>}
          {matchPreview && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">الحد الأدنى للسكور: {matchPreview.policy.minScore}</p>
              {matchPreview.profiles.map((profile, index) => (
                <details key={profile.profileId} open={index === 0} className="min-w-0 border-t pt-2 text-sm">
                  <summary className="cursor-pointer">
                    <span className="font-medium">{profile.label}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">في تخصصه {profile.inRole} · تنفع للعرض المجاني {profile.previewCount} · تنفع للتقديم {profile.allocationCount}</span>
                  </summary>
                  <div className="space-y-2 pt-2">
                    {profile.top.map((job) => (
                      <div key={job.vacancyId} className="space-y-1 border-t pt-2">
                        <div className="flex flex-wrap items-center gap-2 break-words">
                          <span className="min-w-0 break-words font-medium">{job.title || L(job.roleId)}</span>
                          <Badge variant="outline">{job.score}</Badge>
                          <span className="text-xs text-muted-foreground">{L(job.governorate ?? job.metro)}</span>
                          {job.channel && <Badge variant="outline">{job.channel === 'email' ? 'إيميل' : 'ملف جاهز'}</Badge>}
                          {job.approval.length > 0 && <Badge variant="outline">محتاج موافقة العميل</Badge>}
                        </div>
                        <p className="break-words text-xs">{job.reasons.join(' · ')}</p>
                        {job.questions.length > 0 && <p className="break-words text-xs text-muted-foreground">محتاج نسأله: {job.questions.join(' · ')}</p>}
                      </div>
                    ))}
                    {profile.top.length === 0 && <p className="text-xs text-muted-foreground">مفيش وظايف مناسبة للعرض دلوقتي.</p>}
                    {profile.excluded.length > 0 && (
                      <div className="text-xs text-muted-foreground">
                        <p>اتشالت ليه؟</p>
                        <ul className="list-inside list-disc">
                          {profile.excluded.map((item) => <li key={item.code}>{item.reason} ({item.count})</li>)}
                        </ul>
                      </div>
                    )}
                  </div>
                </details>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
