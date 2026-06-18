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

export default function ExperimentPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const userRole = (user as { role?: string })?.role;

  const [enabled, setEnabled] = useState(false);
  const [bucketSizePct, setBucketSizePct] = useState(20);
  const [pageLoading, setPageLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [stats, setStats] = useState<{ aiOnly: BucketStats; control: BucketStats } | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  // Admin guard
  useEffect(() => {
    if (!userLoading && (!user || userRole !== 'admin')) router.push('/dashboard');
  }, [user, userLoading, userRole, router]);

  // Load settings
  useEffect(() => {
    if (userRole !== 'admin') return;
    apiFetch('/api/whatsapp/experiment-settings')
      .then((r) => r.json())
      .then((d) => {
        setEnabled(d.aiOnlyEnabled ?? false);
        setBucketSizePct(d.bucketSizePct ?? 20);
      })
      .catch(console.error)
      .finally(() => setPageLoading(false));
  }, [userRole]);

  const save = useCallback(async (patch: { aiOnlyEnabled?: boolean; bucketSizePct?: number }) => {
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

  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const egp = (n: number) => `${Math.round(n).toLocaleString('en-US')} ج`;

  const cards: Array<[string, string, BucketStats | undefined]> = [
    ['ai_only', '🧪 الـAI لوحده', stats?.aiOnly],
    ['control', '👤 المقارنة (عادي)', stats?.control],
  ];

  return (
    <div className="max-w-3xl mx-auto p-4 space-y-6" dir="rtl">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold flex items-center gap-2">
          <FlaskConical className="h-5 w-5" /> تجربة «محادثة كاملة بالـAI»
        </h1>
        <Link
          href="/dashboard/whatsapp/settings"
          className="text-sm text-muted-foreground inline-flex items-center gap-1"
        >
          إعدادات واتساب <ArrowRight className="h-3 w-3" />
        </Link>
      </div>

      {/* Control card */}
      <div className="rounded-lg border p-4 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium">تشغيل التجربة</div>
            <div className="text-sm text-muted-foreground">
              لما تشتغل، نسبة من المحادثات الجديدة هيتعامل معاها الـAI لوحده من الأول للآخر (التصعيد الأمني — غضب/شكوى/بيانات حساسة — يفضل بيحوّل لإنسان).
            </div>
          </div>
          <Switch checked={enabled} disabled={saving} onCheckedChange={(v) => save({ aiOnlyEnabled: v })} />
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="font-medium">حجم العيّنة (%)</div>
            <div className="text-sm text-muted-foreground">
              نسبة المحادثات الجديدة اللي تروح للـAI لوحده (الباقي = مجموعة المقارنة العادية).
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={0}
              max={100}
              value={bucketSizePct}
              disabled={saving}
              onChange={(e) => setBucketSizePct(Number(e.target.value))}
              onBlur={() => save({ bucketSizePct })}
              className="w-20 text-center"
            />
            <span className="text-sm">%</span>
          </div>
        </div>

        <div className="text-xs">
          {enabled ? (
            <span className="text-emerald-600 dark:text-emerald-400">🟢 التجربة شغّالة دلوقتي.</span>
          ) : (
            <span className="text-muted-foreground">⚪ التجربة مطفية — مفيش أي تغيير على المحادثات.</span>
          )}
        </div>
      </div>

      {/* Results card */}
      <div className="rounded-lg border p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div className="font-medium">النتايج — نسبة التحويل المدفوع</div>
          <Button variant="outline" size="sm" onClick={loadStats} disabled={statsLoading}>
            {statsLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            <span className="ms-1">تحديث</span>
          </Button>
        </div>

        {stats ? (
          <div className="grid grid-cols-2 gap-3">
            {cards.map(([k, label, s]) => (
              <div key={k} className="rounded-md border p-3 space-y-1">
                <div className="font-medium text-sm">{label}</div>
                <div className="text-2xl font-bold">{s ? pct(s.conversionRate) : '—'}</div>
                <div className="text-xs text-muted-foreground">
                  {s ? `${s.converted} بيع من ${s.total} محادثة` : 'مفيش بيانات'}
                </div>
                {s && (
                  <div className="text-xs text-muted-foreground">
                    إيراد: {egp(s.revenue)} (متوسط {egp(s.avgRevenuePerConversation)}/محادثة)
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="text-sm text-muted-foreground">{statsLoading ? 'بيحمّل…' : 'مفيش بيانات لسه.'}</div>
        )}

        <div className="text-xs text-muted-foreground">
          «تحويل» = المحادثة ليها بيع مدفوع مربوط بيها. الأرقام بتتراكم بعد ما تشغّل التجربة وتدّيها كام يوم. قارن النسبتين عشان تعرف الـAI بيبيع كويس ولا لأ.
        </div>
      </div>
    </div>
  );
}
