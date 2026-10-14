import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { recordCheckinForUser } from '@/lib/attendance/employee-checkin';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
import { resolveEmployeeConfig } from '@/lib/attendance/employee-config';
import { extractCoordinates, officeRefusalMessage } from '@/lib/attendance/location-ref';
import { POST as requestLeave } from '../leave/route';
import { businessYmd } from '@/lib/tz';
import { LOCATION_REASON_AR } from '@/lib/attendance/settings-types';
import type { WeekSchedule } from '@/lib/shift-types';
import type { EmployeeConfigInput } from '@/lib/attendance/employee-config';

// POST /api/attendance/check-in — the logged-in employee records THEIR OWN daily check-in
// from the dashboard button. Identity comes from the verified token (op.uid), never the body.
// Writes employee_attendance via the Admin SDK (that collection is rules write:false).
//
// The body may carry a RAW GPS fix ({lat,lng,accuracy}). The verdict ("is this the office?")
// is computed server-side from the company's configured coordinates — the client never gets
// to assert it.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED = new Set(['present_offline', 'present_online', 'leave_planned', 'emergency']);

interface CheckInBody {
  status?: string;
  permissionDenied?: boolean;
  reason?: string;
  location?: { lat?: unknown; lng?: unknown; accuracy?: unknown } | null;
}

export async function POST(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op; // 401/403 from the guard

  const body = (await request.json().catch(() => ({}))) as CheckInBody;
  const status = String(body?.status || '');
  if (!ALLOWED.has(status)) {
    return NextResponse.json({ error: 'bad-status' }, { status: 400 });
  }

  if (status === 'leave_planned' || status === 'emergency') {
    const ymd = businessYmd();
    return requestLeave(new NextRequest(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify({ kind: 'leave', fromYmd: ymd, toYmd: ymd, reason: body.reason || (status === 'emergency' ? 'طلب إجازة طارئة' : 'طلب إجازة') }),
    }));
  }
  const userSnap = await getAdminDb().collection('users').doc(op.uid).get();
  const u = (userSnap.exists ? userSnap.data() : {}) as Record<string, unknown>;
  const settings = await getAttendanceSettings();
  const cfg = resolveEmployeeConfig({ ...(u as unknown as EmployeeConfigInput), uid: op.uid, role: op.role }, settings);
  if (!cfg.tracked) return NextResponse.json({ error: 'not-tracked' }, { status: 403 });

  const home = status === 'present_online';
  if (home && body.permissionDenied === true) {
    return NextResponse.json({ error: 'يرجى السماح بالوصول للموقع من إعدادات المتصفح ثم إعادة تسجيل الحضور.' }, { status: 403 });
  }
  const profile = (u as unknown as EmployeeConfigInput).attendanceProfile;
  const homeLocation = profile?.homeLocation ?? extractCoordinates(profile?.homeMapUrl || '');
  const res = await recordCheckinForUser({
    uid: op.uid,
    name: (u.name as string) || op.name,
    role: op.role,
    status: status as 'present_offline' | 'present_online' | 'leave_planned' | 'emergency',
    expectedMode: cfg.expectedMode,
    source: 'dashboard',
    shiftSchedule: u.shiftSchedule as WeekSchedule | undefined,
    weeklyOffDays: cfg.weeklyOffDays,
    requireLocation: home,
    homeLocation,
    // الأماكن المسموح بيها للموظف ده تحديداً. الشيفت المسائي من البيت وبيت كل
    // مودريتور مكان مختلف — من غير التقييد ده كان أي حد يعدّي من بيت زميله.
    allowedLocationIds: cfg.allowedLocationIds,
    // البيت والمكتب الاتنين محتاجين الإحداثيات الخام دلوقتي — المكتب لازم يتأكّد إنه في المكتب.
    location: parseFix(body.location),
  });

  if (res.notAtOffice) {
    return NextResponse.json({
      ok: false, error: 'not-at-office',
      message: officeRefusalMessage(res.notAtOffice, body.permissionDenied === true, 'الحضور'),
    }, { status: 409 });
  }

  // Past the cutoff → the check-in is closed (stays absent, needs a manager override).
  if (res.rejected) {
    return NextResponse.json({ ok: false, rejected: true, error: 'closed' }, { status: 409 });
  }
  return NextResponse.json({
    ok: true,
    status: res.status,
    late: res.late,
    lateMinutes: res.lateMinutes,
    // The employee sees the location outcome immediately — an unverified office day that
    // silently reaches the manager as a flag would look like an accusation out of nowhere.
    location: res.location
      ? {
          verified: res.location.verified,
          reason: res.location.reason,
          reasonAr: LOCATION_REASON_AR[res.location.reason],
          distanceMeters: res.location.distanceMeters,
          label: res.location.locationLabel,
        }
      : null,
  });
}

/** يقبل الإحداثيات الخام بس — أي حكم على «ده المكتب ولا لأ» بيتاخد في السيرفر. */
function parseFix(raw: CheckInBody['location']): { lat: number; lng: number; accuracy: number | null } | null {
  if (!raw) return null;
  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const acc = raw.accuracy == null ? NaN : Number(raw.accuracy);
  return { lat, lng, accuracy: Number.isFinite(acc) ? acc : null };
}
