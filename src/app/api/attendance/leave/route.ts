import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd, businessYmdRange } from '@/lib/tz';
import { sendPushToUsers } from '@/lib/push-fcm';
import { ATTENDANCE_MANAGER_ROLES } from '@/lib/attendance/settings-types';

// طلبات الإجازة والتظلّم.
//   POST /api/attendance/leave        → الموظف يقدّم طلب (إجازة لفترة، أو تظلّم على يوم)
//   GET  /api/attendance/leave        → الموظف يشوف طلباته؛ المدير يشوف الكل (?status=pending)
//
// القرار في /api/attendance/leave/decide. الفكرة إن الموظف يقدر يطلب من غير ما يكلّم
// حد، والمدير يوافق بضغطة — ده اللي بيوفّر المكالمات آخر الشهر (قرار المالك).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const LEAVE_COLLECTION = 'leave_requests';
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
/** أقصى مدى لطلب إجازة واحد — طلب بسنتين غالبًا غلطة إدخال مش نية. */
const MAX_RANGE_DAYS = 60;

interface Body {
  kind?: 'leave' | 'appeal';
  fromYmd?: string;
  toYmd?: string;
  reason?: string;
}

export async function POST(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;

  const body = (await request.json().catch(() => ({}))) as Body;
  const kind = body.kind === 'appeal' ? 'appeal' : 'leave';
  const fromYmd = String(body.fromYmd || '');
  // التظلّم دايمًا على يوم واحد — نطاق التظلّم مالوش معنى.
  const toYmd = kind === 'appeal' ? fromYmd : String(body.toYmd || fromYmd);
  const reason = String(body.reason || '').slice(0, 500).trim();

  if (!YMD_RE.test(fromYmd) || !YMD_RE.test(toYmd) || toYmd < fromYmd) {
    return NextResponse.json({ error: 'bad-dates' }, { status: 400 });
  }
  const days = businessYmdRange(fromYmd, toYmd);
  if (days.length === 0 || days.length > MAX_RANGE_DAYS) {
    return NextResponse.json({ error: 'range-too-long' }, { status: 400 });
  }
  if (!reason) return NextResponse.json({ error: 'reason-required' }, { status: 400 });
  // التظلّم على يوم لسه ماجاش مالوش معنى — مفيش خصم يتظلّم منه.
  if (kind === 'appeal' && fromYmd > businessYmd()) {
    return NextResponse.json({ error: 'appeal-future-day' }, { status: 400 });
  }

  const db = getAdminDb();

  // منع التكرار: طلب معلّق على نفس النوع ونفس اليوم بيتحدّث بدل ما يتعمل تاني —
  // وإلا موظف بيضغط مرتين بيغرق المدير بنفس الطلب.
  const dupe = await db.collection(LEAVE_COLLECTION)
    .where('userId', '==', op.uid)
    .where('status', '==', 'pending')
    .get();
  const existing = dupe.docs.find((d) => {
    const x = d.data() as { kind?: string; fromYmd?: string; toYmd?: string };
    return x.kind === kind && x.fromYmd === fromYmd && x.toYmd === toYmd;
  });

  const payload = {
    userId: op.uid,
    requestedBy: op.uid,
    requestedAt: Date.now(),
    userName: op.name || op.uid,
    role: op.role,
    kind,
    fromYmd,
    toYmd,
    dayCount: days.length,
    reason,
    status: 'pending' as const,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  };

  const ref = existing ? existing.ref : db.collection(LEAVE_COLLECTION).doc();
  await ref.set(payload, { merge: true });

  await sendPushToUsers({
    userIds: [],
    includeAdmins: true,
    title: kind === 'appeal' ? '📩 تظلّم جديد' : '📩 طلب إجازة جديد',
    body: `${payload.userName}: ${kind === 'appeal' ? `يوم ${fromYmd}` : `${fromYmd} → ${toYmd}`} — ${reason.slice(0, 80)}`,
    event: 'employee_absent',
    link: '/dashboard/attendance/requests',
  }).catch(() => { /* الإشعار مش شرط لنجاح الطلب */ });

  return NextResponse.json({ ok: true, id: ref.id, updated: !!existing });
}

export async function GET(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;

  const isManager = ATTENDANCE_MANAGER_ROLES.has(op.role);
  const status = new URL(request.url).searchParams.get('status');
  const db = getAdminDb();

  // الموظف يشوف طلباته هو بس — الهوية من التوكن مش من بارامتر.
  let q = isManager
    ? db.collection(LEAVE_COLLECTION).orderBy('createdAt', 'desc').limit(200)
    : db.collection(LEAVE_COLLECTION).where('userId', '==', op.uid).limit(100);

  if (isManager && status && ['pending', 'approved', 'rejected'].includes(status)) {
    q = db.collection(LEAVE_COLLECTION).where('status', '==', status).limit(200);
  }

  const snap = await q.get();
  const rows = snap.docs.map((d) => {
    const x = d.data() as Record<string, unknown>;
    return {
      id: d.id,
      userId: x.userId,
      userName: x.userName,
      kind: x.kind,
      fromYmd: x.fromYmd,
      toYmd: x.toYmd,
      dayCount: x.dayCount,
      reason: x.reason,
      status: x.status,
      decisionNote: x.decisionNote ?? null,
      decidedByName: x.decidedByName ?? null,
      createdAtMs: (x.createdAt as Timestamp | undefined)?.toMillis?.() ?? 0,
    };
  });
  // الترتيب في الذاكرة للفرع اللي بيفلتر بالحالة — عشان ما نطلبش فهرس مركّب
  // (status + createdAt) لازم المالك ينشره بإيده.
  rows.sort((a, b) => b.createdAtMs - a.createdAtMs);

  return NextResponse.json({ ok: true, isManager, rows });
}
