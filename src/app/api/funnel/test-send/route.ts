/**
 * POST /api/funnel/test-send — send one funnel step to a phone number, live.
 *
 * A WhatsApp-shaped preview in the settings page is a drawing; only Meta can
 * tell you whether a list actually renders, whether a row title got truncated
 * on a real handset, or whether the message is rejected outright. This route
 * exists so the owner can see the real thing before enabling the funnel.
 *
 * Guard rails, because this sends a REAL message:
 *   - admin only
 *   - the target must be a staff member's own registered number (no arbitrary
 *     numbers — this must never become a way to message a customer off-book)
 *   - rate limited per admin
 *   - nothing is written to whatsapp_conversations: a test must not pollute the
 *     inbox, the funnel state or the reporting
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getFlow } from '@/lib/funnel/store';
import { DEFAULT_FLOW_ID } from '@/lib/funnel/default-flow';
import { startFlow, type OutboundMessage } from '@/lib/funnel/engine';
import { normalizePhoneNumberToE164 } from '@/lib/phone';

export const runtime = 'nodejs';
export const maxDuration = 30;

/** Per-admin cooldown — a test button is easy to lean on. */
const COOLDOWN_MS = 10_000;
const lastSendByAdmin = new Map<string, number>();

async function sendOne(to: string, msg: OutboundMessage): Promise<string> {
  const api = await import('@/lib/whatsapp-api');
  if (msg.kind === 'list') {
    return api.sendInteractiveList(to, msg.header, msg.body, msg.footer, msg.buttonText, msg.sections);
  }
  if (msg.kind === 'buttons') {
    return api.sendInteractiveButtons(to, msg.text, msg.buttons, msg.header, msg.footer);
  }
  return api.sendTextMessage(to, msg.text);
}

export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'الصفحة دي للأدمن فقط' }, { status: 403 });
  }

  const last = lastSendByAdmin.get(op.uid) || 0;
  if (Date.now() - last < COOLDOWN_MS) {
    return NextResponse.json({ error: 'استنى شوية قبل ما تبعت تاني' }, { status: 429 });
  }

  const body = await request.json().catch(() => null);
  const flowId = String((body as { id?: unknown })?.id || DEFAULT_FLOW_ID);
  const rawPhone = String((body as { phone?: unknown })?.phone || '').trim();

  const phone = normalizePhoneNumberToE164(rawPhone);
  if (!phone) {
    return NextResponse.json({ error: 'رقم غير صالح' }, { status: 400 });
  }

  // Only ever to a staff number. Without this the settings page becomes an
  // unlogged channel for messaging any customer, bypassing the inbox entirely.
  const digits = phone.replace(/\D/g, '');
  const staffSnap = await getAdminDb()
    .collection('users')
    .where('phone', 'in', [phone, digits, `+${digits}`])
    .limit(1)
    .get();
  if (staffSnap.empty) {
    return NextResponse.json(
      { error: 'الرقم ده مش مسجّل لموظف — الاختبار بيتبعت لأرقام الفريق فقط' },
      { status: 403 },
    );
  }
  const staffRole = staffSnap.docs[0].data()?.role;
  if (!staffRole) {
    return NextResponse.json({ error: 'الرقم ده مش مسجّل لموظف' }, { status: 403 });
  }

  const flow = await getFlow(flowId);
  if (!flow) return NextResponse.json({ error: 'الفلو مش موجود' }, { status: 404 });

  // Render from the engine, not a bespoke preview path, so what lands on the
  // handset is byte-identical to what a client would receive.
  const preview = startFlow(flow);
  if (!preview.outbound.length) {
    return NextResponse.json({ error: 'خطوة البداية مش بتبعت أي رسالة' }, { status: 400 });
  }

  lastSendByAdmin.set(op.uid, Date.now());

  const sent: string[] = [];
  try {
    for (const msg of preview.outbound) {
      sent.push(await sendOne(digits, msg));
    }
  } catch (err) {
    console.error('[funnel/test-send] failed', err);
    return NextResponse.json(
      {
        error: 'ميتا رفضت الرسالة',
        // Meta's rejection text names the exact field that broke — surfacing it
        // verbatim is the difference between a fixable error and a shrug.
        details: err instanceof Error ? err.message : String(err),
        sentBefore: sent.length,
      },
      { status: 502 },
    );
  }

  console.log(`[funnel/test-send] ${sent.length} message(s) to ${digits} by ${op.name}`);
  return NextResponse.json({ ok: true, sentCount: sent.length, stepId: preview.nextState.stepId });
}
