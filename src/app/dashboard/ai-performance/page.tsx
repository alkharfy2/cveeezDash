'use client';

import { useState, useEffect, useCallback } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { Loader2, Bot, ThumbsUp, ThumbsDown, Sparkles, TrendingUp, AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { apiFetch } from "@/lib/api-client";

interface AiStats {
  days: number;
  aiRepliesCount: number;
  ratings: {
    up: number;
    down: number;
    total: number;
    positiveRate: number | null;
  };
  successfulPatterns: number;
  negativeExamples: number;
  uniqueConversationsWithAi: number;
  conversionRate: number;
  conversionSample: number;
  purchasedAfterAi: number;
  topIntents: [string, number][];
  funnel?: {
    stages: Record<FunnelStage, number>;
    drops: { from: FunnelStage; to: FunnelStage; dropPct: number }[];
  };
  providerStats?: {
    total: number;
    byProvider: Record<string, number>;
    fallbackPct: number;
    avgConfidence: number | null;
    autoSendPct: number;
  };
  recentAiFailures?: { severity: string; provider: string; message: string; at: string | null }[];
  campaignAttribution?: { campaign: string; leads: number; purchased: number }[];
  errors?: string[];
}

type FunnelStage = 'first_message' | 'discovery' | 'pricing_inquiry' | 'objection' | 'commitment' | 'purchased';

const ALLOWED_ROLES = ['admin', 'team_leader'];

const INTENT_LABELS: Record<string, string> = {
  greeting: '👋 ترحيب',
  inquiry: '❓ استفسار',
  pricing: '💰 سعر',
  service_request: '🛠️ طلب خدمة',
  follow_up: '🔁 متابعة',
  complaint: '⚠️ شكوى',
  objection: '🛑 اعتراض',
  closing: '✅ إغلاق',
  other: '📝 أخرى',
};

const FUNNEL_LABELS: Record<FunnelStage, string> = {
  first_message: 'أول رسالة',
  discovery: 'تشخيص الاحتياج',
  pricing_inquiry: 'سؤال السعر',
  objection: 'اعتراض',
  commitment: 'نية شراء',
  purchased: 'شراء',
};

const FUNNEL_ORDER: FunnelStage[] = ['first_message', 'discovery', 'pricing_inquiry', 'objection', 'commitment', 'purchased'];

export default function AiPerformancePage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const userRole = (user as { role?: string })?.role;

  const [stats, setStats] = useState<AiStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(30);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (userLoading) return;
    if (!user) {
      router.push('/login');
    } else if (!ALLOWED_ROLES.includes(userRole || '')) {
      router.push('/dashboard');
    }
  }, [user, userLoading, userRole, router]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { getAuth } = await import('firebase/auth');
      const idToken = await getAuth().currentUser?.getIdToken();
      if (!idToken) {
        setError('لا توجد جلسة دخول');
        return;
      }
      const res = await apiFetch(`/api/whatsapp/ai-stats?days=${days}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json();
      if (res.ok) {
        setStats(data);
      } else {
        setError(`${data.error || res.status}: ${data.detail || ''}`);
      }
    } catch (err) {
      setError(`${err}`);
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    if (ALLOWED_ROLES.includes(userRole || '')) load();
  }, [userRole, load]);

  if (userLoading || !user || !ALLOWED_ROLES.includes(userRole || '')) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
            <Bot className="h-6 w-6 text-purple-600" />
            أداء الـ AI
          </h1>
          <p className="text-sm text-muted-foreground">إحصائيات وتحليل ردود الذكاء الاصطناعي</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={String(days)} onValueChange={(v) => setDays(Number(v))}>
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">آخر 7 أيام</SelectItem>
              <SelectItem value="30">آخر 30 يوم</SelectItem>
              <SelectItem value="90">آخر 90 يوم</SelectItem>
            </SelectContent>
          </Select>
          <Button onClick={load} disabled={loading} size="sm" variant="outline">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin" />
        </div>
      ) : !stats ? (
        <Card>
          <CardContent className="py-12 text-center">
            <p className="text-muted-foreground mb-2">فشل تحميل البيانات</p>
            {error && <p className="text-xs text-red-500 break-words">{error}</p>}
            <Button onClick={load} size="sm" variant="outline" className="mt-3">
              <RefreshCw className="h-4 w-4 me-1" /> إعادة المحاولة
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Top stats grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard
              icon={Bot}
              label="عدد ردود AI"
              value={stats.aiRepliesCount.toLocaleString()}
              color="text-purple-600"
              bg="bg-purple-50 dark:bg-purple-900/20"
            />
            <StatCard
              icon={Sparkles}
              label="محادثات استخدمت AI"
              value={stats.uniqueConversationsWithAi.toLocaleString()}
              color="text-indigo-600"
              bg="bg-indigo-50 dark:bg-indigo-900/20"
            />
            <StatCard
              icon={TrendingUp}
              label="معدل التحويل لبيع"
              value={`${stats.conversionRate.toFixed(1)}%`}
              hint={`عينة: ${stats.purchasedAfterAi}/${stats.conversionSample}`}
              color="text-emerald-600"
              bg="bg-emerald-50 dark:bg-emerald-900/20"
            />
            <StatCard
              icon={ThumbsUp}
              label="رضا المودريتور"
              value={stats.ratings.positiveRate !== null ? `${stats.ratings.positiveRate.toFixed(0)}%` : '—'}
              hint={`${stats.ratings.up} 👍 / ${stats.ratings.down} 👎`}
              color="text-amber-600"
              bg="bg-amber-50 dark:bg-amber-900/20"
            />
          </div>

          {/* Learning + Avoidance */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Card className="border-emerald-200 dark:border-emerald-800 bg-emerald-50/30 dark:bg-emerald-900/10">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-emerald-600" />
                  أنماط النجاح المُتعلَّمة
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-3xl font-bold text-emerald-700 dark:text-emerald-300">{stats.successfulPatterns}</p>
                <p className="text-xs text-muted-foreground mt-1">تلقائيًا من البيعات الناجحة</p>
              </CardContent>
            </Card>
            <Card className="border-red-200 dark:border-red-800 bg-red-50/30 dark:bg-red-900/10">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-red-600" />
                  أمثلة سيئة (للتجنّب)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-3xl font-bold text-red-700 dark:text-red-300">{stats.negativeExamples}</p>
                <p className="text-xs text-muted-foreground mt-1">من تقييم 👎 المودريتور</p>
              </CardContent>
            </Card>
          </div>

          {/* Top intents */}
          {stats.topIntents.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">📊 أهم النوايا في المحادثات الناجحة</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {stats.topIntents.map(([intent, count]) => {
                    const max = stats.topIntents[0][1];
                    const pct = (count / max) * 100;
                    return (
                      <div key={intent} className="flex items-center gap-3">
                        <span className="text-sm w-32 shrink-0">{INTENT_LABELS[intent] || intent}</span>
                        <div className="flex-1 h-6 bg-slate-100 dark:bg-slate-800 rounded relative overflow-hidden">
                          <div
                            className="absolute inset-y-0 right-0 bg-gradient-to-l from-purple-500 to-indigo-500 rounded"
                            style={{ width: `${pct}%` }}
                          />
                          <span className="absolute inset-0 flex items-center justify-end pr-2 text-xs font-medium">
                            {count}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Conversion funnel */}
          {stats.funnel && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">🧭 مسار التحويل</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  {FUNNEL_ORDER.map((stage) => (
                    <div key={stage} className="rounded border bg-background p-3">
                      <p className="text-lg font-bold">{(stats.funnel?.stages?.[stage] || 0).toLocaleString()}</p>
                      <p className="text-[11px] text-muted-foreground">{FUNNEL_LABELS[stage]}</p>
                    </div>
                  ))}
                </div>
                {stats.funnel.drops.length > 0 && (
                  <div className="space-y-2">
                    {stats.funnel.drops.map((drop) => (
                      <div key={`${drop.from}-${drop.to}`} className="flex items-center justify-between gap-3 text-sm border-b last:border-0 pb-2 last:pb-0">
                        <span className="text-muted-foreground">
                          {FUNNEL_LABELS[drop.from]} ← {FUNNEL_LABELS[drop.to]}
                        </span>
                        <Badge variant={drop.dropPct >= 60 ? 'destructive' : drop.dropPct >= 35 ? 'secondary' : 'outline'}>
                          فقد {Math.max(0, drop.dropPct)}%
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Health summary */}
          <Card className="border-blue-200 dark:border-blue-800 bg-blue-50/30 dark:bg-blue-900/10">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <span>🩺 الحالة العامة للـ AI</span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-2 text-sm">
                <HealthRow
                  label="معدل الرضا"
                  // `!positiveRate` كانت بتعامل 0% الحقيقية (كل التقييمات سلبية) كأنها
                  // «بدون بيانات» رمادي — أسوأ نتيجة ممكنة كانت بتتعرض محايدة.
                  status={stats.ratings.positiveRate == null ? 'neutral' : stats.ratings.positiveRate >= 70 ? 'good' : stats.ratings.positiveRate >= 50 ? 'warn' : 'bad'}
                  detail={stats.ratings.positiveRate !== null ? `${stats.ratings.positiveRate.toFixed(0)}%` : 'لم يتم التقييم بعد'}
                />
                <HealthRow
                  label="معدل التحويل لبيع"
                  status={stats.conversionRate >= 30 ? 'good' : stats.conversionRate >= 15 ? 'warn' : 'bad'}
                  detail={`${stats.conversionRate.toFixed(1)}%`}
                />
                <HealthRow
                  label="حجم التعلم"
                  status={stats.successfulPatterns >= 20 ? 'good' : stats.successfulPatterns >= 5 ? 'warn' : 'bad'}
                  detail={`${stats.successfulPatterns} نمط ناجح`}
                />
                {stats.providerStats && (
                  <>
                    <HealthRow
                      label="نسبة الردود البديلة (fallback)"
                      status={stats.providerStats.fallbackPct <= 5 ? 'good' : stats.providerStats.fallbackPct <= 20 ? 'warn' : 'bad'}
                      detail={`${stats.providerStats.fallbackPct}% (Gemini ${stats.providerStats.byProvider.gemini || 0} · Zen ${stats.providerStats.byProvider['zen-fallback'] || 0} · Groq ${stats.providerStats.byProvider['groq-fallback'] || 0} · ثابت ${stats.providerStats.byProvider.deterministic || 0})`}
                    />
                    <HealthRow
                      label="متوسط ثقة الـ AI"
                      status={stats.providerStats.avgConfidence == null ? 'neutral' : stats.providerStats.avgConfidence >= 0.75 ? 'good' : stats.providerStats.avgConfidence >= 0.5 ? 'warn' : 'bad'}
                      detail={stats.providerStats.avgConfidence != null ? stats.providerStats.avgConfidence.toFixed(2) : 'لا يوجد'}
                    />
                  </>
                )}
              </div>
              {stats.recentAiFailures && stats.recentAiFailures.length > 0 && (
                <div className="mt-3 border-t pt-2">
                  <p className="text-xs font-medium mb-1">⚠️ آخر أعطال الـ AI</p>
                  <div className="space-y-1">
                    {stats.recentAiFailures.map((f, i) => (
                      <div key={i} className="text-[11px] text-muted-foreground flex items-start gap-1">
                        <span>{f.severity === 'critical' ? '🔴' : '⚠️'}</span>
                        <span className="truncate">[{f.provider}] {f.message}{f.at ? ` · ${new Date(f.at).toLocaleString('ar-EG')}` : ''}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {stats.campaignAttribution && stats.campaignAttribution.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">📣 عزو الحملات (Click-to-WhatsApp)</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-1.5 text-sm">
                  <div className="flex justify-between text-xs text-muted-foreground font-medium border-b pb-1">
                    <span>الحملة</span><span>عملاء محتملين / اشتروا</span>
                  </div>
                  {stats.campaignAttribution.map((c, i) => (
                    <div key={i} className="flex justify-between gap-2">
                      <span className="truncate">{c.campaign}</span>
                      <span className="shrink-0 tabular-nums">
                        {c.leads} / <span className="font-bold text-emerald-700 dark:text-emerald-300">{c.purchased}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function StatCard({ icon: Icon, label, value, hint, color, bg }: { icon: React.ElementType; label: string; value: string; hint?: string; color: string; bg: string; }) {
  return (
    <Card>
      <CardContent className="pt-4 pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className={`p-1.5 rounded ${bg}`}>
            <Icon className={`h-4 w-4 ${color}`} />
          </div>
        </div>
        <p className="text-2xl font-bold mt-2">{value}</p>
        <p className="text-xs text-muted-foreground">{label}</p>
        {hint && <p className="text-[10px] text-muted-foreground/70 mt-0.5">{hint}</p>}
      </CardContent>
    </Card>
  );
}

function HealthRow({ label, status, detail }: { label: string; status: 'good' | 'warn' | 'bad' | 'neutral'; detail: string }) {
  const map: Record<string, { dot: string; tag: string; color: string }> = {
    good: { dot: 'bg-emerald-500', tag: 'ممتاز', color: 'text-emerald-700 dark:text-emerald-300' },
    warn: { dot: 'bg-amber-500', tag: 'متوسط', color: 'text-amber-700 dark:text-amber-300' },
    bad: { dot: 'bg-red-500', tag: 'يحتاج تحسين', color: 'text-red-700 dark:text-red-300' },
    neutral: { dot: 'bg-slate-400', tag: 'بدون بيانات', color: 'text-slate-600 dark:text-slate-400' },
  };
  const m = map[status];
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 border-b border-blue-100 dark:border-blue-800/50 last:border-0">
      <div className="flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full ${m.dot}`} />
        <span className="font-medium">{label}</span>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">{detail}</span>
        <Badge variant="outline" className={`text-[10px] ${m.color}`}>{m.tag}</Badge>
      </div>
    </div>
  );
}
