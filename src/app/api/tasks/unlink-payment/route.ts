import { reverseTaskPayment } from '@/lib/money/server/reversal';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';

// POST /api/tasks/unlink-payment  { paymentId, taskId }
//
// ADMIN-ONLY: detaches an SMS payment message from its task. Clears the match
// fields on sms_payments (so it becomes available to link again) AND clears the
// matching linkedSmsPaymentId/2 slot on the task, re-flagging hasUnlinkedPayment
// when a paid amount is left without a linked payment.
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const paymentId: string = typeof body?.paymentId === 'string' ? body.paymentId.trim() : '';
  const taskId: string = typeof body?.taskId === 'string' ? body.taskId.trim() : '';

  if (!paymentId) {
    return NextResponse.json({ error: 'paymentId مطلوب' }, { status: 400 });
  }

  const db = getAdminDb();

  // Clear the payment's match fields.
  await db.collection('sms_payments').doc(paymentId).update({
    isMatched: false,
    matchedTaskId: null,
    matchedAt: null,
    matchedClientName: null,
    matchedFromScreenshot: null,
  });

  // Clear whichever linked slot on the task pointed at this payment.
  if (taskId) {
    const taskRef = db.collection('tasks').doc(taskId);
    const taskSnap = await taskRef.get();
    if (taskSnap.exists) {
      const t = taskSnap.data() as {
        linkedSmsPaymentId?: string | null;
        linkedSmsPaymentId2?: string | null;
        financialPaid?: number;
      };
      const newLinked1 = t.linkedSmsPaymentId === paymentId ? null : (t.linkedSmsPaymentId ?? null);
      const newLinked2 = t.linkedSmsPaymentId2 === paymentId ? null : (t.linkedSmsPaymentId2 ?? null);
      if (newLinked1 !== (t.linkedSmsPaymentId ?? null) || newLinked2 !== (t.linkedSmsPaymentId2 ?? null)) {
        await taskRef.update({
          linkedSmsPaymentId: newLinked1,
          linkedSmsPaymentId2: newLinked2,
          // Same definition as create-task: paid amount with no first-slot link.
          hasUnlinkedPayment: (Number(t.financialPaid) || 0) > 0 && !newLinked1,
        });
      }
    }
  }

  if (taskId) void reverseTaskPayment(db, paymentId, taskId, op.uid);
  return NextResponse.json({ ok: true });
}
