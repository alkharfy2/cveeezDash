import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { recordAudit } from '@/lib/audit/audit-log';
import { clearAttendanceSessionCache } from '@/lib/attendance/resolve-session';
import { wahaSessionApi } from '@/lib/gateway/waha-client';
export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });
  const snap = await getAdminDb().collection('settings').doc('notifications').get();
  return NextResponse.json({ staffLineSession: snap.data()?.staffLineSession ?? null });
}
export async function PUT(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (!body || !(body.staffLineSession === null || (typeof body.staffLineSession === 'string' && body.staffLineSession.trim() && body.staffLineSession.length <= 200))) return NextResponse.json({ error: 'invalid session' }, { status: 400 });
  if (body.staffLineSession !== null) {
    const res = await wahaSessionApi('GET', '/api/sessions');
    if (!res.ok) return NextResponse.json({ error: 'waha unreachable' }, { status: 502 });
    if (!Array.isArray(res.data) || !res.data.some((s: { name: string }) => s.name === body.staffLineSession)) return NextResponse.json({ error: 'session not found' }, { status: 400 });
  }
  const ref = getAdminDb().collection('settings').doc('notifications');
  const prev = await ref.get();
  await ref.set({ staffLineSession: body.staffLineSession, updatedAt: Timestamp.now(), updatedBy: op.uid }, { merge: true });
  clearAttendanceSessionCache();
  await recordAudit({ action: 'settings.notifications', actorUid: op.uid, actorName: op.name, target: { collection: 'settings', id: 'notifications' }, before: { staffLineSession: prev.data()?.staffLineSession ?? null }, after: { staffLineSession: body.staffLineSession } });
  return NextResponse.json({ ok: true });
}
