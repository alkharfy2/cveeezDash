import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd } from '@/lib/tz';
import { dailyAdminView, validDailyDay } from '@/lib/sanad/daily/admin';
import { DAILY_SWITCHES, saveDailyConfig, type DailySwitch } from '@/lib/sanad/daily/config';
import { sanadLog } from '@/lib/sanad/redact';
import { decideInboxSuppression } from '@/lib/sanad/daily/bounce';

export const dynamic = 'force-dynamic';
function failure() {
  sanadLog.error('daily:admin', 'request failed');
  return NextResponse.json({ error: 'daily_failed' }, { status: 500 });
}
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const ymd = request.nextUrl.searchParams.get('ymd') ?? businessYmd(Date.now());
  if (!validDailyDay(ymd)) return NextResponse.json({ error: 'invalid_day' }, { status: 400 });
  try { return NextResponse.json(await dailyAdminView(getAdminDb(), ymd), { headers: { 'Cache-Control': 'no-store' } }); }
  catch { return failure(); }
}
export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  if (body && typeof body === 'object' && !Array.isArray(body) && ['confirm', 'release'].includes(body.action)) {
    if (Object.keys(body).some(k => !['action', 'suppressionId'].includes(k))
      || typeof body.suppressionId !== 'string' || !/^(test__)?[a-f0-9]{32}$/.test(body.suppressionId))
      return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    try {
      const found = await decideInboxSuppression(getAdminDb(), body.suppressionId, body.action, { by: op.uid, nowMs: Date.now() });
      return NextResponse.json(found ? { status: 'ok' } : { error: 'not_found' }, { status: found ? 200 : 404 });
    } catch { return failure(); }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['switch', 'value'].includes(k))
    || !DAILY_SWITCHES.includes(body.switch) || typeof body.value !== 'boolean') return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  try {
    const result = await saveDailyConfig(getAdminDb(), { [body.switch]: body.value },
      { by: op.uid, nowMs: Date.now(), onlySwitch: body.switch as DailySwitch });
    if (!result.ok) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    return NextResponse.json({ status: 'ok' });
  } catch { return failure(); }
}
