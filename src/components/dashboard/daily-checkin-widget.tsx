'use client';

// Daily office/home check-in widget shown on the dashboard home for tracked staff.
// Writes via the secure /api/attendance/check-in route (Admin SDK); reads today's own
// doc live (employee_attendance is client-readable by staff) to show the current status.
import { useState } from 'react';
import { doc, type DocumentReference } from 'firebase/firestore';
import { useFirestore, useDoc } from '@/firebase';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { businessYmd, formatBusinessTime } from '@/lib/tz';
import { Building2, Home, Plane, AlertTriangle, Loader2, CheckCircle2, CalendarClock, type LucideIcon } from 'lucide-react';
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

interface TodayDoc {
  status?: string;
  checkInAt?: { toMillis?: () => number };
}

export function DailyCheckinWidget({ user }: { user: User }) {
  const firestore = useFirestore();
  const { toast } = useToast();
  const [busy, setBusy] = useState<CheckinStatus | null>(null);

  const ymd = businessYmd();
  const ref = firestore ? (doc(firestore, 'employee_attendance', `${ymd}_${user.uid}`) as DocumentReference<TodayDoc>) : null;
  const { data: today } = useDoc<TodayDoc>(ref);

  const current = today?.status;
  const isResolved = !!current && OPTIONS.some((o) => o.status === current);
  const checkInMs = today?.checkInAt?.toMillis?.();

  const submit = async (status: CheckinStatus) => {
    setBusy(status);
    try {
      const res = await apiFetch('/api/attendance/check-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; rejected?: boolean; late?: boolean; lateMinutes?: number };
      if (res.status === 409 && data.rejected) {
        toast({ variant: 'destructive', title: 'الحضور اتقفل', description: 'اتأخرت أكتر من ساعتين عن ميعادك — كلّم الإدارة عشان يتسجّل.' });
        return;
      }
      if (!res.ok) throw new Error(data?.error || 'failed');
      toast({
        title: 'تم ✅',
        description: data.late ? `اتسجّل: ${STATUS_LABEL[status]} (متأخر ${data.lateMinutes} دقيقة)` : `اتسجّل: ${STATUS_LABEL[status]}`,
      });
    } catch (e) {
      toast({ variant: 'destructive', title: 'حصل خطأ', description: (e as Error)?.message || 'حاول تاني' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="border-emerald-200 dark:border-emerald-900/50">
      <CardContent className="p-4">
        <div className="flex items-center gap-2 mb-3">
          <CalendarClock className="h-5 w-5 text-emerald-600" />
          <div>
            <h3 className="font-semibold leading-tight">تسجيل حضور النهاردة</h3>
            {isResolved ? (
              <p className="text-xs text-emerald-600 flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5" /> {STATUS_LABEL[current!]}
                {checkInMs ? ` · ${formatBusinessTime(checkInMs)}` : ''} — تقدر تغيّره لو عايز
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">اختار مكانك النهاردة</p>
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
      </CardContent>
    </Card>
  );
}
