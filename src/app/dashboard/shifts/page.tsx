'use client';

import { AttendanceNav } from '@/components/attendance/attendance-nav';

import { useState, useEffect, useCallback } from 'react';
import { useUser, useFirestore } from '@/firebase';
import { collection, doc, getDocs, updateDoc, query, where, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { useRouter } from 'next/navigation';
import { Loader2, Save, Calendar } from 'lucide-react';
import { PageHeader, Section } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import {
  DAYS_ORDERED, DAY_LABELS_AR, SHIFT_LABELS_AR,
  DEFAULT_SHIFT_CONFIG, type DayOfWeek, type ShiftName, type ShiftConfig, type WeekSchedule,
} from '@/lib/shift-types';

interface ModeratorRow {
  uid: string;
  docId: string;
  name: string;
  schedule: WeekSchedule;
}

const SHIFTS: ShiftName[] = ['morning', 'evening', 'night'];

/** رسالة بالعربي لو المواعيد مش منطقية، وإلا null. */
function shiftConfigProblem(c: ShiftConfig): string | null {
  const whole = (v: unknown) => Number.isInteger(v);
  for (const name of ['morning', 'evening'] as const) {
    const s = c[name];
    const label = SHIFT_LABELS_AR[name];
    if (!whole(s.startHour) || !whole(s.endHour) || s.startHour < 0 || s.endHour > 24 || s.startHour >= s.endHour) {
      return `${label}: ساعة البداية لازم تكون قبل ساعة النهاية (من 0 لـ24).`;
    }
    if (s.checkoutUntilHour != null && (!whole(s.checkoutUntilHour) || s.checkoutUntilHour < s.endHour || s.checkoutUntilHour > 24)) {
      return `${label}: «الانصراف متاح لحد» لازم يكون من نهاية الشيفت (${s.endHour}) لحد 24.`;
    }
  }
  const n = c.night;
  if (n && (!whole(n.startHour) || !whole(n.endHour) || n.startHour < 0 || n.startHour > 23 || n.endHour < 1 || n.endHour > 24 || n.startHour === n.endHour)) {
    return `${SHIFT_LABELS_AR.night}: المواعيد مش مظبوطة.`;
  }
  return null;
}

export default function ShiftsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const firestore = useFirestore();
  const { toast } = useToast();
  const userRole = (user as { role?: string })?.role;

  const [moderators, setModerators] = useState<ModeratorRow[]>([]);
  const [config, setConfig] = useState<ShiftConfig>(DEFAULT_SHIFT_CONFIG);
  // آخر نسخة محفوظة — عشان نعرف إن فيه تعديل في المواعيد لسه ما اتحفظش. الصفحة فيها
  // زرارين حفظ، وتعديل المواعيد ثم «حفظ الجدول» كان بيضيّع المواعيد في صمت.
  const [savedConfig, setSavedConfig] = useState('');
  const configDirty = savedConfig !== '' && JSON.stringify(config) !== savedConfig;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  // Auth guard — admin only
  useEffect(() => {
    if (userLoading) return;
    if (!user) router.push('/login');
    else if (userRole !== 'admin') router.push('/dashboard');
  }, [user, userLoading, userRole, router]);

  const load = useCallback(async () => {
    if (!firestore) return;
    setLoading(true);
    try {
      // Load config
      const cfgSnap = await getDoc(doc(firestore, 'shift_settings', 'config'));
      const { updatedAt: _ignored, ...stored } = (cfgSnap.exists() ? cfgSnap.data() : {}) as Partial<ShiftConfig> & { updatedAt?: unknown };
      const loaded = { ...DEFAULT_SHIFT_CONFIG, ...stored };
      setConfig(loaded);
      setSavedConfig(JSON.stringify(loaded));

      // Load moderators — فلترة النشاط client-side: where('isActive','==',true) بتخفي
      // مودريتور مستنده ناقص الحقل (فخ Firestore الموثّق في src/lib/users.ts)، فما
      // يظهرش في جدول الشيفتات خالص، وجدوله ما يتسجّلش أبداً — والتصعيد المبني على
      // الشيفت يتخطاه في صمت.
      const q = query(
        collection(firestore, 'users'),
        where('role', '==', 'moderator')
      );
      const snap = await getDocs(q);
      const mods: ModeratorRow[] = [];
      snap.forEach((d) => {
        const data = d.data() as Record<string, unknown>;
        if (data.isActive === false) return;
        if (data.isTrainee) return;
        mods.push({
          uid: (data.uid as string) || d.id,
          docId: d.id,
          name: (data.name as string) || (data.email as string) || d.id,
          schedule: (data.shiftSchedule as WeekSchedule) || {},
        });
      });
      mods.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      setModerators(mods);
    } catch (err) {
      toast({ variant: 'destructive', title: 'خطأ في التحميل', description: `${err}` });
    } finally {
      setLoading(false);
    }
  }, [firestore, toast]);

  useEffect(() => {
    if (userRole === 'admin') load();
  }, [userRole, load]);

  const toggleCell = (modIdx: number, day: DayOfWeek, shift: ShiftName) => {
    setModerators((prev) => {
      const next = [...prev];
      const current = next[modIdx];
      const daySched = current.schedule[day] || {};
      next[modIdx] = {
        ...current,
        schedule: {
          ...current.schedule,
          [day]: { ...daySched, [shift]: !daySched[shift] },
        },
      };
      return next;
    });
  };

  const handleSave = async () => {
    if (!firestore) return;
    if (configDirty && !(await handleSaveConfig())) return;
    setSaving(true);
    try {
      await Promise.all(
        moderators.map((m) =>
          updateDoc(doc(firestore, 'users', m.docId), {
            shiftSchedule: m.schedule,
          })
        )
      );
      toast({ title: 'تم الحفظ ✅', description: 'جدول الشيفتات اتحدّث' });
    } catch (err) {
      toast({ variant: 'destructive', title: 'خطأ', description: `${err}` });
    } finally {
      setSaving(false);
    }
  };

  /** بيرجّع true لو اتحفظ. المواعيد دي هي اللي الحضور والتأخير والانصراف بيتحسبوا عليها. */
  const handleSaveConfig = async (): Promise<boolean> => {
    if (!firestore) return false;
    const problem = shiftConfigProblem(config);
    if (problem) {
      toast({ variant: 'destructive', title: 'المواعيد مش مظبوطة', description: problem });
      return false;
    }
    setSavingConfig(true);
    try {
      await setDoc(
        doc(firestore, 'shift_settings', 'config'),
        { ...config, updatedAt: serverTimestamp() },
        { merge: true }
      );
      setSavedConfig(JSON.stringify(config));
      toast({ title: 'تم الحفظ ✅', description: 'مواعيد الشيفتات اتحدّثت — الحضور هيتحسب عليها خلال 5 دقايق.' });
      return true;
    } catch (err) {
      toast({ variant: 'destructive', title: 'خطأ', description: `${err}` });
      return false;
    } finally {
      setSavingConfig(false);
    }
  };

  if (userLoading || loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (!user || userRole !== 'admin') return null;

  return (
    <div className="min-w-0 w-full max-w-6xl mx-auto space-y-4 text-text">
      <AttendanceNav />
      <PageHeader title={<>
            <Calendar className="inline-block h-6 w-6 me-2" />
            إدارة شيفتات المودريتور
          </>} description="حدّد مين شغّال صباحي ومين مسائي في كل يوم" />

      {/* Shift hours config */}
      <Section title={<>⏰ مواعيد الشيفتات</>} className="min-w-0 rounded-2xl">
        <div className="space-y-3">
          <p className="text-xs text-text-muted">
            المواعيد دي هي اللي ميعاد الحضور والتأخير والانصراف وتوزيع المحادثات بيتحسبوا عليها. الساعات بنظام 24 (5 العصر = 17، 12 بالليل = 24).
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <Label className="text-xs">🌅 الصباحي — من</Label>
              <Input
                type="number"
                min={0} max={23}
                value={config.morning.startHour}
                onChange={(e) => setConfig((c) => ({ ...c, morning: { ...c.morning, startHour: Number(e.target.value) } }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
            <div>
              <Label className="text-xs">🌅 الصباحي — إلى</Label>
              <Input
                type="number"
                min={0} max={24}
                value={config.morning.endHour}
                onChange={(e) => setConfig((c) => ({ ...c, morning: { ...c.morning, endHour: Number(e.target.value) } }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
            <div>
              <Label className="text-xs">🌅 زرار الانصراف متاح لحد</Label>
              <Input
                type="number"
                min={config.morning.endHour} max={24}
                value={config.morning.checkoutUntilHour ?? config.morning.endHour}
                onChange={(e) => setConfig((c) => ({ ...c, morning: { ...c.morning, checkoutUntilHour: Number(e.target.value) } }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
            <div>
              <Label className="text-xs">🌆 المسائي — من</Label>
              <Input
                type="number"
                min={0} max={23}
                value={config.evening.startHour}
                onChange={(e) => setConfig((c) => ({ ...c, evening: { ...c.evening, startHour: Number(e.target.value) } }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
            <div>
              <Label className="text-xs">🌆 المسائي — إلى</Label>
              <Input
                type="number"
                min={0} max={24}
                value={config.evening.endHour}
                onChange={(e) => setConfig((c) => ({ ...c, evening: { ...c.evening, endHour: Number(e.target.value) } }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
            <div>
              <Label className="text-xs">🌆 زرار الانصراف متاح لحد</Label>
              <Input
                type="number"
                min={config.evening.endHour} max={24}
                value={config.evening.checkoutUntilHour ?? config.evening.endHour}
                onChange={(e) => setConfig((c) => ({ ...c, evening: { ...c.evening, checkoutUntilHour: Number(e.target.value) } }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
            <div>
              <Label className="text-xs">🌙 الليلي — من</Label>
              <Input
                type="number"
                min={0} max={23}
                value={config.night?.startHour ?? 0}
                onChange={(e) => setConfig((c) => ({ ...c, night: { ...(c.night ?? { startHour: 0, endHour: 8 }), startHour: Number(e.target.value) } }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
            <div>
              <Label className="text-xs">🌙 الليلي — إلى</Label>
              <Input
                type="number"
                min={0} max={24}
                value={config.night?.endHour ?? 8}
                onChange={(e) => setConfig((c) => ({ ...c, night: { ...(c.night ?? { startHour: 0, endHour: 8 }), endHour: Number(e.target.value) } }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <Label className="text-xs">⏱️ مهلة التصعيد (دقايق)</Label>
              <Input
                type="number"
                min={1} max={60}
                value={config.escalationMinutes}
                onChange={(e) => setConfig((c) => ({ ...c, escalationMinutes: Number(e.target.value) }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
            <div>
              <Label className="text-xs">🚨 تنبيه الأدمن بعد (ردود AI متتالية)</Label>
              <Input
                type="number"
                min={1} max={20}
                value={config.adminAlertThreshold}
                onChange={(e) => setConfig((c) => ({ ...c, adminAlertThreshold: Number(e.target.value) }))}
                className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => void handleSaveConfig()} disabled={savingConfig} size="sm">
              {savingConfig ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}
              حفظ المواعيد
            </Button>
            {configDirty && <span className="text-xs text-warning">⚠️ فيه تعديل في المواعيد لسه ما اتحفظش</span>}
          </div>
        </div>
      </Section>

      {/* Schedule grid */}
      <Section title={<>📅 جدول المودريتور الأسبوعي</>} className="min-w-0 rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2">

          <Button onClick={handleSave} disabled={saving} size="sm">
            {saving ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}
            حفظ الجدول
          </Button>
        </div>
        <div className="min-w-0 max-w-full overflow-x-auto rounded-xl border border-border bg-surface">
          {moderators.length === 0 ? (
            <p className="text-center text-sm text-text-muted py-8">مفيش مودريتور نشطين</p>
          ) : (
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-border hover:bg-surface/60 transition-colors text-text">
                  <th className="sticky right-0 z-10 bg-surface border-s border-border px-3 py-2 font-medium text-text text-start">المودريتور</th>
                  {DAYS_ORDERED.map((day) => (
                    <th key={day} className="bg-surface/80 border-b border-border text-center py-2 px-1 text-xs font-semibold text-text-muted min-w-[110px]">
                      {DAY_LABELS_AR[day]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {moderators.map((mod, idx) => (
                  <tr key={mod.uid} className="border-b border-border hover:bg-surface/60 transition-colors text-text">
                    <td className="sticky right-0 z-10 bg-surface border-s border-border px-3 py-2 font-medium text-text whitespace-nowrap">
                      {mod.name}
                    </td>
                    {DAYS_ORDERED.map((day) => (
                      <td key={day} className="py-1 px-1 text-center">
                        <div className="flex flex-col gap-1 items-center">
                          {SHIFTS.map((shift) => (
                            <label key={shift} className="flex items-center gap-1 cursor-pointer text-[11px] text-text hover:text-primary transition-colors">
                              <Switch
                                checked={!!mod.schedule[day]?.[shift]}
                                onCheckedChange={() => toggleCell(idx, day, shift)}
                              />
                              <span>{SHIFT_LABELS_AR[shift]}</span>
                            </label>
                          ))}
                        </div>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Section>
    </div>
  );
}
