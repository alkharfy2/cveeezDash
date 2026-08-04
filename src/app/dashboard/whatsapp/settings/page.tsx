'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { Loader2, Sparkles, Users, Clock, Plus, Trash2, ArrowRight } from 'lucide-react';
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

  // Night-shift command center (owner's quick controls)
  const [eveningAiEnabled, setEveningAiEnabled] = useState(true);
  const [nightSaleEnabled, setNightSaleEnabled] = useState(true);
  const [gatewayBrands, setGatewayBrands] = useState<Array<{ id: string; label: string; aiEnabled: boolean; autoSendEnabled: boolean }>>([]);
  const [liveStatus, setLiveStatus] = useState<{ shift?: string | null; cairoHour?: number | null; aiCoversNow?: boolean }>({});

  // Follow-up settings
  const [followUpEnabled, setFollowUpEnabled] = useState(false);
  const [followUps, setFollowUps] = useState<Array<{ delayHours: number; message: string }>>([
    { delayHours: 72, message: '' },
    { delayHours: 96, message: '' },
  ]);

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
        setEveningAiEnabled(data.eveningAiEnabled ?? true);
        setNightSaleEnabled(data.nightSaleEnabled ?? true);
        if (Array.isArray(data.gatewayBrands)) setGatewayBrands(data.gatewayBrands);
        if (data.liveStatus) setLiveStatus(data.liveStatus);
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
      if (key === 'eveningAiEnabled') setEveningAiEnabled(value as boolean);
      if (key === 'nightSaleEnabled') setNightSaleEnabled(value as boolean);
    } catch (error) {
      console.error('Settings update error:', error);
    }
    setSettingsLoading(false);
  };

  // Gateway brand toggle — nested PATCH body; the server mirrors the seed on first write.
  const toggleGatewayBrand = async (id: string, flag: 'aiEnabled' | 'autoSendEnabled', value: boolean) => {
    setSettingsLoading(true);
    try {
      await apiFetch('/api/whatsapp/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gatewayBrands: { [id]: { [flag]: value } } }),
      });
      setGatewayBrands((prev) => prev.map((b) => (b.id === id ? { ...b, [flag]: value } : b)));
    } catch (error) {
      console.error('Gateway brand toggle error:', error);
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
        <div className="flex items-center gap-2">
          <Link href="/dashboard/whatsapp/experiment">
            <Button variant="outline" size="sm" className="gap-2">
              🧪 تجربة الـAI
            </Button>
          </Link>
          <Link href="/dashboard/whatsapp">
            <Button variant="outline" size="sm" className="gap-2">
              <ArrowRight className="h-4 w-4" />
              العودة للمحادثات
            </Button>
          </Link>
        </div>
      </div>

      {/* 🌙 Night-shift command center — the owner's one-glance control over AI autonomy.
          Everything here already existed as scattered Firestore fields; this card is the
          single place to see WHO answers right now and flip each capability instantly. */}
      <div className="bg-white dark:bg-slate-950 rounded-xl border-2 border-indigo-200 dark:border-indigo-900 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-base">🌙 قيادة الشيفت المسائي</h2>
          <span
            className={`text-xs px-2.5 py-1 rounded-full font-medium ${
              liveStatus.aiCoversNow
                ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300'
                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
            }`}
          >
            {liveStatus.aiCoversNow ? '🤖 الـ AI مستلم دلوقتي' : '👥 الفريق مستلم دلوقتي'}
            {typeof liveStatus.cairoHour === 'number' ? ` · ${liveStatus.cairoHour}:00 القاهرة` : ''}
          </span>
        </div>

        <div className="flex items-center justify-between py-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium">استلام الشيفت المسائي (4م → 12م)</p>
            <p className="text-xs text-muted-foreground">لما مفيش مودريتور مسائي، المحادثات الجديدة تروح للـ AI بدل ما تتساب من غير رد</p>
          </div>
          <Switch
            checked={eveningAiEnabled}
            onCheckedChange={(v) => toggleSetting('eveningAiEnabled', v)}
            disabled={settingsLoading || !aiEnabled}
          />
        </div>

        <div className="flex items-center justify-between py-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium">البيع الليلي الأوتوماتيكي 💰</p>
            <p className="text-xs text-muted-foreground">إيصال موثوق من عميل جديد يفتح التاسك والبيع تلقائيًا — إيقافه يرجّع كل الإيصالات لمراجعة الصبح</p>
          </div>
          <Switch
            checked={nightSaleEnabled}
            onCheckedChange={(v) => toggleSetting('nightSaleEnabled', v)}
            disabled={settingsLoading || !aiEnabled}
          />
        </div>

        {gatewayBrands.length > 0 && (
          <div className="space-y-1 pt-1">
            <p className="text-sm font-medium">أرقام البوابة (WAHA)</p>
            <p className="text-xs text-muted-foreground pb-2">الإرسال التلقائي شغال جوّا نافذة الشيفت بس (4م→8ص) وبحد 80 رسالة/رقم/يوم</p>
            {gatewayBrands.map((b) => (
              <div key={b.id} className="flex items-center justify-between py-2 border-t border-slate-100 dark:border-slate-800">
                <p className="text-sm">{b.label}</p>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    اقتراحات
                    <Switch
                      checked={b.aiEnabled}
                      onCheckedChange={(v) => toggleGatewayBrand(b.id, 'aiEnabled', v)}
                      disabled={settingsLoading}
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    إرسال تلقائي
                    <Switch
                      checked={b.autoSendEnabled}
                      onCheckedChange={(v) => toggleGatewayBrand(b.id, 'autoSendEnabled', v)}
                      disabled={settingsLoading || !b.aiEnabled}
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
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
