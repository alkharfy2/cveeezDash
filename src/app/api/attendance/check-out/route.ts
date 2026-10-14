import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { recordCheckoutForUser } from '@/lib/attendance/employee-checkin';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
import { resolveEmployeeConfig, type EmployeeConfigInput } from '@/lib/attendance/employee-config';
import { formatMinutes } from '@/lib/attendance/deductions';
import { formatBusinessTime } from '@/lib/tz';
import type { WeekSchedule } from '@/lib/shift-types';

// POST /api/attendance/check-out — الموظف بيسجّل انصرافه بنفسه من الداش بورد.
// الهوية من التوكن المتحقَّق منه، وحساب «انصراف بدري» بيتم في السيرفر مقابل نهاية شيفته.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface CheckOutBody {
  location?: { lat?: unknown; lng?: unknown; accuracy?: unknown } | null;
  permissionDenied?: boolean;
}

export async function POST(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;

  const body = (await request.json().catch(() => ({}))) as CheckOutBody;

  const userSnap = await getAdminDb().collection('users').doc(op.uid).get();
  const u = (userSnap.exists ? userSnap.data() : {}) as Record<string, unknown>;
  const settings = await getAttendanceSettings();
  const cfg = resolveEmployeeConfig({ ...(u as unknown as EmployeeConfigInput), uid: op.uid, role: op.role }, settings);
  if (!cfg.tracked) return NextResponse.json({ error: 'not-tracked' }, { status: 403 });

  const res = await recordCheckoutForUser({
    uid: op.uid,
    name: (u.name as string) || op.name,
    role: op.role,
    source: 'dashboard',
    shiftSchedule: u.shiftSchedule as WeekSchedule | undefined,
    weeklyOffDays: cfg.weeklyOffDays,
    allowedLocationIds: cfg.allowedLocationIds,
    location: parseFix(body.location),
  });

  if (!res.ok) {
    let message: string;
    if (res.error === 'checkout-closed') {
      message = `ميعاد تسجيل الانصراف خلص الساعة ${formatBusinessTime(res.checkoutUntilMs)} — اليوم هيتقفل تلقائي على نهاية الشيفت.`;
    } else if (res.error === 'not-at-office') {
      const v = res.location;
      message = v.reason === 'no-fix'
        ? (body.permissionDenied
          ? 'لازم تسمح للمتصفح بالوصول للموقع عشان تسجّل الانصراف من المكتب.'
          : 'الجهاز ما حدّدش موقعك. شغّل الموقع وجرّب تاني، أو سجّل من موبايلك وانت في المكتب.')
        : v.reason === 'poor-accuracy'
          ? 'دقة تحديد الموقع ضعيفة. جرّب تاني بعد شوية أو سجّل من موبايلك وانت في المكتب.'
          : `لازم تكون في المكتب عشان تسجّل الانصراف — موقعك دلوقتي على بعد ${v.distanceMeters ?? '؟'} متر من المكتب.`;
    } else {
      message = res.error === 'not-checked-in'
        ? 'مسجّلتش حضور النهاردة، فمفيش انصراف نسجّله.'
        : 'إنت سجّلت انصرافك بالفعل النهاردة.';
    }
    return NextResponse.json({ ok: false, error: res.error, message }, { status: 409 });
  }

  return NextResponse.json({
    ok: true,
    earlyLeaveMinutes: res.earlyLeaveMinutes,
    workedMinutes: res.workedMinutes,
    workedLabel: formatMinutes(res.workedMinutes),
    earlyLeaveLabel: res.earlyLeaveMinutes > 0 ? formatMinutes(res.earlyLeaveMinutes) : null,
  });
}

function parseFix(raw: CheckOutBody['location']): { lat: number; lng: number; accuracy: number | null } | null {
  if (!raw) return null;
  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  // null مش صفر: Number(null) = 0 كانت هتتقري «دقة مثالية» في حكم المكتب.
  const acc = raw.accuracy == null ? NaN : Number(raw.accuracy);
  return { lat, lng, accuracy: Number.isFinite(acc) ? acc : null };
}
