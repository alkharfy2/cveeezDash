'use client';

import { AttendanceNav } from '@/components/attendance/attendance-nav';

// إعدادات نظام الحضور والانصراف والخصومات — كل رقم في النظام بيتظبط من هنا.
//
// قرار المالك (أغسطس 2026): مفيش قيمة سياسة مكتوبة في الكود. الصفحة دي هي «لوحة
// التحكم» اللي طلبها — إحداثيات المكتب، سلّم الخصم، حدود الرد، الإجازات، وشرائح
// العمولة كلها بتتغيّر من غير نشر جديد.
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useUser } from '@/firebase';
import { Loader2, Save, MapPin, Plus, Trash2, LocateFixed, RotateCcw } from 'lucide-react';
import { PageHeader } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import {
  DEFAULT_ATTENDANCE_SETTINGS,
  mergeAttendanceSettings,
  ATTENDANCE_MANAGER_ROLES,
  lateDeductionDays,
  type AttendanceSettings,
  type OfficeLocation,
} from '@/lib/attendance/settings-types';
import { formatDayFraction } from '@/lib/attendance/deductions';
import { DAYS_ORDERED, DAY_LABELS_AR, type DayOfWeek } from '@/lib/shift-types';

/** رسائل الأخطاء اللي بيرجّعها الـAPI — كل واحدة بتقول للمستخدم يعمل إيه بالظبط. */
const ERROR_AR: Record<string, string> = {
  'tier-below-grace': 'أول شريحة تأخير لازم تبدأ بعد مدة السماح — الشريحة دي مستحيل توصلها.',
  'cutoff-before-last-tier': 'ميعاد قفل الحضور لازم يكون بعد آخر شريحة تأخير.',
  'escalate-before-warn': 'مدة التصعيد لازم تكون أكبر من مدة التنبيه.',
  'commission-tier-gap': 'في فجوة أو تداخل بين شرائح العمولة — لازم كل شريحة تبدأ بعد اللي قبلها بواحد.',
  'commission-open-tier-not-last': 'الشريحة المفتوحة (بدون نهاية) لازم تكون الأخيرة.',
  'commission-tier-inverted': 'نهاية الشريحة لازم تكون أكبر من بدايتها.',
  'bad-location-coords': 'إحداثيات أو نصف قطر غير صالح.',
  'all-days-off': 'مينفعش كل أيام الأسبوع تبقى إجازة.',
  'bad-whatsapp': 'رقم واتساب غير صالح.',
  'bad-late-bank': 'رصيد التأخير الشهري أو نطاق البنك مش صالح — لازم يكونوا بين 0 و1440 دقيقة.',
  'bad-absent-tiers': 'شرائح الغياب لازم تكون مصفوفة صحيحة، وكل شريحة فيها رقم غياب وأيام خصم صالحين.',
  'absent-tier-must-start-at-1': 'أول شريحة غياب لازم تبدأ من الغياب رقم 1 — غير كده أول غياب في الشهر مش هيتخصم.',
  'bad-commission-mode': 'نظام العمولة لازم يكون «شرايح» أو «تصاعدي» بس.',
  'late-bank-band-below-grace': 'نطاق البنك لازم يكون أكبر من مدة السماح — غير كده الرصيد مش هيستخدم أبداً.',
  'late-bank-band-overlaps-tier': 'نطاق البنك لازم ينتهي قبل أول شريحة خصم — غير كده نفس الدقيقة تتغطّى من الرصيد وتتخصم في نفس الوقت.',
};

export default function AttendanceSettingsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const { toast } = useToast();
  const role = (user as { role?: string })?.role;

  const [s, setS] = useState<AttendanceSettings>(DEFAULT_ATTENDANCE_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    if (userLoading) return;
    if (!user) router.push('/login');
    else if (!role || !ATTENDANCE_MANAGER_ROLES.has(role)) router.push('/dashboard');
  }, [user, userLoading, role, router]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/attendance/settings');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { settings?: Partial<AttendanceSettings> };
      setS(mergeAttendanceSettings(data.settings));
    } catch {
      toast({ title: 'متعرفناش نقرا الإعدادات', description: 'حاول تاني بعد شوية.', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!userLoading && user && role && ATTENDANCE_MANAGER_ROLES.has(role)) void load();
  }, [userLoading, user, role, load]);

  const save = async () => {
    setSaving(true);
    try {
      const res = await apiFetch('/api/attendance/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(s),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; settings?: Partial<AttendanceSettings> };
      if (!res.ok) {
        toast({
          title: 'الحفظ اتوقف',
          description: ERROR_AR[data.error || ''] || `خطأ: ${data.error || res.status}`,
          variant: 'destructive',
        });
        return;
      }
      setS(mergeAttendanceSettings(data.settings));
      toast({ title: 'اتحفظ ✅', description: 'الإعدادات الجديدة سارية من دلوقتي.' });
    } catch (e) {
      toast({ title: 'الحفظ فشل', description: String(e), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const set = <K extends keyof AttendanceSettings>(key: K, value: AttendanceSettings[K]) =>
    setS((prev) => ({ ...prev, [key]: value }));

  /** يملا إحداثيات المكتب من موقع الجهاز الحالي — أسهل طريقة للمدير يسجّل المكتب وهو فيه. */
  const useMyLocation = (index: number) => {
    if (!navigator.geolocation) {
      toast({ title: 'المتصفح مش بيدعم تحديد الموقع', variant: 'destructive' });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setS((prev) => {
          const locations = [...prev.locations];
          locations[index] = {
            ...locations[index],
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
          };
          return { ...prev, locations };
        });
        toast({
          title: 'اتسجّل موقعك الحالي',
          description: `دقة القراءة ≈ ${Math.round(pos.coords.accuracy)} متر. لو الرقم كبير جرّب من الموبايل.`,
        });
      },
      (err) => {
        setLocating(false);
        toast({ title: 'متعرفناش نجيب الموقع', description: err.message, variant: 'destructive' });
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };

  const addLocation = () =>
    setS((prev) => ({
      ...prev,
      locations: [
        ...prev.locations,
        { id: `loc_${Date.now()}`, label: 'المكتب', lat: 30.0444, lng: 31.2357, radiusMeters: 150 },
      ],
    }));

  const updateLocation = (i: number, patch: Partial<OfficeLocation>) =>
    setS((prev) => {
      const locations = [...prev.locations];
      locations[i] = { ...locations[i], ...patch };
      return { ...prev, locations };
    });

  const removeLocation = (i: number) =>
    setS((prev) => ({ ...prev, locations: prev.locations.filter((_, idx) => idx !== i) }));

  const toggleOffDay = (day: DayOfWeek) =>
    setS((prev) => ({
      ...prev,
      weeklyOffDays: prev.weeklyOffDays.includes(day)
        ? prev.weeklyOffDays.filter((d) => d !== day)
        : [...prev.weeklyOffDays, day],
    }));

  if (userLoading || loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-6 w-6 animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="min-w-0 max-w-full space-y-6 pb-24 text-text">
      <AttendanceNav />
      <PageHeader
        title="إعدادات الحضور والخصومات"
        description="كل رقم في النظام بيتظبط من هنا — من غير نشر جديد."
        actions={
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void load()} disabled={saving} className="gap-2">
              <RotateCcw className="h-4 w-4" /> إلغاء التعديلات
            </Button>
            <Button onClick={() => void save()} disabled={saving} className="gap-2">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} حفظ
            </Button>
          </div>
        }
      />

      {/* ── تشغيل النظام ─────────────────────────────────────────────────── */}
      <Card className="min-w-0 rounded-2xl border border-border bg-surface text-text p-5">
        <CardHeader className="p-0 pb-5">
          <CardTitle className="text-lg">تشغيل النظام</CardTitle>
          <CardDescription>
            لو قفلته: الحضور والانصراف بيتسجّلوا عادي والتنبيهات بتشتغل، بس **مفيش أي خصم فلوس**.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="flex items-center justify-between rounded-xl border border-border bg-surface p-4">
            <div>
              <Label className="text-base">خصومات الحضور شغّالة</Label>
              <p className="text-sm text-text-muted">القفل الرئيسي لكل الخصومات في الصفحة دي.</p>
            </div>
            <Switch checked={s.systemEnabled} onCheckedChange={(v) => set('systemEnabled', v)} />
          </div>
          {role === 'admin' && (
            <div className="flex items-center justify-between rounded-xl border border-border bg-surface p-4 mt-4">
              <Label htmlFor="whatsapp-check-in">تفعيل تسجيل الحضور عبر واتساب</Label>
              <Switch id="whatsapp-check-in" checked={s.whatsappCheckInEnabled} onCheckedChange={(v) => set('whatsappCheckInEnabled', v)} />
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── مواقع المكتب ─────────────────────────────────────────────────── */}
      <Card className="min-w-0 rounded-2xl border border-border bg-surface text-text p-5">
        <CardHeader className="p-0 pb-5">
          <CardTitle className="text-lg flex items-center gap-2"><MapPin className="h-5 w-5" /> مواقع المكتب</CardTitle>
          <CardDescription>
            الحضور بيتأكّد بالـGPS للموظفين اللي مفعّل عندهم «تحقق الموقع». الحساب بيتم في السيرفر —
            المتصفح بيبعت الإحداثيات الخام بس. ⚠️ الـGPS من المتصفح ممكن يتزوّر بإضافة؛ هو رادع قوي مش قفل محكم.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0 space-y-4">
          {s.locations.length === 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-300 bg-warning/10 border border-warning/30 rounded-lg p-3">
              مفيش مكتب متسجّل. من غيره أي حضور هيتسجّل «موقع غير مؤكد» — مش هيترفض، بس مش هيتأكّد.
            </p>
          )}
          {s.locations.map((loc, i) => (
            <div key={loc.id} className="rounded-xl border border-border bg-surface/50 p-4 space-y-3">
              <div className="flex items-center gap-2">
                <Input
                  value={loc.label}
                  onChange={(e) => updateLocation(i, { label: e.target.value })}
                  placeholder="اسم المكتب"
                  className="max-w-xs border-border bg-surface text-text rounded-lg h-9 tabular-nums"
                />
                <Button variant="ghost" size="icon" className="text-danger hover:bg-danger/10 rounded-lg p-2 transition-colors" onClick={() => removeLocation(i)} aria-label="حذف المكتب">
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <Label className="text-xs">خط العرض (lat)</Label>
                  <Input
                    type="number" step="0.000001" value={loc.lat}
                    onChange={(e) => updateLocation(i, { lat: Number(e.target.value) })} className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
                  />
                </div>
                <div>
                  <Label className="text-xs">خط الطول (lng)</Label>
                  <Input
                    type="number" step="0.000001" value={loc.lng}
                    onChange={(e) => updateLocation(i, { lng: Number(e.target.value) })} className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
                  />
                </div>
                <div>
                  <Label className="text-xs">نصف قطر السماح (متر)</Label>
                  <Input
                    type="number" min={10} value={loc.radiusMeters}
                    onChange={(e) => updateLocation(i, { radiusMeters: Number(e.target.value) })} className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
                  />
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={() => useMyLocation(i)} disabled={locating} className="gap-2">
                {locating ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />}
                خد موقعي الحالي
              </Button>
            </div>
          ))}
          <Button variant="outline" onClick={addLocation} className="gap-2">
            <Plus className="h-4 w-4" /> إضافة مكتب
          </Button>
          <Separator />
          <NumberField
            label="أقصى خطأ مقبول في دقة الـGPS (متر)"
            hint="القراءة الأوحش من كده بتتسجّل «دقة ضعيفة» بدل ما تتحسب داخل/خارج المكتب."
            value={s.maxGpsAccuracyMeters}
            onChange={(v) => set('maxGpsAccuracyMeters', v)}
          />
        </CardContent>
      </Card>

      {/* ── سلّم التأخير ─────────────────────────────────────────────────── */}
      <Card className="min-w-0 rounded-2xl border border-border bg-surface text-text p-5">
        <CardHeader className="p-0 pb-5">
          <CardTitle className="text-lg">سلّم التأخير والانصراف</CardTitle>
          <CardDescription>الانصراف البدري بيتخصم بنفس السلّم ده.</CardDescription>
        </CardHeader>
        <CardContent className="p-0 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <NumberField label="مدة السماح (دقيقة)" hint="التأخير لحد الرقم ده مفيهوش خصم ولا علامة تأخير." value={s.graceMinutes} onChange={(v) => set('graceMinutes', v)} />
            <NumberField label="قفل الحضور بعد (دقيقة)" hint="بعدها الموظف ميقدرش يسجّل حضور واليوم يفضل غياب." value={s.lateCutoffMinutes} onChange={(v) => set('lateCutoffMinutes', v)} />
            <NumberField label="«مد ربع ساعة» (دقيقة)" hint="السماح الإضافي اللي الموظف يطلبه بنفسه." value={s.lateExtensionMinutes} onChange={(v) => set('lateExtensionMinutes', v)} />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <NumberField
              label="رصيد التأخير الشهري (دقيقة)"
              hint="التأخير الخفيف بياكل من الرصيد ده بدل ما يتخصم. أول ما يخلص، التأخير بياخد أول شريحة في السلّم. صفر = البنك مقفول."
              value={s.lateBankMonthlyMinutes}
              onChange={(v) => set('lateBankMonthlyMinutes', v)}
            />
            <NumberField
              label="نطاق البنك — آخر دقيقة تأخير (دقيقة)"
              hint="التأخير الأكبر من كده بيتخصم فوراً بالسلّم ومبياكلش من الرصيد."
              value={s.lateBankBandMaxMinutes}
              onChange={(v) => set('lateBankBandMaxMinutes', v)}
            />
          </div>

          <div className="space-y-2">
            <Label>شرائح الخصم</Label>
            {s.lateTiers.map((tier, i) => (
              <div key={i} className="flex items-center gap-2 flex-wrap">
                <span className="text-sm text-text-muted">من</span>
                <Input
                  type="number" min={1} className="w-24 border-border bg-surface text-text rounded-lg h-9 tabular-nums" value={tier.fromMinutes}
                  onChange={(e) => setS((p) => {
                    const lateTiers = [...p.lateTiers];
                    lateTiers[i] = { ...lateTiers[i], fromMinutes: Number(e.target.value) };
                    return { ...p, lateTiers };
                  })}
                />
                <span className="text-sm text-text-muted">دقيقة → يتخصم</span>
                <Input
                  type="number" min={0} step="0.25" className="w-24 border-border bg-surface text-text rounded-lg h-9 tabular-nums" value={tier.deductionDays}
                  onChange={(e) => setS((p) => {
                    const lateTiers = [...p.lateTiers];
                    lateTiers[i] = { ...lateTiers[i], deductionDays: Number(e.target.value) };
                    return { ...p, lateTiers };
                  })}
                />
                <span className="text-sm text-text-muted">من اليوم (<bdi className="tabular-nums">{formatDayFraction(tier.deductionDays)}</bdi>)</span>
                <Button
                  variant="ghost" size="icon" aria-label="حذف الشريحة"
                  onClick={() => setS((p) => ({ ...p, lateTiers: p.lateTiers.filter((_, idx) => idx !== i) }))} className="text-danger hover:bg-danger/10 rounded-lg p-2 transition-colors"
                >
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </div>
            ))}
            <Button
              variant="outline" size="sm" className="gap-2"
              onClick={() => setS((p) => ({ ...p, lateTiers: [...p.lateTiers, { fromMinutes: 180, deductionDays: 1 }] }))}
            >
              <Plus className="h-4 w-4" /> إضافة شريحة
            </Button>
          </div>

          {/* معاينة حيّة — أسرع طريقة يتأكد بيها المدير إن السلّم اللي كتبه هو اللي قصده */}
          <div className="rounded-xl border border-border bg-surface/50 p-3 text-sm">
            <p className="font-medium mb-2">معاينة:</p>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {[5, 10, 30, 59, 60, 90, 119, 120, 180].map((m) => (
                <div key={m} className="flex justify-between gap-2">
                  <span className="text-text-muted">تأخير <bdi className="tabular-nums">{m}</bdi> دقيقة</span>
                  <span className="font-medium">
                    {m > s.lateCutoffMinutes
                      ? 'الحضور مقفول → غياب'
                      : lateDeductionDays(m, s) === 0 ? 'بدون خصم' : formatDayFraction(lateDeductionDays(m, s))}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-border bg-surface p-4">
            <div>
              <Label className="text-base">خصم الانصراف البدري</Label>
              <p className="text-sm text-text-muted">بنفس سلّم التأخير فوق.</p>
            </div>
            <Switch checked={s.earlyLeaveEnabled} onCheckedChange={(v) => set('earlyLeaveEnabled', v)} />
          </div>

          <NumberField
            label="نسي يسجّل الانصراف = خصم (دقيقة)"
            hint="اليوم اللي بيتقفل لوحده (ماداسش «انصراف» لحد آخر ميعاد) بيتخصم عليه المدة دي من قيمة اليوم. 0 = من غير خصم."
            value={s.autoCheckoutPenaltyMinutes}
            onChange={(v) => set('autoCheckoutPenaltyMinutes', v)}
          />
        </CardContent>
      </Card>

      {/* ── الغياب ──────────────────────────────────────────────────────── */}
      <Card className="min-w-0 rounded-2xl border border-border bg-surface text-text p-5">
        <CardHeader className="p-0 pb-5">
          <CardTitle className="text-lg">الغياب</CardTitle>
          <CardDescription>العدّاد بيتصفّر أول كل شهر. زر «معذور» في جدول الحضور بيشيل أي يوم من الحسبة.</CardDescription>
        </CardHeader>
        <CardContent className="p-0 space-y-4">
          <div className="space-y-2">
            <Label>شرائح الغياب</Label>
            {s.absentTiers.map((tier, i) => (
              <div key={i} className="flex items-center gap-2 flex-wrap">
                <span className="text-sm text-text-muted">من الغياب رقم</span>
                <Input
                  type="number" min={1} className="w-24 border-border bg-surface text-text rounded-lg h-9 tabular-nums" value={tier.fromAbsence}
                  onChange={(e) => setS((p) => {
                    const absentTiers = [...p.absentTiers];
                    absentTiers[i] = { ...absentTiers[i], fromAbsence: Number(e.target.value) };
                    return { ...p, absentTiers };
                  })}
                />
                <span className="text-sm text-text-muted">أيام الخصم</span>
                <Input
                  type="number" min={0} step="0.25" className="w-24 border-border bg-surface text-text rounded-lg h-9 tabular-nums" value={tier.deductionDays}
                  onChange={(e) => setS((p) => {
                    const absentTiers = [...p.absentTiers];
                    absentTiers[i] = { ...absentTiers[i], deductionDays: Number(e.target.value) };
                    return { ...p, absentTiers };
                  })}
                />
                <span className="text-sm text-text-muted">({formatDayFraction(tier.deductionDays)} من اليوم)</span>
                <Button
                  variant="ghost" size="icon" aria-label="حذف الشريحة"
                  onClick={() => setS((p) => ({ ...p, absentTiers: p.absentTiers.filter((_, idx) => idx !== i) }))} className="text-danger hover:bg-danger/10 rounded-lg p-2 transition-colors"
                >
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </div>
            ))}
            <Button
              variant="outline" size="sm" className="gap-2"
              onClick={() => setS((p) => {
                const last = p.absentTiers[p.absentTiers.length - 1];
                return { ...p, absentTiers: [...p.absentTiers, { fromAbsence: last ? last.fromAbsence + 1 : 1, deductionDays: last ? last.deductionDays : 0 }] };
              })}
            >
              <Plus className="h-4 w-4" /> إضافة شريحة
            </Button>
          </div>
          <NumberField
            label="سقف خصم اليوم الواحد (أيام)"
            hint="بيحكم التأخير + الانصراف البدري + نقص الساعات مع بعض. الغياب خارج السقف."
            value={s.maxDailyDeductionDays} onChange={(v) => set('maxDailyDeductionDays', v)} step={0.25}
          />
        </CardContent>
      </Card>

      {/* ── ساعات الشاشة ────────────────────────────────────────────────── */}
      <Card className="min-w-0 rounded-2xl border border-border bg-surface text-text p-5">
        <CardHeader className="p-0 pb-5">
          <CardTitle className="text-lg">ساعات الوجود على الشاشة (الشيفت المسائي)</CardTitle>
          <CardDescription>
            بتتحسب بالأكرم من الاتنين: دقايق التاب المفتوح والشاشة ظاهرة، أو دقايق الشغل الحقيقي.
            الهدف بيتفعّل لكل موظف على حدة من صفحة المستخدمين — الرقم هنا هو الافتراضي.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <NumberField label="الهدف اليومي الافتراضي (ساعة)" value={s.defaultTargetHours} onChange={(v) => set('defaultTargetHours', v)} step={0.5} />
          <NumberField label="سماح النقص (دقيقة)" hint="النقص الأقل من كده مبيتخصمش." value={s.hoursShortfallGraceMinutes} onChange={(v) => set('hoursShortfallGraceMinutes', v)} />
        </CardContent>
      </Card>

      {/* ── مخالفات الرد ────────────────────────────────────────────────── */}
      <Card className="min-w-0 rounded-2xl border border-border bg-surface text-text p-5">
        <CardHeader className="p-0 pb-5">
          <CardTitle className="text-lg">تأخير الرد على العملاء</CardTitle>
          <CardDescription>
            بيتحسب على المحادثات المسندة للموظف بس، والـAI مستثنى، وبس لو الموظف مسجّل حضور فعلاً.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0 space-y-4">
          <div className="flex items-center justify-between rounded-xl border border-border bg-surface p-4">
            <div>
              <Label className="text-base">النظام شغّال</Label>
              <p className="text-sm text-text-muted">التنبيه والتصعيد وتسجيل المخالفات.</p>
            </div>
            <Switch checked={s.slaEnabled} onCheckedChange={(v) => set('slaEnabled', v)} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <NumberField label="تنبيه الموظف بعد (دقيقة)" value={s.slaWarnMinutes} onChange={(v) => set('slaWarnMinutes', v)} />
            <NumberField label="التصعيد للإدارة بعد (دقيقة)" value={s.slaEscalateMinutes} onChange={(v) => set('slaEscalateMinutes', v)} />
            <NumberField label="كل كام مخالفة = خصم واحد" value={s.slaViolationsPerPenalty} onChange={(v) => set('slaViolationsPerPenalty', v)} />
            <NumberField label="قيمة الخصم (جنيه)" hint="صفر = تسجيل المخالفات بدون خصم فلوس." value={s.slaPenaltyAmount} onChange={(v) => set('slaPenaltyAmount', v)} />
          </div>
          <div>
            <Label>رقم واتساب الإدارة للتصعيد</Label>
            <Input
              value={s.slaOwnerWhatsapp}
              onChange={(e) => set('slaOwnerWhatsapp', e.target.value)}
              placeholder="+201029010778"
              dir="ltr"
              className="max-w-xs border-border bg-surface text-text rounded-lg h-9 tabular-nums"
            />
            <p className="text-xs text-text-muted mt-1">
              بيتبعت من رقم الحضور على واتساب. سيبه فاضي عشان يبقى إشعار داش بورد بس.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* ── الإجازات ────────────────────────────────────────────────────── */}
      <Card className="min-w-0 rounded-2xl border border-border bg-surface text-text p-5">
        <CardHeader className="p-0 pb-5">
          <CardTitle className="text-lg">الإجازات</CardTitle>
          <CardDescription>الإجازة الأسبوعية العامة — وينفع تتخصّص لكل موظف من صفحة المستخدمين.</CardDescription>
        </CardHeader>
        <CardContent className="p-0 space-y-4">
          <div>
            <Label>الإجازة الأسبوعية</Label>
            <div className="flex flex-wrap gap-2 mt-2">
              {DAYS_ORDERED.map((day) => {
                const on = s.weeklyOffDays.includes(day);
                return (
                  <Button
                    key={day}
                    type="button"
                    variant={on ? 'default' : 'outline'}
                    size="sm"
                    className={on ? 'bg-primary text-white' : 'border border-border bg-surface text-text hover:bg-surface/80'}
                    onClick={() => toggleOffDay(day)}
                  >
                    {DAY_LABELS_AR[day]}
                  </Button>
                );
              })}
            </div>
          </div>
          <Separator />
          <div>
            <Label>الأجازات الرسمية (مدفوعة — مفيش حضور ولا خصم)</Label>
            <div className="flex flex-wrap gap-2 mt-2">
              {s.holidays.map((h) => (
                <span key={h} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-3 py-1 text-sm text-text">
                  <bdi className="tabular-nums">{h}</bdi>
                  <button
                    type="button"
                    onClick={() => set('holidays', s.holidays.filter((x) => x !== h))}
                    className="text-danger ms-1.5"
                    aria-label={`حذف ${h}`}
                  >
                    ✕
                  </button>
                </span>
              ))}
              {s.holidays.length === 0 && <span className="text-sm text-text-muted">مفيش أجازات مسجّلة.</span>}
            </div>
            <div className="flex gap-2 mt-3 max-w-xs">
              <Input
                type="date"
                onChange={(e) => {
                  const v = e.target.value;
                  if (v && !s.holidays.includes(v)) set('holidays', [...s.holidays, v].sort());
                  e.target.value = '';
                }} className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ── شرائح العمولة ───────────────────────────────────────────────── */}
      <Card className="min-w-0 rounded-2xl border border-border bg-surface text-text p-5">
        <CardHeader className="p-0 pb-5">
          <CardTitle className="text-lg">شرائح العمولة (نظام «مرتب ثابت + عمولة»)</CardTitle>
          <CardDescription>
            كل مهمة بتاخد نسبة الشريحة اللي وقع فيها **ترتيبها** في الشهر — مش نسبة واحدة على الشهر كله.
            المهام قبل أول شريحة عمولتها صفر (مغطّاة بالمرتب الثابت). الأساس = صافي ربح المهمة بعد نصيبها من الإعلان.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0 space-y-3">
          <div>
            <Label className="text-sm">نظام حساب العمولة</Label>
            <select
              value={s.commissionMode}
              onChange={(e) => set('commissionMode', e.target.value as 'slab' | 'progressive')}
              className="flex  w-full max-w-xs  border border-border px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring border-border bg-surface text-text rounded-lg h-9 tabular-nums"
            >
              <option value="slab">شرايح (نسبة واحدة على الشهر كله)</option>
              <option value="progressive">تصاعدي (كل تاسك بنسبة شريحته)</option>
            </select>
            <p className="text-xs text-text-muted mt-1">
              الشرايح هي النظام الحالي. الشهور قبل سبتمبر 2026 بتتحسب تصاعدي دايمًا مهما كان الاختيار ده.
            </p>
          </div>

          {s.commissionTiers.map((tier, i) => (
            <div key={i} className="flex items-center gap-2 flex-wrap">
              <span className="text-sm text-text-muted">من مهمة</span>
              <Input
                type="number" min={1} className="w-24 border-border bg-surface text-text rounded-lg h-9 tabular-nums" value={tier.fromTask}
                onChange={(e) => setS((p) => {
                  const commissionTiers = [...p.commissionTiers];
                  commissionTiers[i] = { ...commissionTiers[i], fromTask: Number(e.target.value) };
                  return { ...p, commissionTiers };
                })}
              />
              <span className="text-sm text-text-muted">لـ</span>
              <Input
                type="number" min={1} className="w-24 border-border bg-surface text-text rounded-lg h-9 tabular-nums" placeholder="مفتوحة"
                value={tier.toTask ?? ''}
                onChange={(e) => setS((p) => {
                  const commissionTiers = [...p.commissionTiers];
                  const raw = e.target.value;
                  commissionTiers[i] = { ...commissionTiers[i], toTask: raw === '' ? null : Number(raw) };
                  return { ...p, commissionTiers };
                })}
              />
              <span className="text-sm text-text-muted">→</span>
              <Input
                type="number" min={0} step="0.5" className="w-20 border-border bg-surface text-text rounded-lg h-9 tabular-nums" value={tier.percent}
                onChange={(e) => setS((p) => {
                  const commissionTiers = [...p.commissionTiers];
                  commissionTiers[i] = { ...commissionTiers[i], percent: Number(e.target.value) };
                  return { ...p, commissionTiers };
                })}
              />
              <span className="text-sm text-text-muted">%</span>
              <Button
                variant="ghost" size="icon" aria-label="حذف الشريحة"
                onClick={() => setS((p) => ({ ...p, commissionTiers: p.commissionTiers.filter((_, idx) => idx !== i) }))} className="text-danger hover:bg-danger/10 rounded-lg p-2 transition-colors"
              >
                <Trash2 className="h-4 w-4 text-danger" />
              </Button>
            </div>
          ))}
          <Button
            variant="outline" size="sm" className="gap-2"
            onClick={() => setS((p) => {
              const last = p.commissionTiers[p.commissionTiers.length - 1];
              const from = last ? (last.toTask ?? last.fromTask) + 1 : 1;
              return { ...p, commissionTiers: [...p.commissionTiers, { fromTask: from, toTask: null, percent: 7 }] };
            })}
          >
            <Plus className="h-4 w-4" /> إضافة شريحة
          </Button>
          <p className="text-xs text-text-muted">
            لازم كل شريحة تبدأ بعد اللي قبلها بواحد بالظبط، والشريحة المفتوحة تكون الأخيرة — الحفظ هيرفض غير كده،
            لأن أي فجوة معناها مهام بتتدفع بنسبة غلط من غير ما يبان في أي شاشة.
          </p>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={() => void save()} disabled={saving} size="lg" className="gap-2">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} حفظ الإعدادات
        </Button>
      </div>
    </div>
  );
}

function NumberField({
  label, hint, value, onChange, step,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
}) {
  return (
    <div>
      <Label className="text-sm">{label}</Label>
      <Input
        type="number"
        step={step ?? 1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))} className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
      />
      {hint && <p className="text-xs text-text-muted mt-1">{hint}</p>}
    </div>
  );
}
