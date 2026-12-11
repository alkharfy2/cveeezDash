import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { sanadLog } from '@/lib/sanad/redact';
import { safetyAdminView } from '@/lib/sanad/safety/admin';
import { dogfoodSummary, staffTesterSummary } from '@/lib/sanad/dogfood';
import { KILL_REASONS, RUNTIME_SWITCHES, setCustomerKill, setRuntimeSwitch } from '@/lib/sanad/safety/kill';

export const dynamic = 'force-dynamic';
/** Typed in the page before Sanad may leave dry mode (it still needs env SANAD_DRY_RUN=false and production). */
const LEAVE_DRY_CONFIRMATION = 'real-sends';
const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('runtime'), key: z.enum(RUNTIME_SWITCHES), value: z.boolean(),
    confirm: z.literal(LEAVE_DRY_CONFIRMATION).optional() }).strict(),
  z.object({ action: z.literal('customer'), convId: z.string(), killed: z.boolean(), reason: z.enum(KILL_REASONS).optional() }).strict(),
]);

function failure() {
  sanadLog.error('safety:admin', 'request failed');
  return NextResponse.json({ error: 'safety_failed' }, { status: 500 });
}
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    return NextResponse.json({ ...await safetyAdminView(getAdminDb()), dogfood: dogfoodSummary(), staffTesters: staffTesterSummary() },
      { headers: { 'Cache-Control': 'no-store' } });
  }
  catch { return failure(); }
}
export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  let input: unknown;
  try { input = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  const body = parsed.data;
  const db = getAdminDb(), nowMs = Date.now();
  try {
    let result;
    if (body.action === 'runtime') {
      if (body.key === 'dryRun' && body.value === false && body.confirm !== LEAVE_DRY_CONFIRMATION) {
        return NextResponse.json({ error: 'confirmation_required' }, { status: 400 });
      }
      result = await setRuntimeSwitch(db, { key: body.key, value: body.value, by: op.uid, nowMs });
    } else if (body.action === 'customer') {
      if (body.killed && body.reason === undefined) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
      result = await setCustomerKill(db, { convId: body.convId, killed: body.killed,
        ...(body.killed ? { reason: body.reason } : {}), by: op.uid, nowMs });
    } else return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.error === 'not_found' ? 404 : result.error === 'unchanged' ? 409 : 400 });
    return NextResponse.json({ status: 'ok' });
  } catch { return failure(); }
}
