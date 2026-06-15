// Admin override for a day's attendance status. Because attendance is
// reconstructed from work events (no biometric clock-in), a logging outage can
// look like absence — managers correct it here. Stored in the day's snapshot
// override map; the roster itself is never mutated.
import { NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { setOverride, type AttendanceOverride } from '@/lib/attendance-snapshot';
import type { AttendanceStatus } from '@/lib/attendance-daily';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const OVERRIDE_ROLES = new Set(['admin', 'moderator_manager', 'team_leader']);
const VALID_STATUS = new Set<AttendanceStatus>(['present', 'partial', 'absent', 'off']);
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function POST(request: Request) {
  const staff = await requireStaff(request);
  if (staff instanceof NextResponse) return staff;
  if (!OVERRIDE_ROLES.has(staff.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as { date?: string; uid?: string; status?: string; note?: string };
    const date = String(body.date || '');
    const uid = String(body.uid || '');
    const status = String(body.status || '');
    if (!YMD_RE.test(date) || !uid) {
      return NextResponse.json({ error: 'bad_input' }, { status: 400 });
    }

    if (status === 'clear') {
      await setOverride(date, uid, null);
      return NextResponse.json({ ok: true, cleared: true });
    }
    if (!VALID_STATUS.has(status as AttendanceStatus)) {
      return NextResponse.json({ error: 'bad_status' }, { status: 400 });
    }

    const override: AttendanceOverride = {
      status: status as AttendanceStatus,
      note: typeof body.note === 'string' ? body.note.slice(0, 300) : undefined,
      byName: staff.name,
      atMs: Date.now(),
    };
    await setOverride(date, uid, override);
    return NextResponse.json({ ok: true, override });
  } catch (err) {
    console.error('[moderators/attendance/override] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
