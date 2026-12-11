import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { readTelegramConfig, saveTelegramConfig } from '@/lib/sanad/sources/telegram-config';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';

function failure() {
  sanadLog.error('telegram:admin', 'Request failed');
  return NextResponse.json({ error: 'telegram_failed' }, { status: 500 });
}

export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const { getAdminDb } = await import('@/lib/firebase-admin');
    const db = getAdminDb();
    const [config, run] = await Promise.all([readTelegramConfig(db), db.doc('sanad_config/collection_last_run').get()]);
    const lastRun = run.data();
    return NextResponse.json({ ok: true, config, lastRun: lastRun ? {
      atMs: lastRun.atMs, perChannel: lastRun.telegram?.perChannel ?? [], error: lastRun.telegram?.error ?? null,
    } : null }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return failure(); }
}

export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const input = await request.json().catch(() => null);
  try {
    const { getAdminDb } = await import('@/lib/firebase-admin');
    const result = await saveTelegramConfig(getAdminDb(), input, { by: op.uid, nowMs: Date.now() });
    return NextResponse.json(result.ok ? result : { error: 'invalid_config', errors: result.errors }, { status: result.ok ? 200 : 400 });
  } catch { return failure(); }
}
