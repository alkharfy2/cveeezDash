import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { sanadLog } from '@/lib/sanad/redact';
import { safetyAdminView } from '@/lib/sanad/safety/admin';
import { KILL_REASONS, RUNTIME_SWITCHES, setCustomerKill, setRuntimeSwitch, type KillReason, type RuntimeSwitch } from '@/lib/sanad/safety/kill';

export const dynamic = 'force-dynamic';
/** Typed in the page before Sanad may leave dry mode (it still needs env SANAD_DRY_RUN=false and production). */
const LEAVE_DRY_CONFIRMATION = 'real-sends';

function failure() {
  sanadLog.error('safety:admin', 'request failed');
  return NextResponse.json({ error: 'safety_failed' }, { status: 500 });
}
export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try { return NextResponse.json(await safetyAdminView(getAdminDb()), { headers: { 'Cache-Control': 'no-store' } }); }
  catch { return failure(); }
}
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  const db = getAdminDb(), nowMs = Date.now();
  try {
    let result;
    if (body.action === 'runtime' && Object.keys(body).every(k => ['action', 'key', 'value', 'confirm'].includes(k))
      && RUNTIME_SWITCHES.includes(body.key as RuntimeSwitch) && typeof body.value === 'boolean') {
      if (body.key === 'dryRun' && body.value === false && body.confirm !== LEAVE_DRY_CONFIRMATION) {
        return NextResponse.json({ error: 'confirmation_required' }, { status: 400 });
      }
      result = await setRuntimeSwitch(db, { key: body.key as RuntimeSwitch, value: body.value, by: op.uid, nowMs });
    } else if (body.action === 'customer' && Object.keys(body).every(k => ['action', 'convId', 'killed', 'reason'].includes(k))
      && typeof body.convId === 'string' && typeof body.killed === 'boolean'
      && (body.killed === false || KILL_REASONS.includes(body.reason as KillReason))) {
      result = await setCustomerKill(db, { convId: body.convId, killed: body.killed,
        ...(body.killed ? { reason: body.reason as KillReason } : {}), by: op.uid, nowMs });
    } else return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.error === 'not_found' ? 404 : result.error === 'unchanged' ? 409 : 400 });
    return NextResponse.json({ status: 'ok' });
  } catch { return failure(); }
}
