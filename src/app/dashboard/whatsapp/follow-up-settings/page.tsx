'use client';

import { useEffect, useState } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { PageHeader, Section, StatCard, fmtNumber } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { Loader2, Save, ArrowRight, Sparkles, MessageSquare } from 'lucide-react';
import { apiFetch } from "@/lib/api-client";

const ALLOWED_ROLES = ['admin', 'moderator_manager', 'team_leader'];

interface TaskTemplates {
  enabled: boolean;
  delayMinutes: number;
  language: string;
  templates: { in_progress?: string; to_review?: string; submitted?: string; done?: string; revision?: string };
}

type SmartSegmentKey = 'cold_silent' | 'details_no_buy' | 'price_ghost' | 'post_sale';

interface SmartFollowUpSettings {
  enabled: boolean;
  segments: Record<SmartSegmentKey, boolean>;
  quietHoursStart: number;
  quietHoursEnd: number;
  followUpWhileEscalated: boolean;
  followUpWithoutStage: boolean;
}

const SEGMENT_LABELS: Record<SmartSegmentKey, { title: string; desc: string }> = {
  cold_silent: { title: 'بعتت وسكتت', desc: 'بعت رسالة، رددنا، وسكت — رسالة دافئة ترجّع الحوار' },
  details_no_buy: { title: 'أخدت تفاصيل ومشترتش', desc: 'وصله السعر/التفاصيل وما اشتراش — عرض فحص مجاني + يلا نبدأ' },
  price_ghost: { title: 'سألت عن السعر وغابت', desc: 'سأل عن السعر واختفى — قيمة قبل سعر + عرض 20% معتمد' },
  post_sale: { title: 'بعد البيع (متابعة)', desc: 'اشترى واستلم — اطمئنان + ترقية/خدمة إضافية' },
};

interface FollowUpStats {
  messagesSent: number;
  peopleFollowedUp: number;
  peopleReplied: number;
  peopleNoReply: number;
  awaiting: Array<{ id: string; clientName: string; clientPhone: string; segment: string; sentAt: number | null }>;
  lastRun?: {
    scanned: number;
    sent: number;
    skipped: number;
    errors: number;
    shortCircuit: string | null;
    skipReasons: Record<string, number>;
    ranAt: number | null;
  } | null;
  bySegment?: Array<{ segment: string; sent: number; replied: number; replyRate: number }>;
}

interface DryRunResult {
  scanned: number;
  wouldSend: number;
  skipped: number;
  errors: number;
  shortCircuit: string | null;
  skipReasons: Record<string, number>;
}

// Human-readable Arabic labels for the engine's skip reasons (shown in the diagnostics card).
const SKIP_REASON_LABELS: Record<string, string> = {
  window_closed: 'النافذة قفلت (سكت أكتر من 24 ساعة)',
  not_enough_inactivity: 'لسه بدري على المتابعة',
  no_detectable_stage: 'مفيش مرحلة واضحة للعميل',
  escalated: 'محوّلة لموظف بشري',
  escalated_sensitive: 'تصعيد حسّاس (شكوى/دفع) — متخطّى للأمان',
  opted_out: 'ألغى الاشتراك (طلب الإيقاف)',
  has_skip_tag: 'متعلّمة (مكتملة/خسرانة/سبام)',
  resolved: 'المحادثة مقفولة',
  no_phone: 'مفيش رقم تليفون',
  throttled_1h: 'اتبعتت متابعة من أقل من ساعة',
  max_pre_sale_follow_ups: 'وصل الحد الأقصى للمتابعات',
  max_post_sale_follow_ups: 'وصل الحد الأقصى لمتابعات ما بعد البيع',
  not_enough_time_since_purchase: 'لسه بدري بعد الشراء',
  no_lastMessageAt: 'مفيش وقت لآخر رسالة',
};

const SHORT_CIRCUIT_LABELS: Record<string, string> = {
  quiet_hours: 'ساعات هدوء — مفيش إرسال دلوقتي',
  disabled: 'النظام متوقف من الإعدادات',
  not_initialized: 'مشكلة في الاتصال بقاعدة البيانات',
};

const STATUS_LABELS: Record<string, string> = {
  in_progress: 'قيد التنفيذ',
  to_review: 'قيد المراجعة',
  submitted: 'تم التسليم',
  done: 'مكتمل',
  revision: 'مطلوب تعديل',
};

export default function FollowUpSettingsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [taskTemplates, setTaskTemplates] = useState<TaskTemplates>({
    enabled: true,
    delayMinutes: 5,
    language: 'ar',
    templates: { to_review: 'cveeez_task_review', submitted: 'cveeez_task_delivered' },
  });
  const [smartFollowUp, setSmartFollowUp] = useState<SmartFollowUpSettings>({
    enabled: true,
    segments: { cold_silent: true, details_no_buy: true, price_ghost: true, post_sale: true },
    quietHoursStart: 0,
    quietHoursEnd: 10,
    followUpWhileEscalated: true,
    followUpWithoutStage: true,
  });
  const [stats, setStats] = useState<{ sent7d: number; pending: number } | null>(null);
  const [fuStats, setFuStats] = useState<FollowUpStats | null>(null);
  const [dryRun, setDryRun] = useState<DryRunResult | null>(null);
  const [dryRunLoading, setDryRunLoading] = useState(false);

  const userRole = (user as { role?: string })?.role;
  const allowed = !userLoading && user && ALLOWED_ROLES.includes(userRole || '');

  useEffect(() => {
    if (!allowed) return;
    (async () => {
      try {
        const res = await apiFetch('/api/whatsapp/settings');
        const data = await res.json();
        if (data.taskTemplates) setTaskTemplates(data.taskTemplates);
        if (data.smartFollowUp) setSmartFollowUp(data.smartFollowUp);

        // Lightweight stats from scheduled_messages collection
        const statsRes = await apiFetch('/api/whatsapp/scheduled');
        const statsData = await statsRes.json();
        const pending = (statsData.messages || []).length;
        setStats({ sent7d: 0, pending });

        // Follow-up performance dashboard
        try {
          const fuRes = await apiFetch('/api/whatsapp/follow-up-stats');
          if (fuRes.ok) setFuStats(await fuRes.json());
        } catch { /* ignore — dashboard is best-effort */ }
      } catch (err) {
        console.error('Failed to load settings:', err);
      } finally {
        setLoading(false);
      }
    })();
  }, [allowed]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await apiFetch('/api/whatsapp/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskTemplates, smartFollowUp }),
      });
      if (!res.ok) throw new Error('فشل الحفظ');
      toast({ title: 'تم الحفظ', description: 'الإعدادات محفوظة' });
    } catch (err: unknown) {
      toast({ variant: 'destructive', title: 'خطأ', description: err instanceof Error ? err.message : 'فشل الحفظ' });
    } finally {
      setSaving(false);
    }
  };

  const handleDryRun = async () => {
    setDryRunLoading(true);
    setDryRun(null);
    try {
      const res = await apiFetch('/api/whatsapp/follow-up-dry-run');
      if (!res.ok) throw new Error('فشل الفحص');
      setDryRun(await res.json());
    } catch (err: unknown) {
      toast({ variant: 'destructive', title: 'خطأ', description: err instanceof Error ? err.message : 'فشل الفحص' });
    } finally {
      setDryRunLoading(false);
    }
  };

  if (userLoading || loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (!allowed) {
    return (
      <div className="text-center py-12">
        <p className="text-text-muted">ليس لديك صلاحية للوصول لهذه الصفحة</p>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 p-4 sm:p-6 text-text">
      {/* Header */}
      <div className="flex flex-wrap items-start gap-3">
        <Button variant="ghost" size="icon" onClick={() => router.back()}>
          <ArrowRight className="h-5 w-5" />
        </Button>
        <div className="relative min-w-0 flex-1 [&_h1]:ps-9">
          <Sparkles className="absolute start-0 top-1 h-6 w-6 text-success" />
          <PageHeader title="إعدادات المتابعة الذكية" description="متابعة تلقائية بالكامل عبر AI — بدون تدخل بشري" actions={
            <Button onClick={handleSave} disabled={saving} className="bg-primary text-primary-foreground hover:bg-primary/90">
              {saving ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Save className="h-4 w-4 me-2" />}
              حفظ
            </Button>
          } />
        </div>
      </div>

      {/* Section 1: Task Status Templates */}
      <Section title="قوالب حسب حالة التاسك" className="relative rounded-2xl p-5 sm:p-6 space-y-4 [&>h2]:ps-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <MessageSquare className="absolute start-5 top-5 sm:start-6 sm:top-6 h-5 w-5 text-info !mt-0" />
            <p className="text-sm text-text-muted mt-1">
              تُرسل تلقائيًا بعد {fmtNumber(taskTemplates.delayMinutes)} دقائق من تغيير حالة التاسك
            </p>
          </div>
          <Switch className="shrink-0 data-[state=unchecked]:bg-border"
            checked={taskTemplates.enabled}
            onCheckedChange={(v) => setTaskTemplates({ ...taskTemplates, enabled: v })}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label>التأخير (دقائق)</Label>
            <Input className="min-w-0 border-border bg-surface text-text"
              type="number"
              min={5}
              max={60}
              value={taskTemplates.delayMinutes}
              onChange={(e) => setTaskTemplates({ ...taskTemplates, delayMinutes: parseInt(e.target.value) || 5 })}
              disabled={!taskTemplates.enabled}
            />
            <p className="text-xs text-text-muted">حد أدنى 5 دقائق</p>
          </div>
          <div className="space-y-2">
            <Label>اللغة</Label>
            <Input className="min-w-0 border-border bg-surface text-text"
              value={taskTemplates.language}
              onChange={(e) => setTaskTemplates({ ...taskTemplates, language: e.target.value })}
              disabled={!taskTemplates.enabled}
              placeholder="ar"
            />
          </div>
        </div>

        <div className="space-y-3 pt-3 border-t border-border">
          <Label>القوالب المربوطة بكل حالة (اسم القالب من Meta)</Label>
          {Object.entries(STATUS_LABELS).map(([status, label]) => (
            <div key={status} className="flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="w-32 text-sm font-medium">{label}</div>
              <Input
                value={taskTemplates.templates[status as keyof typeof taskTemplates.templates] || ''}
                onChange={(e) =>
                  setTaskTemplates({
                    ...taskTemplates,
                    templates: { ...taskTemplates.templates, [status]: e.target.value || undefined },
                  })
                }
                disabled={!taskTemplates.enabled}
                placeholder="اسم القالب أو اتركه فارغ"
                className="min-w-0 w-full flex-1 bg-surface border-border text-text"
              />
            </div>
          ))}
        </div>
      </Section>

      {/* Section 3: Smart in-window AI follow-up (zero templates) */}
      <Section title="المتابعة الذكية داخل النافذة (رسائل AI — بدون قوالب)" className="relative rounded-2xl p-5 sm:p-6 space-y-4 [&>h2]:ps-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <Sparkles className="absolute start-5 top-5 sm:start-6 sm:top-6 h-5 w-5 text-success !mt-0" />
            <p className="text-sm text-text-muted mt-1">
              الـAI بيبعت رسالة متابعة مخصّصة لكل شريحة، للعملاء اللي لسه جوّه نافذة الـ24 ساعة فقط — رسائل عادية مجانية، صفر قوالب.
            </p>
          </div>
          <Switch className="shrink-0 data-[state=unchecked]:bg-border"
            checked={smartFollowUp.enabled}
            onCheckedChange={(v) => setSmartFollowUp({ ...smartFollowUp, enabled: v })}
          />
        </div>

        <div className="space-y-3 pt-3 border-t border-border">
          <Label>الشرائح اللي نتابعها</Label>
          {(Object.keys(SEGMENT_LABELS) as SmartSegmentKey[]).map((key) => (
            <div key={key} className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium">{SEGMENT_LABELS[key].title}</div>
                <div className="text-xs text-text-muted">{SEGMENT_LABELS[key].desc}</div>
              </div>
              <Switch className="shrink-0 data-[state=unchecked]:bg-border"
                checked={smartFollowUp.segments[key]}
                disabled={!smartFollowUp.enabled}
                onCheckedChange={(v) =>
                  setSmartFollowUp({ ...smartFollowUp, segments: { ...smartFollowUp.segments, [key]: v } })
                }
              />
            </div>
          ))}
        </div>

        <div className="space-y-3 pt-3 border-t border-border">
          <Label>حالات إضافية نتابعها</Label>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium">حتى لو محوّلة لموظف بشري</div>
              <div className="text-xs text-text-muted">
                نتابع برده لو الموظف نفسه سكت — بنوقف الإرسال أوتوماتيك لو في رد حديث منه. (الشكاوى ومشاكل الدفع متخطّاة دايمًا للأمان)
              </div>
            </div>
            <Switch className="shrink-0 data-[state=unchecked]:bg-border"
              checked={smartFollowUp.followUpWhileEscalated}
              disabled={!smartFollowUp.enabled}
              onCheckedChange={(v) => setSmartFollowUp({ ...smartFollowUp, followUpWhileEscalated: v })}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium">حتى لو مفيش مرحلة واضحة</div>
              <div className="text-xs text-text-muted">
                العملاء اللي لسه ما اتصنّفوش — بنبعتلهم رسالة ترحيب لطيفة ترجّع الحوار بدل ما نتجاهلهم.
              </div>
            </div>
            <Switch className="shrink-0 data-[state=unchecked]:bg-border"
              checked={smartFollowUp.followUpWithoutStage}
              disabled={!smartFollowUp.enabled}
              onCheckedChange={(v) => setSmartFollowUp({ ...smartFollowUp, followUpWithoutStage: v })}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-border">
          <div className="space-y-2">
            <Label>ساعات الهدوء — من (توقيت القاهرة)</Label>
            <Input className="min-w-0 border-border bg-surface text-text"
              type="number"
              min={0}
              max={23}
              value={smartFollowUp.quietHoursStart}
              onChange={(e) =>
                setSmartFollowUp({ ...smartFollowUp, quietHoursStart: Math.min(23, Math.max(0, parseInt(e.target.value) || 0)) })
              }
              disabled={!smartFollowUp.enabled}
            />
          </div>
          <div className="space-y-2">
            <Label>إلى (مفيش رسايل قبل الساعة دي)</Label>
            <Input className="min-w-0 border-border bg-surface text-text"
              type="number"
              min={0}
              max={23}
              value={smartFollowUp.quietHoursEnd}
              onChange={(e) =>
                setSmartFollowUp({ ...smartFollowUp, quietHoursEnd: Math.min(23, Math.max(0, parseInt(e.target.value) || 0)) })
              }
              disabled={!smartFollowUp.enabled}
            />
          </div>
          <p className="text-xs text-text-muted sm:col-span-2">
            المتابعة مابتطلعش قبل 10 الصبح ولا بعد 10 بالليل مهما كانت الساعات هنا — الساعات دي بتضيّق الوقت بس.
            مثال: من 0 إلى 10 = مفيش رسايل من منتصف الليل لحد 10 صباحًا. لازم الكرون يشتغل كل ساعة (عبر cron-job.org) عشان نلحق العملاء قبل ما النافذة تقفل.
          </p>
        </div>
      </Section>

      {/* Follow-up performance dashboard */}
      {fuStats && (
        <Section title="داش بورد المتابعة" className="relative rounded-2xl p-5 sm:p-6 space-y-4 [&>h2]:ps-7">
          <MessageSquare className="absolute start-5 top-5 sm:start-6 sm:top-6 h-5 w-5 text-success !mt-0" />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
            <StatCard value={fmtNumber(fuStats.messagesSent)} label="رسائل متابعة اتبعتت" variant="default" />
            <StatCard value={fmtNumber(fuStats.peopleFollowedUp)} label="عملاء اتبعتلهم" variant="violet" />
            <StatCard value={fmtNumber(fuStats.peopleReplied)} label="ردّوا ✅" variant="emerald" />
            <StatCard value={fmtNumber(fuStats.peopleNoReply)} label="مردّوش ❌" variant="orange" />
          </div>
          {fuStats.peopleFollowedUp > 0 && (
            <p className="text-xs text-text-muted">
              نسبة الرد: {fmtNumber(Math.round((fuStats.peopleReplied / fuStats.peopleFollowedUp) * 100))}%
            </p>
          )}

          {/* Per-segment reply rate — which offer closes more */}
          {fuStats.bySegment && fuStats.bySegment.length > 0 && (
            <div className="space-y-2 pt-3 border-t border-border">
              <Label>نسبة الرد لكل شريحة</Label>
              <div className="space-y-1.5">
                {fuStats.bySegment.map((s) => (
                  <div key={s.segment} className="flex items-center justify-between gap-2 text-sm p-2 bg-surface rounded">
                    <span className="min-w-0 font-medium break-words">
                      {SEGMENT_LABELS[s.segment as SmartSegmentKey]?.title || s.segment}
                    </span>
                    <span className="text-xs text-text-muted shrink-0">
                      {fmtNumber(s.replied)}/{fmtNumber(s.sent)} · <span className="font-semibold text-text">{fmtNumber(s.replyRate)}%</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Run a live diagnostic on demand (no curl / secret needed) */}
          <div className="space-y-2 pt-3 border-t border-border">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>فحص فوري — مين هيتبعتله دلوقتي ومين لأ</Label>
              <Button className="border-border bg-surface text-text" size="sm" variant="outline" onClick={handleDryRun} disabled={dryRunLoading}>
                {dryRunLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'افحص الآن'}
              </Button>
            </div>
            {dryRun && (
              <div className="space-y-2">
                <p className="text-xs text-text-muted">
                  فحص {fmtNumber(dryRun.scanned)} محادثة · هيتبعت لـ <span className="font-semibold text-success">{fmtNumber(dryRun.wouldSend)}</span> · اتخطّى {fmtNumber(dryRun.skipped)}
                  {dryRun.errors > 0 ? ` · أخطاء ${fmtNumber(dryRun.errors)}` : ''}
                </p>
                {Object.keys(dryRun.skipReasons).length > 0 && (
                  <div className="space-y-1">
                    {Object.entries(dryRun.skipReasons)
                      .sort((a, b) => b[1] - a[1])
                      .map(([reason, count]) => (
                        <div key={reason} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface border border-border text-xs text-text">
                          <span className="min-w-0 break-words">{SKIP_REASON_LABELS[reason] || reason}</span>
                          <span className="font-semibold shrink-0">{fmtNumber(count)}</span>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Diagnostics: why did the last cron run send (or not)? */}
          {fuStats.lastRun && (
            <div className="space-y-2 pt-3 border-t border-border">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>آخر فحص للمتابعة الذكية</Label>
                {fuStats.lastRun.ranAt && (
                  <span className="text-xs text-text-muted">
                    {new Date(fuStats.lastRun.ranAt).toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' })}
                  </span>
                )}
              </div>
              {fuStats.lastRun.shortCircuit ? (
                <p className="text-sm text-warning">
                  ⚠️ {SHORT_CIRCUIT_LABELS[fuStats.lastRun.shortCircuit] || fuStats.lastRun.shortCircuit}
                </p>
              ) : (
                <p className="text-xs text-text-muted">
                  فحص {fmtNumber(fuStats.lastRun.scanned)} محادثة · بعت {fmtNumber(fuStats.lastRun.sent)} · تخطّى {fmtNumber(fuStats.lastRun.skipped)}
                  {fuStats.lastRun.errors > 0 ? ` · أخطاء ${fmtNumber(fuStats.lastRun.errors)}` : ''}
                </p>
              )}
              {Object.keys(fuStats.lastRun.skipReasons).length > 0 && (
                <div className="space-y-1">
                  {Object.entries(fuStats.lastRun.skipReasons)
                    .sort((a, b) => b[1] - a[1])
                    .map(([reason, count]) => (
                      <div key={reason} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-surface border border-border text-xs text-text">
                        <span className="min-w-0 break-words">{SKIP_REASON_LABELS[reason] || reason}</span>
                        <span className="font-semibold shrink-0">{fmtNumber(count)}</span>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}

          {fuStats.awaiting.length > 0 && (
            <div className="space-y-2 pt-3 border-t border-border">
              <Label>اتبعتلهم متابعة ولسه مردّوش ({fmtNumber(fuStats.awaiting.length)})</Label>
              <div className="space-y-1.5 max-h-64 overflow-auto">
                {fuStats.awaiting.map((a) => (
                  <div key={a.id} className="flex items-center justify-between gap-2 text-sm p-2 bg-surface rounded">
                    <span className="min-w-0 font-medium break-words">{a.clientName || a.clientPhone}</span>
                    <span className="text-xs text-text-muted shrink-0">
                      {a.segment ? SEGMENT_LABELS[a.segment as SmartSegmentKey]?.title || a.segment : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Section>
      )}

      {/* Section 4: Stats */}
      {stats && (
        <Card className="rounded-2xl border-border bg-surface text-text p-6">
          <h2 className="text-lg font-semibold mb-3">حالة النظام</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <StatCard value={fmtNumber(stats.pending)} label="رسائل مجدولة (في الانتظار)" variant="emerald" />
            <div className="p-3 bg-info/10 rounded-lg">
              <p className="text-xs text-text-muted">معالجة الجدولة</p>
              <p className="text-sm font-semibold text-info">كل 5 دقائق</p>
            </div>
          </div>
        </Card>
      )}

      {/* Info */}
      <Card className="rounded-2xl text-text p-5 sm:p-6 bg-warning/10 border-warning/30">
        <h3 className="font-semibold mb-2">📋 كيف يعمل النظام؟</h3>
        <ul className="space-y-1.5 text-sm text-text-muted list-disc list-inside">
          <li>الـAI يتابع تلقائيًا — لا يحتاج أي تدخل بشري</li>
          <li>عملاء إعلانات Click-to-WhatsApp يحصلون على نافذة 72 ساعة مجانية كاملة</li>
          <li>عند تغيير حالة التاسك (مثلاً قيد المراجعة) يُرسل القالب المناسب بعد التأخير المحدد</li>
          <li>قوالب utility داخل النافذة المفتوحة = مجانية تمامًا</li>
          <li>القالب الاستباقي يحافظ على بقاء النافذة مفتوحة قبل إغلاقها</li>
        </ul>
      </Card>
    </div>
  );
}
