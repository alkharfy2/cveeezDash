import { shadowReceipt } from '@/lib/money/server/receipt';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';

// POST /api/tasks/link-payment  { paymentId, taskId, clientName, fromScreenshot }
//
// Links an SMS payment message (رسالة الدفع) to a task ATOMICALLY, enforcing that
// a payment can be matched to at most ONE task. Runs server-side with the Admin
// SDK for two reasons:
//  1. firestore.rules restricts sms_payments updates to admins, yet moderators
//     link payments when they create/edit tasks — a client write would fail
//     silently and leave the payment unmatched (so it could be linked twice).
//  2. The transaction read-then-write closes the double-link race window that a
//     plain client updateDoc left open.
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  const body = await request.json().catch(() => ({}));
  const paymentId: string = typeof body?.paymentId === 'string' ? body.paymentId.trim() : '';
  const taskId: string = typeof body?.taskId === 'string' ? body.taskId.trim() : '';
  const clientName: string = typeof body?.clientName === 'string' ? body.clientName.trim() : '';
  const fromScreenshot = body?.fromScreenshot === true;

  if (!paymentId || !taskId) {
    return NextResponse.json({ error: 'paymentId, taskId مطلوبة' }, { status: 400 });
  }

  const db = getAdminDb();
  const paymentRef = db.collection('sms_payments').doc(paymentId);

  try {
    const linked = await db.runTransaction(async (tx) => {
      const snap = await tx.get(paymentRef);
      if (!snap.exists) throw new Error('PAYMENT_NOT_FOUND');
      const data = snap.data() as { isMatched?: boolean; matchedTaskId?: string; voided?: boolean } | undefined;
      // A voided message is kept as evidence only (owner rule: nothing is deleted) — never linked.
      if (data?.voided === true) throw new Error('PAYMENT_VOIDED');
      // Already linked to a DIFFERENT task → reject (the uniqueness guarantee).
      if (data?.isMatched && data?.matchedTaskId && data.matchedTaskId !== taskId) {
        throw new Error('PAYMENT_ALREADY_LINKED');
      }
      const fresh = !data?.isMatched;
      tx.update(paymentRef, {
        isMatched: true,
        matchedTaskId: taskId,
        matchedAt: Timestamp.now(),
        matchedClientName: clientName || null,
        matchedFromScreenshot: fromScreenshot,
      });
      return fresh ? snap.data() : null;
    });
    if (linked) await shadowReceipt(db, { source: paymentId.startsWith('kashier_') ? 'kashier' : 'sms', sourceId: paymentId.startsWith('kashier_') ? paymentId.slice(8) : paymentId, amount: Number(linked.extractedAmount) || 0, reference: linked.reference || null, provider: paymentId.startsWith('kashier_') ? 'kashier' : 'vodafone', target: { type: 'task', id: taskId }, actor: op.uid, payload: linked, operationId: 'link_' + Date.now() });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : '';
    if (msg === 'PAYMENT_ALREADY_LINKED') {
      return NextResponse.json({ error: 'PAYMENT_ALREADY_LINKED' }, { status: 409 });
    }
    if (msg === 'PAYMENT_NOT_FOUND') {
      return NextResponse.json({ error: 'PAYMENT_NOT_FOUND' }, { status: 404 });
    }
    if (msg === 'PAYMENT_VOIDED') {
      return NextResponse.json({ error: 'PAYMENT_VOIDED' }, { status: 409 });
    }
    console.error('link-payment failed:', e);
    return NextResponse.json({ error: 'LINK_FAILED' }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
