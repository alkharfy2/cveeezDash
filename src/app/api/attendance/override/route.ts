import { NextRequest, NextResponse } from 'next/server';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd } from '@/lib/tz';

// POST /api/attendance/override — a manager/admin sets an employee's attendance status for a
// day (e.g. accept a check-in that was closed past the cutoff, or fix a wrong status).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MANAGER_ROLES = new Set(['admin', 'team_leader', 'moderator_manager', 'designer_manager']);
const ALLOWED = new Set(['present_offline', 'present_online', 'leave_planned', 'emergency', 'absent']);

export async function POST(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  if (!MANAGER_ROLES.has(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = (await request.json().catch(() => ({}))) as { uid?: string; ymd?: string; status?: string };
  const uid = String(body.uid || '');
  const ymd = String(body.ymd || businessYmd());
  const status = String(body.status || '');
  if (!uid || !ALLOWED.has(status) || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return NextResponse.json({ error: 'bad-input' }, { status: 400 });
  }

  const db = getAdminDb();
  const ref = db.collection('employee_attendance').doc(`${ymd}_${uid}`);
  const now = Timestamp.now();
  const base: Record<string, unknown> = {
    uid,
    ymd,
    status,
    source: 'manager_override',
    overrideBy: op.name || op.uid,
    updatedAt: now,
    history: FieldValue.arrayUnion({ at: now, intent: 'manager_override', status, text: op.name || op.uid }),
  };
  if (status === 'absent') {
    Object.assign(base, {
      markedAbsentAt: now,
      checkInAt: FieldValue.delete(),
      late: FieldValue.delete(),
      lateMinutes: FieldValue.delete(),
    });
  } else {
    Object.assign(base, {
      markedAbsentAt: FieldValue.delete(),
      markedAbsentAtMs: FieldValue.delete(),
      checkInAt: now,
      late: false,
      lateMinutes: FieldValue.delete(),
    });
  }
  await ref.set(base, { merge: true });

  return NextResponse.json({ ok: true });
}
