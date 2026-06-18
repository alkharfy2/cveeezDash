'use client';
import { apiFetch } from '@/lib/api-client';
import { useState, useEffect, useCallback } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { Loader2, FlaskConical, RefreshCw, ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import Link from 'next/link';

interface BucketStats {
  bucket: string;
  total: number;
  converted: number;
  conversionRate: number;
  revenue: number;
  avgRevenuePerConversation: number;
}
interface StatsResponse {
  aiOnly: BucketStats;
  control: BucketStats;
  priceStrategy?: { packages: BucketStats; budget: BucketStats };
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const egp = (n: number) => `${Math.round(n).toLocaleString('en-US')} ج`;

function ResultPair({ labels, a, b }: { labels: [string, string]; a?: BucketStats; b?: BucketStats }) {
  const cell = (label: string, s?: BucketStats) => (
    <div className="rounded-md border p-3 space-y-1">
      <div className="font-medium text-sm">{label}</div>
      <div className="text-2xl font-bold">{s ? pct(s.conversionRate) : '—'}</div>
      <div className="text-xs text-muted-foreground">{s ? `${s.converted} بيع من ${s.total} محادثة` : 'مفيش بيانات'}</div>
      {s && (
        <div className="text-xs text-muted-foreground">إيراد: {egp(s.revenue)} (متوسط {egp(s.avgRevenuePerConversation)}/محادثة)</div>
      )}
    </div>
  );
  return (
    <div className="grid grid-cols-2 gap-3">
      {cell(labels[0], a)}
      {cell(labels[1], b)}
    </div>
  );
}

export default function ExperimentPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const userRole = (user as { role?: string })?.role;

  const [enabled, setEnabled] = useState(false);
  const [bucketSizePct, setBucketSizePct] = useState(20);
  const [psEnabled, setPsEnabled] = useState(false);
  const [psBucketPct, setPsBucketPct] = useState(50);
  const [pageLoading, setPageLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  useEffect(() => {
    if (!userLoading && (!user || userRole !== 'admin')) router.push('/dashboard');
  }, [user, userLoading, userRole, router]);

  useEffect(() => {
    if (userRole !== 'admin') return;
    apiFetch('/api/whatsapp/experiment-settings')
      .then((r) => r.json())
      .then((d) => {
        setEnabled(d.aiOnlyEnabled ?? false);
        setBucketSizePct(d.bucketSizePct ?? 20);
        setPsEnabled(d.priceStrategyEnabled ?? false);
        setPsBucketPct(d.priceStrategyBucketSizePct ?? 50);
      })
      .catch(console.error)
      .finally(() => setPageLoading(false));
  }, [userRole]);

  const save = useCallback(async (patch: Record<string, boolean | number>) => {
    setSaving(true);
    try {
      const r = await apiFetch('/api/whatsapp/experiment-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const d = await r.json();
      if (typeof d.aiOnlyEnabled === 'boolean') setEnabled(d.aiOnlyEnabled);
      if (typeof d.bucketSizePct === 'number') setBucketSizePct(d.bucketSizePct);
      if (typeof d.priceStrategyEnabled === 'boolean') setPsEnabled(d.priceStrategyEnabled);
      if (typeof d.priceStrategyBucketSizePct === 'number') setPsBucketPct(d.priceStrategyBucketSizePct);
    } catch (e) {
      console.error(e);
    } finally {
      setSaving(false);
    }
  }, []);

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const r = await apiFetch('/api/whatsapp/experiment-stats');
      setStats(await r.json());
    } catch (e) {
      console.error(e);
    } finally {
      setStatsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (userRole === 'admin') loadStats();
  }, [userRole, loadStats]);

  if (userLoading || pageLoading) {
    return (
      <div className="flex items-center justify-center min-h-[40vh]">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }
  if (userRole !== 'admin') return null;

  return (
    <div className="max-w-3xl mx-auto p-4 space-y-6" dir="rtl">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold flex items-center gap-2">
          <FlaskConical className="h-5 w-5" /> تجارب الـAI
        </h1>
        <Link href="/dashboard/whatsapp/settings" className="text-sm text-muted-foreground inline-flex items-center gap-1">
          إعدادات واتساب <ArrowRight className="h-3 w-3" />
        </Link>
      </div>

      {/* ===== Experiment 1: AI-only ===== */}
      <div className="rounded-lg border p-4 space-y-4">
        <div className="font-semibold">🤖 تجربة «محادثة كاملة بالـAI»</div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium">تشغيل التجربة</div>
            <div className="text-sm text-muted-foreground">
              نسبة من المحادثات الجديدة يتعامل معاها الـAI لوحده (التصعيد الأمني يفضل بيحوّل لإنسان).
            </div>
          </div>
          <Switch checked={enabled} disabled={saving} onCheckedChange={(v) => save({ aiOnlyEnabled: v })} />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="font-medium">حجم العيّنة (%)</div>
          <div className="flex items-center gap-2">
            <Input type="number" min={0} max={100} value={bucketSizePct} disabled={saving}
              onChange={(e) => setBucketSizePct(Number(e.target.value))}
              onBlur={() => save({ bucketSizePct })} className="w-20 text-center" />
            <span className="text-sm">%</span>
          </div>
        </div>
        <div className="text-xs">
          {enabled ? <span className="text-emerald-600 dark:text-emerald-400">🟢 شغّالة</span>
                   : <span className="text-muted-foreground">⚪ مطفية</span>}
        </div>
        <ResultPair labels={['🧪 الـAI لوحده', '👤 المقارنة (عادي)']} a={stats?.aiOnly} b={stats?.control} />
      </div>

      {/* ===== Experiment 2: Price strategy ===== */}
      <div className="rounded-lg border p-4 space-y-4">
        <div className="font-semibold">💰 سبليت الأسعار — «يبدأ بالباقات» مقابل «يبدأ بـ250»</div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium">تشغيل السبليت</div>
            <div className="text-sm text-muted-foreground">
              نسبة من المحادثات يبدأ معاها الـAI بمنيو الباقات (anchor-down)، والباقي يبدأ بباقة ATS 250 الاقتصادية — ونقارن الإيراد لكل عميل.
            </div>
          </div>
          <Switch checked={psEnabled} disabled={saving} onCheckedChange={(v) => save({ priceStrategyEnabled: v })} />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="font-medium">نسبة «يبدأ بالباقات» (%)</div>
          <div className="flex items-center gap-2">
            <Input type="number" min={0} max={100} value={psBucketPct} disabled={saving}
              onChange={(e) => setPsBucketPct(Number(e.target.value))}
              onBlur={() => save({ priceStrategyBucketSizePct: psBucketPct })} className="w-20 text-center" />
            <span className="text-sm">%</span>
          </div>
        </div>
        <div className="text-xs">
          {psEnabled ? <span className="text-emerald-600 dark:text-emerald-400">🟢 شغّال</span>
                     : <span className="text-muted-foreground">⚪ مطفي</span>}
        </div>
        <ResultPair labels={['📦 يبدأ بالباقات', '💵 يبدأ بـ250']} a={stats?.priceStrategy?.packages} b={stats?.priceStrategy?.budget} />
      </div>

      <div className="flex items-center justify-between">
        <div className="text-xs text-muted-foreground">
          «تحويل» = المحادثة ليها بيع مدفوع. الأهم في سبليت الأسعار = الإيراد لكل محادثة (تحويل × متوسط القيمة).
        </div>
        <Button variant="outline" size="sm" onClick={loadStats} disabled={statsLoading}>
          {statsLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          <span className="ms-1">تحديث النتايج</span>
        </Button>
      </div>
    </div>
  );
}
