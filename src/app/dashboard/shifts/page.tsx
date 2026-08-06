'use client';

import { useState, useEffect, useCallback } from 'react';
import { useUser, useFirestore } from '@/firebase';
import { collection, doc, getDocs, updateDoc, query, where, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { useRouter } from 'next/navigation';
import { Loader2, Save, Calendar } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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

export default function ShiftsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const firestore = useFirestore();
  const { toast } = useToast();
  const userRole = (user as { role?: string })?.role;

  const [moderators, setModerators] = useState<ModeratorRow[]>([]);
  const [config, setConfig] = useState<ShiftConfig>(DEFAULT_SHIFT_CONFIG);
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
      if (cfgSnap.exists()) {
        setConfig({ ...DEFAULT_SHIFT_CONFIG, ...(cfgSnap.data() as Partial<ShiftConfig>) });
      }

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

  const handleSaveConfig = async () => {
    if (!firestore) return;
    setSavingConfig(true);
    try {
      await setDoc(
        doc(firestore, 'shift_settings', 'config'),
        { ...config, updatedAt: serverTimestamp() },
        { merge: true }
      );
      toast({ title: 'تم الحفظ ✅', description: 'إعدادات الشيفتات اتحدّثت' });
    } catch (err) {
      toast({ variant: 'destructive', title: 'خطأ', description: `${err}` });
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
    <div className="max-w-6xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
            <Calendar className="h-6 w-6" />
            إدارة شيفتات المودريتور
          </h1>
          <p className="text-sm text-muted-foreground">حدّد مين شغّال صباحي ومين مسائي في كل يوم</p>
        </div>
      </div>

      {/* Shift hours config */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">⏰ مواعيد الشيفتات</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">🌅 الصباحي — من</Label>
              <Input
                type="number"
                min={0} max={23}
                value={config.morning.startHour}
                onChange={(e) => setConfig((c) => ({ ...c, morning: { ...c.morning, startHour: Number(e.target.value) } }))}
                className="h-9"
              />
            </div>
            <div>
              <Label className="text-xs">🌅 الصباحي — إلى</Label>
              <Input
                type="number"
                min={0} max={24}
                value={config.morning.endHour}
                onChange={(e) => setConfig((c) => ({ ...c, morning: { ...c.morning, endHour: Number(e.target.value) } }))}
                className="h-9"
              />
            </div>
            <div>
              <Label className="text-xs">🌆 المسائي — من</Label>
              <Input
                type="number"
                min={0} max={23}
                value={config.evening.startHour}
                onChange={(e) => setConfig((c) => ({ ...c, evening: { ...c.evening, startHour: Number(e.target.value) } }))}
                className="h-9"
              />
            </div>
            <div>
              <Label className="text-xs">🌆 المسائي — إلى</Label>
              <Input
                type="number"
                min={0} max={24}
                value={config.evening.endHour}
                onChange={(e) => setConfig((c) => ({ ...c, evening: { ...c.evening, endHour: Number(e.target.value) } }))}
                className="h-9"
              />
            </div>
            <div>
              <Label className="text-xs">🌙 الليلي — من</Label>
              <Input
                type="number"
                min={0} max={23}
                value={config.night?.startHour ?? 0}
                onChange={(e) => setConfig((c) => ({ ...c, night: { ...(c.night ?? { startHour: 0, endHour: 8 }), startHour: Number(e.target.value) } }))}
                className="h-9"
              />
            </div>
            <div>
              <Label className="text-xs">🌙 الليلي — إلى</Label>
              <Input
                type="number"
                min={0} max={24}
                value={config.night?.endHour ?? 8}
                onChange={(e) => setConfig((c) => ({ ...c, night: { ...(c.night ?? { startHour: 0, endHour: 8 }), endHour: Number(e.target.value) } }))}
                className="h-9"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">⏱️ مهلة التصعيد (دقايق)</Label>
              <Input
                type="number"
                min={1} max={60}
                value={config.escalationMinutes}
                onChange={(e) => setConfig((c) => ({ ...c, escalationMinutes: Number(e.target.value) }))}
                className="h-9"
              />
            </div>
            <div>
              <Label className="text-xs">🚨 تنبيه الأدمن بعد (ردود AI متتالية)</Label>
              <Input
                type="number"
                min={1} max={20}
                value={config.adminAlertThreshold}
                onChange={(e) => setConfig((c) => ({ ...c, adminAlertThreshold: Number(e.target.value) }))}
                className="h-9"
              />
            </div>
          </div>
          <Button onClick={handleSaveConfig} disabled={savingConfig} size="sm">
            {savingConfig ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}
            حفظ الإعدادات
          </Button>
        </CardContent>
      </Card>

      {/* Schedule grid */}
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">📅 جدول المودريتور الأسبوعي</CardTitle>
          <Button onClick={handleSave} disabled={saving} size="sm">
            {saving ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}
            حفظ الجدول
          </Button>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {moderators.length === 0 ? (
            <p className="text-center text-sm text-muted-foreground py-8">مفيش مودريتور نشطين</p>
          ) : (
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className="text-right py-2 px-2 sticky right-0 bg-background">المودريتور</th>
                  {DAYS_ORDERED.map((day) => (
                    <th key={day} className="text-center py-2 px-1 min-w-[110px]">
                      {DAY_LABELS_AR[day]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {moderators.map((mod, idx) => (
                  <tr key={mod.uid} className="border-b">
                    <td className="py-2 px-2 font-medium sticky right-0 bg-background whitespace-nowrap">
                      {mod.name}
                    </td>
                    {DAYS_ORDERED.map((day) => (
                      <td key={day} className="py-1 px-1 text-center">
                        <div className="flex flex-col gap-1 items-center">
                          {SHIFTS.map((shift) => (
                            <label key={shift} className="flex items-center gap-1 cursor-pointer text-[11px]">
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
        </CardContent>
      </Card>
    </div>
  );
}
