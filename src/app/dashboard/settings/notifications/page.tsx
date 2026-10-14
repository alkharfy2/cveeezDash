'use client';

import { apiFetch } from '@/lib/api-client';
import { useState, useEffect, useCallback } from 'react';
import { useUser, useFirestore } from '@/firebase';
import { doc, getDoc, setDoc, serverTimestamp, collection, getDocs } from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import { Loader2, Bell, BellOff, Save, Smartphone, CheckCircle2, AlertCircle, RefreshCw, Volume2 } from 'lucide-react';
import { isAlertSoundEnabled, playAlertSound, setAlertSoundEnabled } from '@/lib/alert-sound';
import { PageHeader, Section, StatusBadge, fmtNumber } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { useRouter } from 'next/navigation';
import { EVENT_LABELS, defaultPrefs, type NotificationEvent, type NotificationPrefs } from '@/lib/notification-prefs';

const SECTIONS: { title: string; events: NotificationEvent[] }[] = [
  {
    title: 'واتساب',
    events: ['whatsapp_message', 'whatsapp_assignment', 'whatsapp_escalation', 'whatsapp_low_confidence', 'whatsapp_classification'],
  },
  {
    title: 'المهام',
    events: ['task_created', 'task_assigned', 'task_status_changed', 'task_completed', 'task_overdue', 'task_transferred', 'delivery_uploaded'],
  },
  {
    title: 'المالية',
    events: ['payment_updated', 'sale_registered'],
  },
];

export default function NotificationsSettingsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const firestore = useFirestore();
  const { toast } = useToast();

  const userId = (user as { uid?: string })?.uid || '';
  const userRole = (user as { role?: string })?.role;

  const [prefs, setPrefs] = useState<NotificationPrefs>(() => defaultPrefs(userRole));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activating, setActivating] = useState(false);
  const [deviceCount, setDeviceCount] = useState<number | null>(null);
  const [staffLine, setStaffLine] = useState('');
  const [savedStaffLine, setSavedStaffLine] = useState('');
  const [sessions, setSessions] = useState<{ name: string; label: string | null; me: string | null; status: string }[]>([]);
  const [staffError, setStaffError] = useState('');
  const [staffReady, setStaffReady] = useState(false);
  const [staffBusy, setStaffBusy] = useState(false);
  useEffect(() => {
    if (userRole !== 'admin') return;
    Promise.all([apiFetch('/api/notifications/staff-line'), apiFetch('/api/waha/sessions')]).then(async ([settingsRes, sessionsRes]) => {
      if (!settingsRes.ok || !sessionsRes.ok) throw new Error('تعذّر تحميل خط الموظفين');
      const [settings, list] = await Promise.all([settingsRes.json(), sessionsRes.json()]);
      setStaffLine(settings.staffLineSession || ''); setSavedStaffLine(settings.staffLineSession || ''); setSessions(list.sessions); setStaffReady(true);
    }).catch(e => setStaffError(e.message));
  }, [userRole]);
  const staffAction = async (test: boolean) => {
    setStaffBusy(true); setStaffError('');
    try {
      const res = await apiFetch(test ? '/api/notifications/staff-line/test' : '/api/notifications/staff-line', { method: test ? 'POST' : 'PUT', ...(!test ? { body: JSON.stringify({ staffLineSession: staffLine || null }) } : {}) });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || data.reason || 'فشل العملية');
      if (!test) setSavedStaffLine(staffLine);
      toast({ title: test ? 'تم إرسال رسالة التجربة' : 'تم حفظ خط الموظفين' });
    } catch (e) { setStaffError(e instanceof Error ? e.message : 'فشل العملية'); }
    finally { setStaffBusy(false); }
  };
  const isNative = Capacitor.isNativePlatform();

  const checkDevices = useCallback(async () => {
    if (!userId || !firestore) return;
    try {
      const snap = await getDocs(collection(firestore, 'users', userId, 'devices'));
      setDeviceCount(snap.size);
    } catch {
      setDeviceCount(0);
    }
  }, [userId, firestore]);

  useEffect(() => {
    if (userLoading) return;
    if (!user) {
      router.push('/login');
    }
  }, [user, userLoading, router]);

  useEffect(() => {
    if (!userId || !firestore) return;
    setLoading(true);
    getDoc(doc(firestore, 'users', userId, 'prefs', 'notifications'))
      .then((snap) => {
        if (snap.exists()) {
          const data = snap.data() as NotificationPrefs;
          setPrefs({
            pushEnabled: data.pushEnabled ?? true,
            events: { ...defaultPrefs(userRole).events, ...data.events },
          });
        } else {
          setPrefs(defaultPrefs(userRole));
        }
      })
      .catch(() => setPrefs(defaultPrefs(userRole)))
      .finally(() => setLoading(false));
    checkDevices();
  }, [userId, firestore, userRole, checkDevices]);

  const handleActivate = async () => {
    if (!userId) return;
    setActivating(true);
    try {
      const { initPushNotifications, resetPushInit } = await import('@/lib/native/push');
      resetPushInit();
      const result = await initPushNotifications(userId);
      if (result.success) {
        toast({ title: 'تم تفعيل الإشعارات ✅', description: 'الجهاز مسجّل وجاهز يستقبل الإشعارات' });
        await checkDevices();
      } else {
        const reasonMap: Record<string, string> = {
          not_native: 'الإشعارات تشتغل بس من تطبيق الأندرويد، مش من المتصفح',
          no_user_id: 'لازم تسجّل دخول الأول',
          firebase_not_initialized: 'Firebase لسه ما اتحمّلش — جرّب تعيد تحميل الصفحة',
          permission_denied: 'إذن الإشعارات مرفوض. روح Settings → Apps → cveeez → Notifications وفعّلها',
          registration_timeout_30s: 'انتهت المهلة — تأكد من اتصال الإنترنت وحاول تاني',
        };
        const friendly = reasonMap[result.reason || ''] || `سبب الفشل: ${result.reason || 'غير معروف'}`;
        toast({
          variant: 'destructive',
          title: 'فشل التفعيل',
          description: friendly,
        });
        console.error('[push activation failed]', result);
      }
    } catch (err) {
      toast({ variant: 'destructive', title: 'خطأ', description: `${err}` });
    } finally {
      setActivating(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await setDoc(
        doc(firestore, 'users', userId, 'prefs', 'notifications'),
        { ...prefs, updatedAt: serverTimestamp() },
        { merge: true }
      );
      toast({ title: 'تم الحفظ ✅', description: 'إعدادات الإشعارات اتحدّثت' });
    } catch (err) {
      toast({ variant: 'destructive', title: 'خطأ في الحفظ', description: `${err}` });
    } finally {
      setSaving(false);
    }
  };

  const handleTestPush = async () => {
    try {
      const { getAuth } = await import('firebase/auth');
      const auth = getAuth();
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        toast({ variant: 'destructive', title: 'غير مسجّل دخول' });
        return;
      }
      const res = await fetch('/api/notifications/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json();
      if (res.ok) {
        toast({
          title: data.successCount > 0 ? '✅ تم إرسال إشعار اختباري' : '⚠️ الإرسال فشل',
          description: `tokens: ${data.tokenCount}, نجح: ${data.successCount}, فشل: ${data.failureCount}` +
            (typeof data.loudDevices === 'number'
              ? data.loudDevices > 0 ? ` · الصوت العالي: ${data.loudDevices}` : ' · الصوت العالي: لسه (محتاج تحديث التطبيق)'
              : ''),
        });
      } else {
        toast({ variant: 'destructive', title: 'فشل', description: data.message || data.error || 'unknown' });
      }
    } catch (err) {
      toast({ variant: 'destructive', title: 'خطأ', description: `${err}` });
    }
  };

  const [soundOn, setSoundOn] = useState(true);
  useEffect(() => { setSoundOn(isAlertSoundEnabled()); }, []);

  const handleTestSound = async () => {
    const started = await playAlertSound({ force: true });
    if (!started) {
      toast({
        variant: 'destructive',
        title: 'المتصفح منع الصوت',
        description: 'اضغط في أي مكان في الصفحة وجرّب تاني. ولو لسه: تأكد إن الموقع مش متكتّم (أيقونة القفل ← الصوت) وإن صوت الجهاز مرفوع.',
      });
    }
  };

  const toggleEvent = (event: NotificationEvent) => {
    setPrefs((p) => ({
      ...p,
      events: { ...p.events, [event]: !(p.events[event] ?? true) },
    }));
  };

  if (userLoading || loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (!user) return null;

  return (
    <div className="max-w-3xl mx-auto space-y-5 p-4 sm:p-6 text-text">
      <PageHeader title="إعدادات الإشعارات" description="تحكّم في الإشعارات اللي بتوصلك" actions={
        <Button className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={handleSave} disabled={saving} size="sm">
          {saving ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}
          حفظ
        </Button>
      } />

      {userRole === 'admin' && <Section title="خط إشعارات الموظفين" className="rounded-2xl p-5"><div className="space-y-3">
        <select aria-label="خط إشعارات الموظفين" value={staffLine} onChange={e => setStaffLine(e.target.value)} disabled={!staffReady || staffBusy} className="w-full border border-border rounded p-2 bg-surface">
          <option value="">الإعداد الحالي من متغيرات البيئة</option>
          {staffLine && !sessions.some(session => session.name === staffLine) && <option value={staffLine}>{staffLine} — غير موجود</option>}
          {sessions.map(session => <option key={session.name} value={session.name}>{session.label || session.name} — {session.me?.split('@')[0] || 'بدون رقم'} — {session.status}</option>)}
        </select>
        <div className="flex flex-wrap gap-2"><Button className="bg-primary text-primary-foreground hover:bg-primary/90" disabled={!staffReady || staffBusy} onClick={() => staffAction(false)}>حفظ</Button><Button className="border-border bg-surface text-text" variant="outline" disabled={!staffReady || staffBusy || staffLine !== savedStaffLine} onClick={() => staffAction(true)}>إرسال رسالة تجربة</Button></div>
        {staffError && <p role="alert" className="text-danger">{staffError}</p>}
                                 </div></Section>}
      {/* Device FCM status card */}
      <Card className={deviceCount === 0 ? 'rounded-2xl border border-danger/30 bg-danger/10 p-5' : 'rounded-2xl border border-success/30 bg-success/10 p-5'}>
        <CardContent className="p-0">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Smartphone className={`h-5 w-5 ${deviceCount === 0 ? 'text-danger' : 'text-success'}`} />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium text-sm">حالة هذا الجهاز</p>
                  {deviceCount === null ? (
                    <StatusBadge label="جارٍ التحقق…" variant="default" />
                  ) : deviceCount > 0 ? (
                    <span className="inline-flex items-center gap-1 text-success"><CheckCircle2 className="h-3 w-3 me-1" /> <StatusBadge label={`مسجّل (${fmtNumber(deviceCount)})`} variant="success" /></span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-danger"><AlertCircle className="h-3 w-3 me-1" /> <StatusBadge label="غير مسجّل" variant="danger" /></span>
                  )}
                </div>
                <p className="text-xs text-text-muted mt-0.5">
                  {!isNative
                    ? 'الإشعارات تعمل فقط من التطبيق الأندرويد، مش المتصفح'
                    : deviceCount === 0
                    ? 'الجهاز مش مسجّل بعد — اضغط تفعيل علشان تستقبل الإشعارات'
                    : 'الجهاز مسجّل وجاهز يستقبل الإشعارات'}
                </p>
              </div>
            </div>
            {isNative && (
              <Button
                size="sm"
                variant={deviceCount === 0 ? 'default' : 'outline'}
                onClick={handleActivate}
                disabled={activating}
                className="shrink-0"
              >
                {activating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4 me-1" />
                )}
                {deviceCount === 0 ? 'تفعيل' : 'تجديد'}
              </Button>
            )}
          </div>
          {/* Debug info + test button */}
          {deviceCount && deviceCount > 0 ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-text-muted">UID: {userId.slice(0, 12)}… · الدور: {userRole || '?'}</span>
              <Button size="sm" variant="ghost" onClick={handleTestPush} className="h-7 text-xs">
                🔔 اختبر push
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Loud customer-message alert (browser tab / app while open) */}
      <Card className="rounded-2xl border-border bg-surface text-text">
        <CardContent className="pt-6 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Volume2 className={`h-5 w-5 ${soundOn ? 'text-success' : 'text-text-muted'}`} />
              <div>
                <p className="font-medium">صوت تنبيه رسائل العملاء</p>
                <p className="text-xs text-text-muted">صوت عالي حوالي ثانيتين لما عميل يبعت رسالة على محادثة بتاعتك، أو محادثة لسه محدش استلمها</p>
              </div>
            </div>
            <Switch className="shrink-0 data-[state=unchecked]:bg-border"
              checked={soundOn}
              onCheckedChange={(v) => { setSoundOn(v); setAlertSoundEnabled(v); }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={handleTestSound}>
              <Volume2 className="h-4 w-4 me-1" />
              جرّب الصوت
            </Button>
            <span className="text-xs text-text-muted">الاختيار ده على الجهاز/المتصفح ده بس</span>
          </div>
          {isNative && (
            <p className="text-xs text-text-muted">
              لما التطبيق يكون مقفول، أندرويد هو اللي بيشغّل الصوت: Settings ← Apps ← cveeez ← Notifications ← «تنبيه واتساب (صوت عالي)» — ولازم صوت الرنين على الموبايل مش صامت.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Master toggle */}
      <Card className="rounded-2xl border-border bg-surface text-text">
        <CardContent className="pt-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              {prefs.pushEnabled ? <Bell className="h-5 w-5 text-success" /> : <BellOff className="h-5 w-5 text-text-muted" />}
              <div>
                <p className="font-medium">الإشعارات المنبثقة (Push)</p>
                <p className="text-xs text-text-muted">تفعيل/إيقاف كل الإشعارات على الموبايل</p>
              </div>
            </div>
            <Switch className="shrink-0 data-[state=unchecked]:bg-border"
              checked={prefs.pushEnabled}
              onCheckedChange={(v) => setPrefs((p) => ({ ...p, pushEnabled: v }))}
            />
          </div>
        </CardContent>
      </Card>

      {/* Admin super-toggle */}
      {userRole === 'admin' && (
        <Card className="rounded-2xl border border-warning/30 bg-warning/10 p-5 text-text">
          <CardContent className="p-0">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="text-2xl">👑</span>
                <div>
                  <p className="font-medium">استقبال كل الأحداث (للأدمن)</p>
                  <p className="text-xs text-text-muted">يوصلك push عن كل حركة في الموقع</p>
                </div>
              </div>
              <Switch className="shrink-0 data-[state=unchecked]:bg-border"
                checked={prefs.events.admin_all ?? false}
                onCheckedChange={() => toggleEvent('admin_all')}
                disabled={!prefs.pushEnabled}
              />
            </div>
          </CardContent>
        </Card>
      )}

      {/* Per-event sections */}
      {SECTIONS.map((section) => (
        <Section key={section.title} title={section.title} className="rounded-2xl p-5">
          <div>
            {section.events.map((event) => (
              <div key={event} className="flex items-center justify-between gap-3 py-2.5 border-b border-border/50 last:border-b-0 text-sm text-text">
                <span className="text-sm">{EVENT_LABELS[event]}</span>
                <Switch className="shrink-0 data-[state=unchecked]:bg-border"
                  checked={prefs.events[event] ?? true}
                  onCheckedChange={() => toggleEvent(event)}
                  disabled={!prefs.pushEnabled}
                />
              </div>
            ))}
          </div>
        </Section>
      ))}

      <Button onClick={handleSave} disabled={saving} className="bg-primary text-primary-foreground hover:bg-primary/90 w-full">
        {saving ? <Loader2 className="h-4 w-4 animate-spin me-2" /> : <Save className="h-4 w-4 me-2" />}
        حفظ الإعدادات
      </Button>
    </div>
  );
}
