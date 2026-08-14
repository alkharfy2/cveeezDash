import { NextRequest, NextResponse } from 'next/server';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmdRange } from '@/lib/tz';
import { sendPushToUsers } from '@/lib/push-fcm';
import { ATTENDANCE_MANAGER_ROLES } from '@/lib/attendance/settings-types';
import { ATTENDANCE_COLLECTION } from '@/lib/attendance/employee-checkin';

// POST /api/attendance/leave/decide — المدير يوافق أو يرفض طلب إجازة/تظلّم.
//
// الموافقة بتتنفّذ فعلاً على أيام الحضور:
//   • إجازة  → كل يوم في الفترة بيتسجّل `leave_planned` (مفيش غياب ولا خصم).
//   • تظلّم  → اليوم بياخد `excused: true` (بيفضل مسجّل غياب/تأخير في التاريخ،
//              بس بصفر خصم وخارج عدّاد تكرار الغياب) — نفس اللي بيعمله زر «معذور».
// من غير التنفيذ ده كانت الموافقة هتبقى كلام في مستند من غير أثر على المرتب.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const LEAVE_COLLECTION = 'leave_requests';
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export async function POST(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  if (!ATTENDANCE_MANAGER_ROLES.has(op.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    id?: string; decision?: string; note?: string;
  };
  const id = String(body.id || '');
  const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : null;
  if (!id || !ID_RE.test(id) || !decision) return NextResponse.json({ error: 'bad-input' }, { status: 400 });

  const db = getAdminDb();
  const ref = db.collection(LEAVE_COLLECTION).doc(id);
  const now = Timestamp.now();
  const note = String(body.note || '').slice(0, 300);

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false as const, code: 'not-found' as const };

    const req = snap.data() as {
      userId: string; userName?: string; kind: 'leave' | 'appeal';
      fromYmd: string; toYmd: string; status: string;
    };
    if (op.uid === req.userId) {
      return { ok: false as const, code: 'self-decision' as const };
    }
    if (req.status !== 'pending') {
      return { ok: false as const, code: 'already-decided' as const, status: req.status };
    }

    if (decision === 'approved') {
      const days = businessYmdRange(req.fromYmd, req.toYmd);
      // القرار وأيام الحضور بيتكتبوا في transaction واحدة عشان السباق أو الخطأ مايسيبهمش مختلفين.
      for (const ymd of days) {
        const dayRef = db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${req.userId}`);
        if (req.kind === 'appeal') {
          tx.set(
            dayRef,
            {
              uid: req.userId, ymd,
              excused: true,
              excusedBy: op.name || op.uid,
              excusedNote: note || 'تظلّم مقبول',
              excusedAt: now,
              updatedAt: now,
              history: FieldValue.arrayUnion({ at: now, intent: 'appeal_approved', status: 'excused', text: op.name || op.uid }),
            },
            { merge: true },
          );
        } else {
          tx.set(
            dayRef,
            {
              uid: req.userId, ymd,
              status: 'leave_planned',
              source: 'leave_approved',
              overrideBy: op.name || op.uid,
              // اليوم بقى إجازة معتمدة، فأي خصم كان متسجّل عليه ملوش لازمة.
              markedAbsentAt: FieldValue.delete(),
              markedAbsentAtMs: FieldValue.delete(),
              late: false,
              lateMinutes: FieldValue.delete(),
              earlyLeaveMinutes: FieldValue.delete(),
              updatedAt: now,
              history: FieldValue.arrayUnion({ at: now, intent: 'leave_approved', status: 'leave_planned', text: op.name || op.uid }),
            },
            { merge: true },
          );
        }
      }
    }

    tx.set(
      ref,
      {
        status: decision,
        decidedBy: op.uid,
        decidedByName: op.name || op.uid,
        decidedAt: now,
        decisionNote: note || null,
        updatedAt: now,
      },
      { merge: true },
    );

    return { ok: true as const, req };
  });

  if (!result.ok) {
    if (result.code === 'not-found') {
      return NextResponse.json({ error: 'not-found' }, { status: 404 });
    }
    if (result.code === 'self-decision') {
      return NextResponse.json({ error: 'self-decision' }, { status: 403 });
    }
    return NextResponse.json({ error: 'already-decided', status: result.status }, { status: 409 });
  }

  const req = result.req;

  await sendPushToUsers({
    userIds: [req.userId],
    title: decision === 'approved' ? '✅ طلبك اتقبل' : '❌ طلبك اترفض',
    body: `${req.kind === 'appeal' ? 'تظلّم' : 'إجازة'} ${req.fromYmd}${req.toYmd !== req.fromYmd ? ` → ${req.toYmd}` : ''}${note ? ` — ${note}` : ''}`,
    event: 'employee_absent',
    link: '/dashboard/salary',
  }).catch(() => { /* الإشعار مش شرط لنجاح القرار */ });

  return NextResponse.json({ ok: true, status: decision });
}
