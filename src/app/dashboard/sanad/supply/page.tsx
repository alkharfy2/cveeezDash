'use client';

// Sanad Phase B — supply report (PLAN.md v1.4 B9). Internal, admin-only staff screen for the Phase B
// demo; Arabic-only like the rest of the Sanad staff tools (owner-facing, not part of the i18n surface).
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api-client';

interface Bucket { vacancies: number; fresh: number; freshEmail: number; freshKit: number }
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
  id: string; title: string; employerName: string | null; roleId: string | null; governorate: string | null;
  metro: string | null; seniority: string | null; publisher: string | null; ageLabel: string | null;
  disposition: string; reasons: string[]; applyUrl: string | null;
}

const LABEL: Record<string, string> = {
  accounting: 'محاسبة', engineering: 'هندسة', other: 'أخرى',
  acc_general: 'محاسب', acc_cost: 'محاسب تكاليف', acc_audit: 'مراجع', eng_civil: 'مهندس مدني', eng_architect: 'معماري',
  eng_mechanical: 'ميكانيكا', eng_electrical: 'كهرباء', eng_site: 'مهندس موقع', eng_technical_office: 'مكتب فني', eng_sales: 'مهندس مبيعات',
  greater_cairo: 'القاهرة الكبرى', alexandria: 'إسكندرية', cairo: 'القاهرة', giza: 'الجيزة',
  fresh_grad: 'حديث تخرج', junior_1_3: '1–3 سنين', mid_3_5: '3–5 سنين', senior_5_plus: '5+ سنين', unspecified: 'مش محدد',
  email_auto: 'إيميل (أوتوماتيك)', email_needs_approval: 'إيميل (بموافقة العميل)', kit: 'ملف جاهز', drop: 'اتشالت', hold: 'متعلّقة',
};
const L = (k: string | null | undefined) => (k ? LABEL[k] ?? k : '—');

interface RunBody {
  ok?: boolean; error?: string; skipped?: string; ms?: number;
  telegram?: { postings?: number; newPostings?: number; errors?: string[]; error?: string };
  jsearch?: { skipped?: string; fetched?: number; cached?: number; failed?: number; requests?: number; postings?: number; newPostings?: number; providerRemaining?: number | null; stoppedBy?: string | null; errors?: string[] };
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
  if (j?.skipped) parts.push(`JSearch: ${SKIP[j.skipped] ?? j.skipped}`);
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
  const [data, setData] = useState<{ report: Report; postings: Posting[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/sanad/supply-report');
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setData({ report: body.report, postings: body.postings });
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
      setRunNote(`خلص: ${describeRun(body)}`);
      await load();
    } catch (e) {
      setRunNote(`فشل التشغيل: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRunning(false);
    }
  };

  const r = data?.report;
  return (
    <div className="space-y-4">
      <PageHeader title="سند — الوظايف المتاحة" description="المرحلة B: وظايف عامة بتتجمع أوتوماتيك كل يوم شغل (تجربة جافة — مفيش أي رسالة بتتبعت)." />
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>{loading ? 'بيحمّل…' : 'تحديث'}</Button>
        <Button size="sm" onClick={() => void runNow()} disabled={running}>{running ? 'بيجمّع…' : 'شغّل التجميع دلوقتي'}</Button>
        {r && <span className="text-xs text-muted-foreground">آخر تحديث: {new Date(r.generatedAtMs).toLocaleString('ar-EG')}</span>}
      </div>
      {runNote && <p className="text-sm text-muted-foreground">{runNote}</p>}
      {error && <p className="text-sm text-destructive">{error === 'forbidden' ? 'الصفحة دي للأدمن بس.' : `حصلت مشكلة: ${error}`}</p>}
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
    </div>
  );
}
