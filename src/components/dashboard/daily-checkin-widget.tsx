'use client';

// ويدجت الحضور والانصراف اليومي على الصفحة الرئيسية للموظفين المتتبَّعين.
// الكتابة عن طريق /api/attendance/check-in و /check-out (Admin SDK)، والقراءة الحيّة
// لمستند اليوم بتاعه هو بس (employee_attendance مقروء للموظفين).
//
// حضور البيت يحتاج إذن الموقع؛ السيرفر يتحقق من الإحداثيات الخام.
// حضور المكتب لا يحتاج GPS. ضعف الدقة يتسجل للمراجعة بدون رفض تلقائي.
import { useState } from 'react';
import { doc, type DocumentReference } from 'firebase/firestore';
import { useFirestore, useDoc } from '@/firebase';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { businessYmd, formatBusinessTime } from '@/lib/tz';
import {
  Building2, Home, Plane, AlertTriangle, Loader2, CheckCircle2, CalendarClock,
  LogOut, MapPin, MapPinOff, type LucideIcon,
} from 'lucide-react';
import { LeaveRequestDialog } from '@/components/dashboard/leave-request-dialog';
import type { User } from '@/lib/types';

type CheckinStatus = 'present_offline' | 'present_online' | 'leave_planned' | 'emergency';

const OPTIONS: { status: CheckinStatus; label: string; icon: LucideIcon }[] = [
  { status: 'present_offline', label: 'حاضر من المكتب', icon: Building2 },
  { status: 'present_online', label: 'حاضر من البيت', icon: Home },
  { status: 'leave_planned', label: 'إجازة', icon: Plane },
  { status: 'emergency', label: 'طوارئ', icon: AlertTriangle },
];

const STATUS_LABEL: Record<string, string> = {
  present_offline: 'حاضر من المكتب',
  present_online: 'حاضر من البيت',
  leave_planned: 'إجازة',
  emergency: 'طوارئ',
  absent: 'غياب',
  late_extended: 'متأخر ربع ساعة',
  pending: 'بانتظار التسجيل',
};

const PRESENT: ReadonlySet<string> = new Set(['present_offline', 'present_online']);

interface TodayDoc {
  status?: string;
  checkInAt?: { toMillis?: () => number };
  checkOutAtMs?: number;
  locationVerified?: boolean;
  earlyLeaveMinutes?: number;
  workedMinutes?: number;
}

interface GeoFix { lat: number; lng: number; accuracy: number | null }

/** يطلب موقع الجهاز ويميّز رفض الإذن عن فشل تحديد الموقع. */
function getFix(): Promise<{ location: GeoFix | null; permissionDenied: boolean }> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve({ location: null, permissionDenied: false });
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ location: {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
      }, permissionDenied: false }),
      (error) => resolve({ location: null, permissionDenied: error.code === 1 }),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  });
}

export function DailyCheckinWidget({ user }: { user: User }) {
  const firestore = useFirestore();
  const { toast } = useToast();
  const [busy, setBusy] = useState<CheckinStatus | 'checkout' | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [locating, setLocating] = useState(false);

  const requireLocation = user.attendanceProfile?.requireLocation === true;

  const ymd = businessYmd();
  const ref = firestore ? (doc(firestore, 'employee_attendance', `${ymd}_${user.uid}`) as DocumentReference<TodayDoc>) : null;
  const { data: today } = useDoc<TodayDoc>(ref);

  const current = today?.status;
  const isResolved = !!current && OPTIONS.some((o) => o.status === current);
  const isPresent = !!current && PRESENT.has(current);
  const checkInMs = today?.checkInAt?.toMillis?.();
  const checkedOut = !!today?.checkOutAtMs;

  const submit = async (status: CheckinStatus) => {
    if (status === 'leave_planned' || status === 'emergency') {
      setLeaveOpen(true);
      return;
    }
    setBusy(status);
    try {
      // GPS مطلوب لحضور البيت فقط.
      let location: GeoFix | null = null;
      let permissionDenied = false;
      if (status === 'present_online') {
        setLocating(true);
        const fix = await getFix();
        location = fix.location;
        permissionDenied = fix.permissionDenied;
        setLocating(false);
      }

      const res = await apiFetch('/api/attendance/check-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, location, permissionDenied }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string; rejected?: boolean; late?: boolean; lateMinutes?: number;
        location?: { verified: boolean; reasonAr: string; distanceMeters: number | null; label: string | null } | null;
      };
      if (res.status === 409 && data.rejected) {
        toast({ variant: 'destructive', title: 'الحضور اتقفل', description: 'اتأخرت عن ميعادك أكتر من المسموح — كلّم الإدارة عشان يتسجّل.' });
        return;
      }
      if (!res.ok) throw new Error(data?.error || 'failed');

      const bits = [`اتسجّل: ${STATUS_LABEL[status]}`];
      if (data.late) bits.push(`متأخر ${data.lateMinutes} دقيقة`);
      if (data.location) {
        bits.push(data.location.verified
          ? `الموقع اتأكّد ✅${data.location.label ? ` (${data.location.label})` : ''}`
          : `⚠️ موقع غير مؤكد — ${data.location.reasonAr}`);
      }
      toast({ title: 'تم ✅', description: bits.join(' · ') });
    } catch (e) {
      toast({ variant: 'destructive', title: 'حصل خطأ', description: (e as Error)?.message || 'حاول تاني' });
    } finally {
      setLocating(false);
      setBusy(null);
    }
  };

  const checkOut = async () => {
    setBusy('checkout');
    try {
      let location: GeoFix | null = null;
      if (requireLocation) {
        setLocating(true);
        location = (await getFix()).location;
        setLocating(false);
      }
      const res = await apiFetch('/api/attendance/check-out', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean; message?: string; error?: string;
        workedLabel?: string; earlyLeaveLabel?: string | null;
      };
      if (!res.ok) {
        toast({ variant: 'destructive', title: 'الانصراف ماتسجّلش', description: data.message || data.error || 'حاول تاني' });
        return;
      }
      toast({
        title: 'مع السلامة 👋',
        description: data.earlyLeaveLabel
          ? `اشتغلت ${data.workedLabel} — ⚠️ انصراف بدري بـ${data.earlyLeaveLabel}`
          : `اشتغلت ${data.workedLabel}`,
      });
    } catch (e) {
      toast({ variant: 'destructive', title: 'حصل خطأ', description: (e as Error)?.message || 'حاول تاني' });
    } finally {
      setLocating(false);
      setBusy(null);
    }
  };

  return (
    <Card className="border-emerald-200 dark:border-emerald-900/50">
      <CardContent className="p-4">
        <div className="flex items-center gap-2 mb-3">
          <CalendarClock className="h-5 w-5 text-emerald-600" />
          <div className="min-w-0">
            <h3 className="font-semibold leading-tight">تسجيل حضور النهاردة</h3>
            {isResolved ? (
              <p className="text-xs text-emerald-600 flex items-center gap-1 flex-wrap">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> {STATUS_LABEL[current!]}
                {checkInMs ? ` · ${formatBusinessTime(checkInMs)}` : ''}
                {checkedOut ? ` · انصراف ${formatBusinessTime(today?.checkOutAtMs)}` : ' — تقدر تغيّره لو عايز'}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">اختار مكانك النهاردة</p>
            )}
            {current === 'present_online' && (
              <p className={`text-xs flex items-center gap-1 mt-0.5 ${today?.locationVerified ? 'text-emerald-600' : 'text-amber-600'}`}>
                {today?.locationVerified
                  ? <><MapPin className="h-3.5 w-3.5" /> الموقع اتأكّد</>
                  : <><MapPinOff className="h-3.5 w-3.5" /> الموقع مش مؤكد — الإدارة هتراجعه</>}
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {OPTIONS.map((o) => {
            const active = current === o.status;
            const Icon = o.icon;
            return (
              <Button
                key={o.status}
                type="button"
                variant={active ? 'default' : 'outline'}
                disabled={busy !== null}
                onClick={() => submit(o.status)}
                className="h-auto py-2.5 flex-col gap-1"
              >
                {busy === o.status ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
                <span className="text-xs">{o.label}</span>
              </Button>
            );
          })}
        </div>

        {/* الانصراف بيظهر بس بعد حضور فعلي — من غير حضور مالوش أي معنى، والسيرفر برضه بيرفضه. */}
        {isPresent && !checkedOut && (
          <Button
            type="button"
            variant="secondary"
            disabled={busy !== null}
            onClick={checkOut}
            className="w-full mt-2 gap-2"
          >
            {busy === 'checkout' ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
            تسجيل الانصراف
          </Button>
        )}

        {locating && (
          <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
            <Loader2 className="h-3 w-3 animate-spin" /> بنحدّد موقعك… يرجى السماح بالوصول للموقع لتسجيل الحضور من البيت.
          </p>
        )}

        <div className="flex flex-wrap gap-1 mt-2 pt-2 border-t">
          <LeaveRequestDialog kind="leave" open={leaveOpen} onOpenChange={setLeaveOpen} />
          <LeaveRequestDialog kind="appeal" />
        </div>
      </CardContent>
    </Card>
  );
}
