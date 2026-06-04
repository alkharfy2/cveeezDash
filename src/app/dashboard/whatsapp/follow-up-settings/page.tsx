'use client';

import { useEffect, useState } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { Loader2, Save, ArrowRight, Sparkles, Clock, MessageSquare } from 'lucide-react';
import { apiFetch } from "@/lib/api-client";

const ALLOWED_ROLES = ['admin', 'moderator_manager', 'team_leader'];

interface TaskTemplates {
  enabled: boolean;
  delayMinutes: number;
  language: string;
  templates: { in_progress?: string; to_review?: string; submitted?: string; done?: string; revision?: string };
}

interface WindowSettings {
  autoTemplateOnWindowClose: boolean;
  windowCloseTemplateName: string;
  windowCloseTemplateLanguage: string;
  windowCloseMaxRetries: number;
  proactiveBeforeCloseHours: number;
}

type SmartSegmentKey = 'cold_silent' | 'details_no_buy' | 'price_ghost' | 'post_sale';

interface SmartFollowUpSettings {
  enabled: boolean;
  segments: Record<SmartSegmentKey, boolean>;
  quietHoursStart: number;
  quietHoursEnd: number;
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
}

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
  const [windowSettings, setWindowSettings] = useState<WindowSettings>({
    autoTemplateOnWindowClose: true,
    windowCloseTemplateName: 'cveeez_returning_client',
    windowCloseTemplateLanguage: 'ar',
    windowCloseMaxRetries: 1,
    proactiveBeforeCloseHours: 2,
  });
  const [smartFollowUp, setSmartFollowUp] = useState<SmartFollowUpSettings>({
    enabled: true,
    segments: { cold_silent: true, details_no_buy: true, price_ghost: true, post_sale: true },
    quietHoursStart: 0,
    quietHoursEnd: 10,
  });
  const [stats, setStats] = useState<{ sent7d: number; pending: number } | null>(null);
  const [fuStats, setFuStats] = useState<FollowUpStats | null>(null);

  const userRole = (user as { role?: string })?.role;
  const allowed = !userLoading && user && ALLOWED_ROLES.includes(userRole || '');

  useEffect(() => {
    if (!allowed) return;
    (async () => {
      try {
        const res = await apiFetch('/api/whatsapp/settings');
        const data = await res.json();
        if (data.taskTemplates) setTaskTemplates(data.taskTemplates);
        if (data.window) setWindowSettings(data.window);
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
        body: JSON.stringify({ taskTemplates, window: windowSettings, smartFollowUp }),
      });
      if (!res.ok) throw new Error('فشل الحفظ');
      toast({ title: 'تم الحفظ', description: 'الإعدادات محفوظة' });
    } catch (err: unknown) {
      toast({ variant: 'destructive', title: 'خطأ', description: err instanceof Error ? err.message : 'فشل الحفظ' });
    } finally {
      setSaving(false);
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
        <p className="text-muted-foreground">ليس لديك صلاحية للوصول لهذه الصفحة</p>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 p-4 sm:p-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => router.back()}>
            <ArrowRight className="h-5 w-5" />
          </Button>
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Sparkles className="h-6 w-6 text-emerald-600" />
              إعدادات المتابعة الذكية
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              متابعة تلقائية بالكامل عبر AI — بدون تدخل بشري
            </p>
          </div>
        </div>
        <Button onClick={handleSave} disabled={saving} className="bg-emerald-600 hover:bg-emerald-700">
          {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
          حفظ
        </Button>
      </div>

      {/* Section 1: Task Status Templates */}
      <Card className="p-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <MessageSquare className="h-5 w-5 text-blue-600" />
              قوالب حسب حالة التاسك
            </h2>
            <p className="text-sm text-muted-foreground mt-1">
              تُرسل تلقائيًا بعد {taskTemplates.delayMinutes} دقائق من تغيير حالة التاسك
            </p>
          </div>
          <Switch
            checked={taskTemplates.enabled}
            onCheckedChange={(v) => setTaskTemplates({ ...taskTemplates, enabled: v })}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label>التأخير (دقائق)</Label>
            <Input
              type="number"
              min={5}
              max={60}
              value={taskTemplates.delayMinutes}
              onChange={(e) => setTaskTemplates({ ...taskTemplates, delayMinutes: parseInt(e.target.value) || 5 })}
              disabled={!taskTemplates.enabled}
            />
            <p className="text-xs text-muted-foreground">حد أدنى 5 دقائق</p>
          </div>
          <div className="space-y-2">
            <Label>اللغة</Label>
            <Input
              value={taskTemplates.language}
              onChange={(e) => setTaskTemplates({ ...taskTemplates, language: e.target.value })}
              disabled={!taskTemplates.enabled}
              placeholder="ar"
            />
          </div>
        </div>

        <div className="space-y-3 pt-3 border-t">
          <Label>القوالب المربوطة بكل حالة (اسم القالب من Meta)</Label>
          {Object.entries(STATUS_LABELS).map(([status, label]) => (
            <div key={status} className="flex items-center gap-3">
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
                className="flex-1"
              />
            </div>
          ))}
        </div>
      </Card>

      {/* Section 2: Proactive Window Reopen */}
      <Card className="p-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <Clock className="h-5 w-5 text-purple-600" />
              إعادة فتح نافذة المحادثة (استباقي)
            </h2>
            <p className="text-sm text-muted-foreground mt-1">
              يبعت قالب قبل انتهاء الـ24 ساعة بـ{windowSettings.proactiveBeforeCloseHours} ساعات للحفاظ على نافذة الرد المجانية
            </p>
          </div>
          <Switch
            checked={windowSettings.autoTemplateOnWindowClose}
            onCheckedChange={(v) => setWindowSettings({ ...windowSettings, autoTemplateOnWindowClose: v })}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label>قبل الإغلاق بـ (ساعات)</Label>
            <Input
              type="number"
              min={1}
              max={12}
              value={windowSettings.proactiveBeforeCloseHours}
              onChange={(e) => setWindowSettings({ ...windowSettings, proactiveBeforeCloseHours: parseInt(e.target.value) || 2 })}
              disabled={!windowSettings.autoTemplateOnWindowClose}
            />
          </div>
          <div className="space-y-2">
            <Label>أقصى محاولات لكل عميل</Label>
            <Input
              type="number"
              min={1}
              max={5}
              value={windowSettings.windowCloseMaxRetries}
              onChange={(e) => setWindowSettings({ ...windowSettings, windowCloseMaxRetries: parseInt(e.target.value) || 1 })}
              disabled={!windowSettings.autoTemplateOnWindowClose}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label>اسم القالب</Label>
            <Input
              value={windowSettings.windowCloseTemplateName}
              onChange={(e) => setWindowSettings({ ...windowSettings, windowCloseTemplateName: e.target.value })}
              disabled={!windowSettings.autoTemplateOnWindowClose}
            />
          </div>
          <div className="space-y-2">
            <Label>اللغة</Label>
            <Input
              value={windowSettings.windowCloseTemplateLanguage}
              onChange={(e) => setWindowSettings({ ...windowSettings, windowCloseTemplateLanguage: e.target.value })}
              disabled={!windowSettings.autoTemplateOnWindowClose}
            />
          </div>
        </div>
      </Card>

      {/* Section 3: Smart in-window AI follow-up (zero templates) */}
      <Card className="p-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-emerald-600" />
              المتابعة الذكية داخل النافذة (رسائل AI — بدون قوالب)
            </h2>
            <p className="text-sm text-muted-foreground mt-1">
              الـAI بيبعت رسالة متابعة مخصّصة لكل شريحة، للعملاء اللي لسه جوّه نافذة الـ24 ساعة فقط — رسائل عادية مجانية، صفر قوالب.
            </p>
          </div>
          <Switch
            checked={smartFollowUp.enabled}
            onCheckedChange={(v) => setSmartFollowUp({ ...smartFollowUp, enabled: v })}
          />
        </div>

        <div className="space-y-3 pt-3 border-t">
          <Label>الشرائح اللي نتابعها</Label>
          {(Object.keys(SEGMENT_LABELS) as SmartSegmentKey[]).map((key) => (
            <div key={key} className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium">{SEGMENT_LABELS[key].title}</div>
                <div className="text-xs text-muted-foreground">{SEGMENT_LABELS[key].desc}</div>
              </div>
              <Switch
                checked={smartFollowUp.segments[key]}
                disabled={!smartFollowUp.enabled}
                onCheckedChange={(v) =>
                  setSmartFollowUp({ ...smartFollowUp, segments: { ...smartFollowUp.segments, [key]: v } })
                }
              />
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t">
          <div className="space-y-2">
            <Label>ساعات الهدوء — من (توقيت القاهرة)</Label>
            <Input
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
            <Input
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
          <p className="text-xs text-muted-foreground sm:col-span-2">
            مثال: من 0 إلى 10 = مفيش رسايل من منتصف الليل لحد 10 صباحًا. لازم الكرون يشتغل كل ساعة (عبر cron-job.org) عشان نلحق العملاء قبل ما النافذة تقفل.
          </p>
        </div>
      </Card>

      {/* Follow-up performance dashboard */}
      {fuStats && (
        <Card className="p-6 space-y-4">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-emerald-600" />
            داش بورد المتابعة
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 bg-muted rounded-lg text-center">
              <p className="text-2xl font-bold">{fuStats.messagesSent}</p>
              <p className="text-xs text-muted-foreground">رسائل متابعة اتبعتت</p>
            </div>
            <div className="p-3 bg-blue-50 dark:bg-blue-950/30 rounded-lg text-center">
              <p className="text-2xl font-bold text-blue-600">{fuStats.peopleFollowedUp}</p>
              <p className="text-xs text-muted-foreground">عملاء اتبعتلهم</p>
            </div>
            <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-lg text-center">
              <p className="text-2xl font-bold text-emerald-600">{fuStats.peopleReplied}</p>
              <p className="text-xs text-muted-foreground">ردّوا ✅</p>
            </div>
            <div className="p-3 bg-amber-50 dark:bg-amber-950/30 rounded-lg text-center">
              <p className="text-2xl font-bold text-amber-600">{fuStats.peopleNoReply}</p>
              <p className="text-xs text-muted-foreground">مردّوش ❌</p>
            </div>
          </div>
          {fuStats.peopleFollowedUp > 0 && (
            <p className="text-xs text-muted-foreground">
              نسبة الرد: {Math.round((fuStats.peopleReplied / fuStats.peopleFollowedUp) * 100)}%
            </p>
          )}

          {fuStats.awaiting.length > 0 && (
            <div className="space-y-2 pt-3 border-t">
              <Label>اتبعتلهم متابعة ولسه مردّوش ({fuStats.awaiting.length})</Label>
              <div className="space-y-1.5 max-h-64 overflow-auto">
                {fuStats.awaiting.map((a) => (
                  <div key={a.id} className="flex items-center justify-between gap-2 text-sm p-2 bg-muted/50 rounded">
                    <span className="font-medium truncate">{a.clientName || a.clientPhone}</span>
                    <span className="text-xs text-muted-foreground shrink-0">
                      {a.segment ? SEGMENT_LABELS[a.segment as SmartSegmentKey]?.title || a.segment : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Section 4: Stats */}
      {stats && (
        <Card className="p-6">
          <h2 className="text-lg font-semibold mb-3">حالة النظام</h2>
          <div className="grid grid-cols-2 gap-4">
            <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-lg">
              <p className="text-xs text-muted-foreground">رسائل مجدولة (في الانتظار)</p>
              <p className="text-2xl font-bold text-emerald-600">{stats.pending}</p>
            </div>
            <div className="p-3 bg-blue-50 dark:bg-blue-950/30 rounded-lg">
              <p className="text-xs text-muted-foreground">معالجة الجدولة</p>
              <p className="text-sm font-semibold text-blue-600">كل 5 دقائق</p>
            </div>
          </div>
        </Card>
      )}

      {/* Info */}
      <Card className="p-6 bg-amber-50 dark:bg-amber-950/30 border-amber-200">
        <h3 className="font-semibold mb-2">📋 كيف يعمل النظام؟</h3>
        <ul className="space-y-1.5 text-sm text-muted-foreground list-disc list-inside">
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
