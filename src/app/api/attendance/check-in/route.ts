import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { recordCheckinForUser } from '@/lib/attendance/employee-checkin';
import type { WeekSchedule } from '@/lib/shift-types';

// POST /api/attendance/check-in — the logged-in employee records THEIR OWN daily check-in
// from the dashboard button. Identity comes from the verified token (op.uid), never the body.
// Writes employee_attendance via the Admin SDK (that collection is rules write:false).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED = new Set(['present_offline', 'present_online', 'leave_planned', 'emergency']);

export async function POST(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op; // 401/403 from the guard

  const body = (await request.json().catch(() => ({}))) as { status?: string };
  const status = String(body?.status || '');
  if (!ALLOWED.has(status)) {
    return NextResponse.json({ error: 'bad-status' }, { status: 400 });
  }

  // Gate on tracking + read the expected mode (same logic as loadStaff).
  const userSnap = await getAdminDb().collection('users').doc(op.uid).get();
  const u = (userSnap.exists ? userSnap.data() : {}) as Record<string, unknown>;
  const ap = u.attendanceProfile as { mode?: string; track?: boolean } | undefined;
  const autoTrack = op.role === 'moderator' || op.role === 'designer';
  const tracked = ap?.track === false ? false : ap?.track === true ? true : autoTrack;
  if (!tracked) return NextResponse.json({ error: 'not-tracked' }, { status: 403 });
  const expectedMode: 'office' | 'remote' = ap?.mode === 'remote' ? 'remote' : 'office';

  const res = await recordCheckinForUser({
    uid: op.uid,
    name: (u.name as string) || op.name,
    role: op.role,
    status: status as 'present_offline' | 'present_online' | 'leave_planned' | 'emergency',
    expectedMode,
    source: 'dashboard',
    shiftSchedule: u.shiftSchedule as WeekSchedule | undefined,
  });

  // Past the cutoff → the check-in is closed (stays absent, needs a manager override).
  if (res.rejected) {
    return NextResponse.json({ ok: false, rejected: true, error: 'closed' }, { status: 409 });
  }
  return NextResponse.json({ ok: true, status: res.status, late: res.late, lateMinutes: res.lateMinutes });
}
