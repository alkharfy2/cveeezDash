'use client';
// «استهلاك القراءات» — مين بيقرا من Firestore وقد إيه، لكل صفحة/مسار وكوليكشن.
// المصدر: عدّاد السيرفر (src/lib/server/read-meter.ts) + اللي التابات بتبعته عن مستمعيها.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Inbox, RefreshCw } from 'lucide-react';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, Section, FilterBar, DataTable, StatCard, EmptyState, fmtNumber } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

type Row = { source: string; collection: string; kind: string; reads: number; calls: number };
type Payload = { days: { ymd: string; total: number }[]; rows: Row[] };

// الداتا بيز في nam5 (أمريكا، متعددة المناطق) — Standard ≈ 0.06$ لكل 100 ألف قراءة (us-central1 = 0.03$).
const USD_PER_READ = 0.06 / 100_000;
const KIND_LABELS: Record<string, string> = { live: 'مستمع لحظي', get: 'استعلام', doc: 'مستند', count: 'عدّ', tx: 'معاملة' };

function sourceLabel(source: string) {
  if (source.startsWith('web:')) return <>متصفح <bdi dir="ltr">{source.slice(4)}</bdi></>;
  if (source === 'background') return 'سيرفر — خلفية';
  return <>سيرفر <bdi dir="ltr">{source}</bdi></>;
}

export default function ReadMeterPage() {
  const { user } = useUser();
  const allowed = can(user, 'finance.accounting');
  const [days, setDays] = useState('1');
  const [data, setData] = useState<Payload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      const response = await apiFetch('/api/read-meter?days=' + days, { cache: 'no-store' });
      if (!response.ok) throw new Error('تعذّر تحميل الأرقام');
      setData(await response.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذّر تحميل الأرقام');
    } finally { setBusy(false); }
  }, [days]);
  useEffect(() => { if (allowed) void load(); }, [allowed, load]);

  const total = data?.days.reduce((sum, d) => sum + d.total, 0) ?? 0;
  const bySource = useMemo(() => {
    const map = new Map<string, { source: string; reads: number; top: Row }>();
    for (const row of data?.rows ?? []) {
      const entry = map.get(row.source);
      if (!entry) map.set(row.source, { source: row.source, reads: row.reads, top: row });
      else { entry.reads += row.reads; if (row.reads > entry.top.reads) entry.top = row; }
    }
    return [...map.values()].sort((a, b) => b.reads - a.reads);
  }, [data]);

  if (!user) return null;
  if (!allowed) return <Unauthorized />;
  const span = Number(days);
  const perDay = total / span;
  const share = (reads: number) => total ? (reads / total * 100).toFixed(1) + '٪' : '—';
  const empty = <EmptyState icon={Inbox} title="لسه مفيش أرقام" description="العدّاد بيسجّل كل 3 دقايق — ارجع بعد شوية." />;

  return <div data-ds-redesign dir="rtl" className="space-y-4 text-text tabular-nums">
    <PageHeader title="استهلاك القراءات"
      description="كل قراءة من Firestore — من السيرفر ومن مستمعي المتصفح — موزعة على الصفحة والكوليكشن. ده اللي بيتحاسب عليه."
      actions={<Button variant="outline" size="icon" onClick={() => void load()} disabled={busy} title="تحديث"><RefreshCw className={busy ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} /></Button>} />
    <FilterBar>
      <Select value={days} onValueChange={setDays}>
        <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="1">النهارده</SelectItem>
          <SelectItem value="3">آخر 3 أيام</SelectItem>
          <SelectItem value="7">آخر 7 أيام</SelectItem>
        </SelectContent>
      </Select>
    </FilterBar>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <StatCard label={span === 1 ? 'قراءات النهارده (لحد دلوقتي)' : 'قراءات الفترة'} value={fmtNumber(total)} />
      <StatCard label="متوسط اليوم" value={fmtNumber(Math.round(perDay))} />
      <StatCard label="تقدير الشهر لو فضل كده" value={'≈ ' + (Math.max(0, perDay - 50_000) * 30 * USD_PER_READ).toFixed(2) + ' $'}
        footer="بعد الـ50 ألف المجانية يوميًا، بسعر ≈ 0.06$ لكل 100 ألف (منطقة الداتا بيز nam5)." />
    </div>
    <p className="text-sm text-text-muted">
      «النهارده» بيتحسب من وقت تشغيل العدّاد بس. أرقام المتصفح أقل من الحقيقة شوية: مستمع رجع بعد أكتر من نص ساعة بيتحاسب على النتيجة كلها،
      والمتصفح بيشوف التغييرات بس. قراءات «سيرفر — خلفية» = كرونات ومستمعين مشتركين اشتغلوا بره طلب.
    </p>
    <Section title="حسب الصفحة / المسار">
      <DataTable loading={busy && !data} emptyState={empty} rowKey={r => r.source} data={bySource} columns={[
        { header: 'المصدر', cell: r => sourceLabel(r.source) },
        { header: 'القراءات', cell: r => fmtNumber(r.reads) },
        { header: 'النسبة', cell: r => share(r.reads) },
        { header: 'أكتر كوليكشن', cell: r => <><bdi dir="ltr">{r.top.collection}</bdi> — {KIND_LABELS[r.top.kind] ?? r.top.kind}</> },
      ]} />
    </Section>
    <Section title="التفاصيل">
      <DataTable loading={busy && !data} emptyState={empty} rowKey={r => r.source + r.collection + r.kind} data={(data?.rows ?? []).slice(0, 200)} columns={[
        { header: 'المصدر', cell: r => sourceLabel(r.source) },
        { header: 'الكوليكشن', cell: r => <bdi dir="ltr">{r.collection}</bdi> },
        { header: 'النوع', cell: r => KIND_LABELS[r.kind] ?? r.kind },
        { header: 'القراءات', cell: r => fmtNumber(r.reads) },
        { header: 'مرات', cell: r => fmtNumber(r.calls) },
        { header: 'النسبة', cell: r => share(r.reads) },
      ]} />
    </Section>
  </div>;
}
