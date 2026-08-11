import { NextRequest, NextResponse } from 'next/server';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd } from '@/lib/tz';
import { ATTENDANCE_MANAGER_ROLES } from '@/lib/attendance/settings-types';

// POST /api/attendance/override — a manager/admin sets an employee's attendance status for a
// day (e.g. accept a check-in that was closed past the cutoff, or fix a wrong status).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED = new Set(['present_offline', 'present_online', 'leave_planned', 'emergency', 'absent']);

export async function POST(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  if (!ATTENDANCE_MANAGER_ROLES.has(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = (await request.json().catch(() => ({}))) as {
    uid?: string; ymd?: string; status?: string;
    excused?: boolean; note?: string;
    lateMinutes?: number; earlyLeaveMinutes?: number;
  };
  const uid = String(body.uid || '');
  const ymd = String(body.ymd || businessYmd());
  const status = String(body.status || '');
  if (!uid || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return NextResponse.json({ error: 'bad-input' }, { status: 400 });
  }

  const db = getAdminDb();

  // ── «معذور» ────────────────────────────────────────────────────────────────
  // زر منفصل عن تغيير الحالة عن قصد: المدير عايز يشيل الخصم **من غير** ما يزوّر
  // السجل ويقول إنها كانت حاضرة. اليوم بيفضل غياب/تأخير في التاريخ، بس بصفر خصم
  // وبيخرج من عدّاد تكرار الغياب.
  if (body.excused !== undefined && !status) {
    const now = Timestamp.now();
    await db.collection('employee_attendance').doc(`${ymd}_${uid}`).set(
      {
        uid,
        ymd,
        excused: body.excused === true,
        excusedBy: body.excused === true ? (op.name || op.uid) : FieldValue.delete(),
        excusedNote: body.excused === true ? String(body.note || '').slice(0, 300) : FieldValue.delete(),
        excusedAt: body.excused === true ? now : FieldValue.delete(),
        updatedAt: now,
        history: FieldValue.arrayUnion({
          at: now,
          intent: body.excused === true ? 'manager_excuse' : 'manager_unexcuse',
          status: 'excused',
          text: String(body.note || op.name || op.uid).slice(0, 200),
        }),
      },
      { merge: true },
    );
    return NextResponse.json({ ok: true, excused: body.excused === true });
  }

  // ── تصحيح دقايق التأخير / الانصراف البدري يدويًا ──────────────────────────
  if (!status && (body.lateMinutes !== undefined || body.earlyLeaveMinutes !== undefined)) {
    const now = Timestamp.now();
    const patch: Record<string, unknown> = { uid, ymd, updatedAt: now };
    if (body.lateMinutes !== undefined) {
      const v = Math.max(0, Math.round(Number(body.lateMinutes) || 0));
      patch.lateMinutes = v;
      patch.late = v > 0;
    }
    if (body.earlyLeaveMinutes !== undefined) {
      patch.earlyLeaveMinutes = Math.max(0, Math.round(Number(body.earlyLeaveMinutes) || 0));
    }
    patch.history = FieldValue.arrayUnion({ at: now, intent: 'manager_adjust_minutes', status: 'adjusted', text: op.name || op.uid });
    await db.collection('employee_attendance').doc(`${ymd}_${uid}`).set(patch, { merge: true });
    return NextResponse.json({ ok: true });
  }

  if (!ALLOWED.has(status)) {
    return NextResponse.json({ error: 'bad-input' }, { status: 400 });
  }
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
  // دقايق التأخير/الانصراف البدري بتتمسح في الحالتين: المدير لما يصحّح اليوم يدوي
  // بيقصد يمسح الخصم كمان. سيبها كانت هتخلّي يوم اتعدّل لـ«حاضر» يفضل بخصم تأخير
  // من التسجيل القديم — أسوأ نوع خطأ، لأنه بيبان صح في الشاشة وغلط في المرتب.
  if (status === 'absent') {
    Object.assign(base, {
      markedAbsentAt: now,
      checkInAt: FieldValue.delete(),
      late: FieldValue.delete(),
      lateMinutes: FieldValue.delete(),
      earlyLeaveMinutes: FieldValue.delete(),
    });
  } else {
    Object.assign(base, {
      markedAbsentAt: FieldValue.delete(),
      markedAbsentAtMs: FieldValue.delete(),
      checkInAt: now,
      late: false,
      lateMinutes: FieldValue.delete(),
      earlyLeaveMinutes: FieldValue.delete(),
    });
  }
  await ref.set(base, { merge: true });

  return NextResponse.json({ ok: true });
}
