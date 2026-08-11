import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { recordCheckoutForUser } from '@/lib/attendance/employee-checkin';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
import { resolveEmployeeConfig, type EmployeeConfigInput } from '@/lib/attendance/employee-config';
import { formatMinutes } from '@/lib/attendance/deductions';
import type { WeekSchedule } from '@/lib/shift-types';

// POST /api/attendance/check-out — الموظف بيسجّل انصرافه بنفسه من الداش بورد.
// الهوية من التوكن المتحقَّق منه، وحساب «انصراف بدري» بيتم في السيرفر مقابل نهاية شيفته.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface CheckOutBody {
  location?: { lat?: unknown; lng?: unknown; accuracy?: unknown } | null;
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
    location: parseFix(body.location),
  });

  if (!res.ok) {
    const messages: Record<string, string> = {
      'not-checked-in': 'مسجّلتش حضور النهاردة، فمفيش انصراف نسجّله.',
      'already-checked-out': 'إنت سجّلت انصرافك بالفعل النهاردة.',
    };
    return NextResponse.json({ ok: false, error: res.error, message: messages[res.error] }, { status: 409 });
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
  const acc = Number(raw.accuracy);
  return { lat, lng, accuracy: Number.isFinite(acc) ? acc : null };
}
