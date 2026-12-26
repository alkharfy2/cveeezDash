import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { readChatConfig, saveChatConfig } from '@/lib/sanad/funnel/chat-config';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';

function failure() {
  sanadLog.error('chat:admin', 'request failed');
  return NextResponse.json({ error: 'chat_failed' }, { status: 500 });
}

/** The share of new customers on the guided chat (#171), and the switch of the reading (#176). */
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    return NextResponse.json({ config: await readChatConfig(getAdminDb()) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return failure(); }
}

export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const input = await request.json().catch(() => null);
  try {
    const result = await saveChatConfig(getAdminDb(), input, { by: op.uid, nowMs: Date.now() });
    return result.ok ? NextResponse.json({ config: result.config }) : NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  } catch { return failure(); }
}
