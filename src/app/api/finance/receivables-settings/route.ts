import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { recordAudit } from '@/lib/audit/audit-log';
import { getReceivablesSettings, clearReceivablesSettingsCache, getFrozenReceivablesTotal } from '@/lib/server/receivables-settings';
import { businessStartOfDayMsForYmd, businessYmd } from '@/lib/tz';
export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });
  const settings = await getReceivablesSettings();
  const frozenTotal = await getFrozenReceivablesTotal(settings.writeOffBefore, op.uid);
  return NextResponse.json({ writeOffBefore: settings.writeOffBefore.toDate().toISOString(), monthlyClose: settings.monthlyClose, frozenTotal });
}
export async function PUT(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body.writeOffBefore !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.writeOffBefore) || typeof body.monthlyClose !== 'boolean') return NextResponse.json({ error: 'invalid settings' }, { status: 400 });
  const ms = businessStartOfDayMsForYmd(body.writeOffBefore);
  if (!Number.isFinite(ms) || businessYmd(ms) !== body.writeOffBefore) return NextResponse.json({ error: 'invalid date' }, { status: 400 });
  const before = await getReceivablesSettings();
  const writeOffBefore = Timestamp.fromMillis(ms);
  const frozenTotal = await getFrozenReceivablesTotal(writeOffBefore, op.uid);
  await getAdminDb().collection('settings').doc('receivables').set({ writeOffBefore, monthlyClose: body.monthlyClose, updatedAt: Timestamp.now(), updatedBy: op.uid });
  clearReceivablesSettingsCache();
  await recordAudit({ action: 'settings.receivables', actorUid: op.uid, actorName: op.name, target: { collection: 'settings', id: 'receivables' }, before: { writeOffBefore: before.writeOffBefore.toDate().toISOString(), monthlyClose: before.monthlyClose }, after: { writeOffBefore: writeOffBefore.toDate().toISOString(), monthlyClose: body.monthlyClose } });
  return NextResponse.json({ writeOffBefore: writeOffBefore.toDate().toISOString(), monthlyClose: body.monthlyClose, frozenTotal });
}
