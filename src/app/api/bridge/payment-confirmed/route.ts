/**
 * POST /api/bridge/payment-confirmed — cveeez.net tells us a CV was paid for.
 *
 * When a WhatsApp client pays the 150 EGP unlock through Kashier, the money
 * lands in the SITE's merchant account (owner decision) while the task and all
 * reporting live here. Without this callback, `tasks.financialPaid` would
 * silently under-count every Kashier-paid CV and payroll, receivables and the
 * reports cockpit would all drift.
 *
 * Authenticated by HMAC (`@/lib/bridge/verify`) — the caller is a server with
 * no Firebase session, so there is no operator token to require. Deliberately
 * mirrors the transaction in /api/tasks/add-payment so the money math has one
 * implementation shape, not two.
 */

import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyBridgeRequest, bridgeFailureStatus } from '@/lib/bridge/verify';

export const runtime = 'nodejs';

interface Body {
  taskId?: unknown;
  docId?: unknown;
  amountEgp?: unknown;
  paymentRef?: unknown;
  method?: unknown;
}

export async function POST(request: NextRequest) {
  // Raw text, NOT request.json() — re-serialising changes bytes and breaks HMAC.
  const rawBody = await request.text();

  const verified = await verifyBridgeRequest(request.headers, rawBody, '/api/bridge/payment-confirmed');
  if (!verified.ok) {
    return NextResponse.json(
      { error: verified.code, message: verified.message },
      { status: bridgeFailureStatus(verified.code!) },
    );
  }

  let body: Body;
  try {
    body = JSON.parse(rawBody) as Body;
  } catch {
    return NextResponse.json({ error: 'BAD_BODY' }, { status: 400 });
  }

  const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
  const docId = typeof body.docId === 'string' ? body.docId.trim() : '';
  const paymentRef = typeof body.paymentRef === 'string' ? body.paymentRef.trim() : '';
  const amount = Number(body.amountEgp);
  const method = typeof body.method === 'string' ? body.method.trim() : 'kashier_site';

  if (!taskId || !paymentRef || !Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: 'taskId, paymentRef and a valid amountEgp are required' }, { status: 400 });
  }

  const db = getAdminDb();
  const ref = db.collection('tasks').doc(taskId);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error('TASK_NOT_FOUND');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const t = snap.data() as any;

      // Idempotency INSIDE the transaction. The bridge nonce stops a replayed
      // HTTP request, but Kashier itself retries its webhook with a fresh body,
      // which would produce a new nonce and double-credit the task.
      const appliedRefs: string[] = Array.isArray(t.appliedPaymentRefs) ? t.appliedPaymentRefs : [];
      if (appliedRefs.includes(paymentRef)) {
        return {
          alreadyApplied: true,
          financialPaid: Number(t.financialPaid) || 0,
          financialRemaining: Number(t.financialRemaining) || 0,
          paymentStatus: t.paymentStatus || 'unpaid',
        };
      }

      const total = Number(t.financialTotal) || 0;
      const prevPaid = Number(t.financialPaid) || 0;
      // Clamp rather than reject: the client really did pay, so refusing the
      // record would lose money we hold. Overpayment is surfaced in the note.
      const newPaid = total > 0 ? Math.min(prevPaid + amount, total) : prevPaid + amount;
      const newRemaining = Math.max(0, total - newPaid);
      const paymentStatus = newRemaining <= 1e-9 ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';

      tx.update(ref, {
        financialPaid: newPaid,
        financialRemaining: newRemaining,
        paymentStatus,
        paymentMethod2: method,
        paymentSource: 'kashier_site',
        appliedPaymentRefs: [...appliedRefs, paymentRef],
        bridgeCvDocId: docId || t.bridgeCvDocId || null,
        updatedAt: Timestamp.now(),
      });

      return { alreadyApplied: false, financialPaid: newPaid, financialRemaining: newRemaining, paymentStatus };
    });

    console.log('[bridge/payment-confirmed] applied', { taskId, paymentRef, amount, ...result });
    return NextResponse.json({ ok: true, ...result });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : '';
    if (msg === 'TASK_NOT_FOUND') {
      return NextResponse.json({ error: 'TASK_NOT_FOUND' }, { status: 404 });
    }
    console.error('[bridge/payment-confirmed] failed:', e);
    return NextResponse.json({ error: 'PAYMENT_CONFIRM_FAILED' }, { status: 500 });
  }
}
