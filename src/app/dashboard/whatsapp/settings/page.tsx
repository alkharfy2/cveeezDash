'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { Loader2, Sparkles, Users, Clock, Plus, Trash2, ArrowRight, Timer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import Link from 'next/link';

function parseHHmmToMinutes(value: string): number | null {
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(value)) return null;
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function getNowMinutesInTimeZone(timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 'NaN');
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 'NaN');
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
    return hour * 60 + minute;
  } catch {
    return null;
  }
}

function isScheduleActiveNow(enabled: boolean, start: string, end: string, timeZone: string): boolean {
  if (!enabled) return true;
  const startMin = parseHHmmToMinutes(start);
  const endMin = parseHHmmToMinutes(end);
  const nowMin = getNowMinutesInTimeZone(timeZone || 'Africa/Cairo');

  if (startMin === null || endMin === null || nowMin === null) return false;
  if (startMin === endMin) return false;

  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }

  return nowMin >= startMin || nowMin < endMin;
}

export default function WhatsAppSettingsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const userRole = (user as { role?: string })?.role;

  // AI settings
  const [aiEnabled, setAiEnabled] = useState(false);
  const [autoSendEnabled, setAutoSendEnabled] = useState(false);
  const [distributionEnabled, setDistributionEnabled] = useState(false);
  const [distributionMode, setDistributionMode] = useState<'round_robin' | 'load_based' | 'hybrid'>('load_based');
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [pageLoading, setPageLoading] = useState(true);
  const [customInstructions, setCustomInstructions] = useState('');
  const [hybridIncludeAi, setHybridIncludeAi] = useState(true);
  const [hybridAiConfidenceThreshold, setHybridAiConfidenceThreshold] = useState(0.5);
  const [autoPolicySendEnabled, setAutoPolicySendEnabled] = useState(true);
  const [aiScheduleEnabled, setAiScheduleEnabled] = useState(false);
  const [aiScheduleStart, setAiScheduleStart] = useState('10:00');
  const [aiScheduleEnd, setAiScheduleEnd] = useState('20:00');
  const [aiScheduleTimezone, setAiScheduleTimezone] = useState('Africa/Cairo');

  // Follow-up settings
  const [followUpEnabled, setFollowUpEnabled] = useState(false);
  const [followUps, setFollowUps] = useState<Array<{ delayHours: number; message: string }>>([
    { delayHours: 72, message: '' },
    { delayHours: 96, message: '' },
  ]);

  // Window reopen settings
  const [windowAutoTemplate, setWindowAutoTemplate] = useState(false);
  const [windowTemplateName, setWindowTemplateName] = useState('hello_world');
  const [windowTemplateLanguage, setWindowTemplateLanguage] = useState('en_US');
  const [windowMaxRetries, setWindowMaxRetries] = useState(1);
  const [windowDelayMinutes, setWindowDelayMinutes] = useState(30);

  // Auth guard
  useEffect(() => {
    if (!userLoading && (!user || userRole !== 'admin')) {
      router.push('/dashboard');
    }
  }, [user, userLoading, userRole, router]);

  // Load settings
  useEffect(() => {
    if (userRole !== 'admin') return;
    apiFetch('/api/whatsapp/settings')
      .then((r) => r.json())
      .then((data) => {
        setAiEnabled(data.aiEnabled ?? false);
        setAutoSendEnabled(data.autoSendEnabled ?? false);
        setDistributionEnabled(data.distributionEnabled ?? false);
        setDistributionMode(data.distributionMode ?? 'load_based');
        setCustomInstructions(data.customInstructions ?? '');
        setHybridIncludeAi(data.hybridIncludeAi ?? true);
        setHybridAiConfidenceThreshold(data.hybridAiConfidenceThreshold ?? 0.5);
        setAutoPolicySendEnabled(data.autoPolicySendEnabled ?? true);
        setAiScheduleEnabled(data.aiScheduleEnabled ?? false);
        setAiScheduleStart(data.aiScheduleStart ?? '10:00');
        setAiScheduleEnd(data.aiScheduleEnd ?? '20:00');
        setAiScheduleTimezone(data.aiScheduleTimezone ?? 'Africa/Cairo');
        if (data.followUp) {
          setFollowUpEnabled(data.followUp.enabled ?? false);
          if (data.followUp.followUps?.length) setFollowUps(data.followUp.followUps);
        }
        if (data.window) {
          setWindowAutoTemplate(data.window.autoTemplateOnWindowClose ?? false);
          setWindowTemplateName(data.window.windowCloseTemplateName ?? 'hello_world');
          setWindowTemplateLanguage(data.window.windowCloseTemplateLanguage ?? 'en_US');
          setWindowMaxRetries(data.window.windowCloseMaxRetries ?? 1);
          setWindowDelayMinutes(data.window.windowCloseDelayMinutes ?? 30);
        }
      })
      .catch(console.error)
      .finally(() => setPageLoading(false));
  }, [userRole]);

  const toggleSetting = async (key: string, value: boolean | string | number) => {
    setSettingsLoading(true);
    const body = { [key]: value };
    try {
      await apiFetch('/api/whatsapp/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (key === 'aiEnabled') setAiEnabled(value as boolean);
      if (key === 'autoSendEnabled') setAutoSendEnabled(value as boolean);
      if (key === 'distributionEnabled') setDistributionEnabled(value as boolean);
      if (key === 'distributionMode') setDistributionMode(value as 'round_robin' | 'load_based' | 'hybrid');
      if (key === 'hybridIncludeAi') setHybridIncludeAi(value as boolean);
      if (key === 'hybridAiConfidenceThreshold') setHybridAiConfidenceThreshold(value as number);
      if (key === 'autoPolicySendEnabled') setAutoPolicySendEnabled(value as boolean);
      if (key === 'aiScheduleEnabled') setAiScheduleEnabled(value as boolean);
    } catch (error) {
      console.error('Settings update error:', error);
    }
    setSettingsLoading(false);
  };

  const saveAiSchedule = async () => {
    setSettingsLoading(true);
    try {
      await apiFetch('/api/whatsapp/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          aiScheduleEnabled,
          aiScheduleStart,
          aiScheduleEnd,
          aiScheduleTimezone,
        }),
      });
    } catch (error) {
      console.error('AI schedule save error:', error);
    }
    setSettingsLoading(false);
  };

  const scheduleActiveNow = isScheduleActiveNow(
    aiScheduleEnabled,
    aiScheduleStart,
    aiScheduleEnd,
    aiScheduleTimezone,
  );

  if (userLoading || pageLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (!user || userRole !== 'admin') {
    return null;
  }

  return (
    <div className="max-w-2xl mx-auto p-4 md:p-6 space-y-6" dir="rtl">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Sparkles className="h-6 w-6 text-purple-500" />
          <h1 className="text-xl font-bold">إعدادات واتساب</h1>
        </div>
        <Link href="/dashboard/whatsapp">
          <Button variant="outline" size="sm" className="gap-2">
            <ArrowRight className="h-4 w-4" />
            العودة للمحادثات
          </Button>
        </Link>
      </div>

      {/* AI Settings Card */}
      <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-5">
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-purple-500" />
          <h2 className="font-semibold text-base">إعدادات الذكاء الاصطناعي</h2>
        </div>

        <div className="flex items-center justify-between py-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium">تفعيل AI</p>
            <p className="text-xs text-muted-foreground">اقتراح ردود ذكية تلقائياً</p>
          </div>
          <Switch
            checked={aiEnabled}
            onCheckedChange={(v) => toggleSetting('aiEnabled', v)}
            disabled={settingsLoading}
          />
        </div>

        <div className="flex items-center justify-between py-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium">إرسال تلقائي</p>
            <p className="text-xs text-muted-foreground">إرسال الردود عالية الثقة تلقائياً</p>
          </div>
          <Switch
            checked={autoSendEnabled}
            onCheckedChange={(v) => toggleSetting('autoSendEnabled', v)}
            disabled={settingsLoading || !aiEnabled}
          />
        </div>

        <div className="space-y-4 pt-1">
          <div className="flex items-center justify-between py-1">
            <div>
              <p className="text-sm font-medium">جدولة تشغيل AI</p>
              <p className="text-xs text-muted-foreground">تشغيل الردود التلقائية فقط داخل فترة زمنية يومية</p>
            </div>
            <Switch
              checked={aiScheduleEnabled}
              onCheckedChange={(v) => toggleSetting('aiScheduleEnabled', v)}
              disabled={settingsLoading || !aiEnabled}
            />
          </div>

          {aiScheduleEnabled && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/60 dark:bg-slate-900/20">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium">من الساعة</label>
                  <Input
                    type="time"
                    value={aiScheduleStart}
                    onChange={(e) => setAiScheduleStart(e.target.value)}
                    className="h-8 text-sm mt-1"
                    dir="ltr"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium">إلى الساعة</label>
                  <Input
                    type="time"
                    value={aiScheduleEnd}
                    onChange={(e) => setAiScheduleEnd(e.target.value)}
                    className="h-8 text-sm mt-1"
                    dir="ltr"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-medium">المنطقة الزمنية (IANA)</label>
                <Input
                  value={aiScheduleTimezone}
                  onChange={(e) => setAiScheduleTimezone(e.target.value)}
                  placeholder="Africa/Cairo"
                  dir="ltr"
                  className="h-8 text-sm mt-1"
                />
              </div>

              <div className="flex items-center justify-between rounded-md border border-dashed px-3 py-2">
                <p className="text-xs text-muted-foreground">
                  الحالة الآن حسب الجدول
                </p>
                <span className={`text-xs font-semibold px-2 py-1 rounded ${scheduleActiveNow ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' : 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300'}`}>
                  {scheduleActiveNow ? 'داخل نافذة التشغيل' : 'خارج نافذة التشغيل'}
                </span>
              </div>

              <p className="text-[11px] text-muted-foreground">
                هذه الجدولة تؤثر على ردود AI التلقائية فقط في واتساب الرئيسي.
              </p>

              <Button
                size="sm"
                className="w-full h-9 text-sm"
                disabled={settingsLoading}
                onClick={saveAiSchedule}
              >
                حفظ جدولة AI
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Distribution Settings Card */}
      <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-5">
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-blue-500" />
          <h2 className="font-semibold text-base">التوزيع الذكي</h2>
        </div>

        <div className="flex items-center justify-between py-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium">تفعيل التوزيع</p>
            <p className="text-xs text-muted-foreground">توزيع المحادثات تلقائياً على المشرفين</p>
          </div>
          <Switch
            checked={distributionEnabled}
            onCheckedChange={(v) => toggleSetting('distributionEnabled', v)}
            disabled={settingsLoading}
          />
        </div>

        {distributionEnabled && (
          <>
            <div className="py-3 border-b border-slate-100 dark:border-slate-800">
              <p className="text-sm font-medium mb-2">طريقة التوزيع</p>
              <Select
                value={distributionMode}
                onValueChange={(v) => toggleSetting('distributionMode', v)}
                disabled={settingsLoading}
              >
                <SelectTrigger className="h-9 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="load_based">حسب الحمل (الأقل شغلاً)</SelectItem>
                  <SelectItem value="round_robin">بالتناوب</SelectItem>
                  <SelectItem value="hybrid">🤖 هجين (AI + مودريتور)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {distributionMode === 'hybrid' && (
              <div className="space-y-4 bg-violet-50 dark:bg-violet-900/10 rounded-lg p-4 border border-violet-200 dark:border-violet-800">
                <p className="text-sm text-violet-700 dark:text-violet-300 font-semibold">⚙️ إعدادات الوضع الهجين</p>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">تضمين AI في الدورة</p>
                    <p className="text-xs text-muted-foreground">AI يرد على رسائل بالتناوب مع المودريتور</p>
                  </div>
                  <Switch
                    checked={hybridIncludeAi}
                    onCheckedChange={(v) => toggleSetting('hybridIncludeAi', v)}
                    disabled={settingsLoading}
                  />
                </div>
                <div>
                  <p className="text-sm font-medium mb-1">حد الثقة الأدنى للرد ({Math.round(hybridAiConfidenceThreshold * 100)}%)</p>
                  <p className="text-xs text-muted-foreground mb-3">AI يرد تلقائي فقط لو الثقة أعلى من الحد</p>
                  <input
                    type="range"
                    min="0.3"
                    max="0.9"
                    step="0.1"
                    value={hybridAiConfidenceThreshold}
                    onChange={(e) => toggleSetting('hybridAiConfidenceThreshold', parseFloat(e.target.value))}
                    disabled={settingsLoading}
                    className="w-full h-2 bg-violet-200 rounded-lg appearance-none cursor-pointer dark:bg-violet-700"
                  />
                  <div className="flex justify-between text-xs text-muted-foreground mt-1">
                    <span>30%</span>
                    <span>60%</span>
                    <span>90%</span>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Follow-Up Settings Card */}
      <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-5">
        <div className="flex items-center gap-2">
          <Clock className="h-5 w-5 text-amber-500" />
          <h2 className="font-semibold text-base">متابعة تلقائية (يفكر)</h2>
        </div>

        <div className="flex items-center justify-between py-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium">تفعيل المتابعة</p>
            <p className="text-xs text-muted-foreground">إرسال رسائل تلقائية للعملاء في مرحلة &quot;يفكر&quot;</p>
          </div>
          <Switch
            checked={followUpEnabled}
            onCheckedChange={async (v) => {
              setFollowUpEnabled(v);
              setSettingsLoading(true);
              try {
                await apiFetch('/api/whatsapp/settings', {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ followUp: { enabled: v } }),
                });
              } catch (e) { console.error(e); }
              setSettingsLoading(false);
            }}
            disabled={settingsLoading}
          />
        </div>

        {followUpEnabled && (
          <div className="space-y-4">
            {followUps.map((fu, idx) => (
              <div key={idx} className="border rounded-lg p-4 space-y-3 bg-muted/30">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">رسالة {idx + 1}</span>
                  {followUps.length > 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-red-500"
                      onClick={() => {
                        const updated = followUps.filter((_, i) => i !== idx);
                        setFollowUps(updated);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground shrink-0">بعد</span>
                  <Input
                    type="number"
                    min={1}
                    className="h-8 text-sm w-20"
                    value={fu.delayHours}
                    onChange={(e) => {
                      const updated = [...followUps];
                      updated[idx] = { ...fu, delayHours: Number(e.target.value) || 1 };
                      setFollowUps(updated);
                    }}
                  />
                  <span className="text-xs text-muted-foreground">ساعة</span>
                </div>
                <Textarea
                  className="text-sm min-h-[80px] resize-none"
                  placeholder="نص الرسالة..."
                  value={fu.message}
                  onChange={(e) => {
                    const updated = [...followUps];
                    updated[idx] = { ...fu, message: e.target.value };
                    setFollowUps(updated);
                  }}
                />
              </div>
            ))}
            {followUps.length < 5 && (
              <Button
                variant="outline"
                size="sm"
                className="w-full h-8 text-sm"
                onClick={() => setFollowUps([...followUps, { delayHours: 120, message: '' }])}
              >
                <Plus className="h-3.5 w-3.5 ml-1" /> إضافة رسالة
              </Button>
            )}
            <Button
              size="sm"
              className="w-full h-9 text-sm"
              disabled={settingsLoading}
              onClick={async () => {
                setSettingsLoading(true);
                try {
                  await apiFetch('/api/whatsapp/settings', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ followUp: { enabled: followUpEnabled, followUps } }),
                  });
                } catch (e) {
                  console.error('Save follow-up settings error:', e);
                }
                setSettingsLoading(false);
              }}
            >
              حفظ إعدادات المتابعة
            </Button>
          </div>
        )}
      </div>

      {/* Window Reopen Settings Card */}
      <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-5">
        <div className="flex items-center gap-2">
          <Timer className="h-5 w-5 text-orange-500" />
          <h2 className="font-semibold text-base">إعادة فتح النافذة (Template تلقائي)</h2>
        </div>

        <div className="flex items-center justify-between py-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium">تفعيل الإرسال التلقائي</p>
            <p className="text-xs text-muted-foreground">إرسال Template عند إغلاق نافذة الـ 24 ساعة</p>
          </div>
          <Switch
            checked={windowAutoTemplate}
            onCheckedChange={(v) => {
              setWindowAutoTemplate(v);
            }}
            disabled={settingsLoading}
          />
        </div>

        {windowAutoTemplate && (
          <div className="space-y-4">
            <div>
              <label className="text-xs font-medium">اسم القالب (Template Name)</label>
              <Input
                value={windowTemplateName}
                onChange={e => setWindowTemplateName(e.target.value)}
                placeholder="hello_world"
                dir="ltr"
                className="h-8 text-sm mt-1"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium">لغة القالب</label>
                <Select value={windowTemplateLanguage} onValueChange={setWindowTemplateLanguage}>
                  <SelectTrigger className="h-8 text-sm mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="en_US">English</SelectItem>
                    <SelectItem value="ar">العربية</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs font-medium">أقصى عدد محاولات</label>
                <Input
                  type="number"
                  min={1}
                  max={3}
                  value={windowMaxRetries}
                  onChange={e => setWindowMaxRetries(Number(e.target.value) || 1)}
                  className="h-8 text-sm mt-1"
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium">تأخير بعد إغلاق النافذة (بالدقائق)</label>
              <Input
                type="number"
                min={5}
                max={120}
                value={windowDelayMinutes}
                onChange={e => setWindowDelayMinutes(Number(e.target.value) || 30)}
                className="h-8 text-sm mt-1"
              />
              <p className="text-[10px] text-muted-foreground mt-1">يُفضل 30 دقيقة لإعطاء فرصة للعميل يرد</p>
            </div>
            <Button
              size="sm"
              className="w-full h-9 text-sm"
              disabled={settingsLoading}
              onClick={async () => {
                setSettingsLoading(true);
                try {
                  await apiFetch('/api/whatsapp/settings', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      window: {
                        autoTemplateOnWindowClose: windowAutoTemplate,
                        windowCloseTemplateName: windowTemplateName,
                        windowCloseTemplateLanguage: windowTemplateLanguage,
                        windowCloseMaxRetries: windowMaxRetries,
                        windowCloseDelayMinutes: windowDelayMinutes,
                      },
                    }),
                  });
                } catch (e) { console.error(e); }
                setSettingsLoading(false);
              }}
            >
              حفظ إعدادات إعادة فتح النافذة
            </Button>
          </div>
        )}
      </div>

      {/* AI Memory / Custom Instructions Card */}
      <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-purple-500" />
          <h2 className="font-semibold text-base">ذاكرة الـ AI</h2>
        </div>
        <p className="text-xs text-muted-foreground">
          أضف معلومات وتعليمات إضافية للذكاء الاصطناعي (عروض، تفاصيل خدمات، سياسات...)
        </p>
        <Textarea
          className="text-sm min-h-[140px] resize-none"
          placeholder="مثال: حالياً بنقدم رصيد مجاني 100 جنيه لكل عميل جديد يسجل على الموقع..."
          value={customInstructions}
          onChange={(e) => setCustomInstructions(e.target.value)}
        />
        <Button
          size="sm"
          className="w-full h-9 text-sm"
          disabled={settingsLoading}
          onClick={async () => {
            setSettingsLoading(true);
            try {
              await apiFetch('/api/whatsapp/settings', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ customInstructions }),
              });
            } catch (e) { console.error(e); }
            setSettingsLoading(false);
          }}
        >
          حفظ ذاكرة الـ AI
        </Button>
      </div>

      {/* Delivery Policy Card */}
      <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex items-center gap-2">
          <span className="text-lg">📋</span>
          <h2 className="font-semibold text-base">سياسة التسليم التلقائية</h2>
        </div>
        <div className="flex items-center justify-between py-3">
          <div>
            <p className="text-sm font-medium">إرسال سياسة التسليم بعد البيع</p>
            <p className="text-xs text-muted-foreground">إرسال تلقائي للعميل بعد تسجيل البيع</p>
          </div>
          <Switch
            checked={autoPolicySendEnabled}
            onCheckedChange={(v) => toggleSetting('autoPolicySendEnabled', v)}
            disabled={settingsLoading}
          />
        </div>
      </div>
    </div>
  );
}
