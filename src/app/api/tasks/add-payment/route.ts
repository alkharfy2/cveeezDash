import { shadowReceipt } from '@/lib/money/server/receipt';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';

// POST /api/tasks/add-payment  { taskId, amount, method?, receiptUrls? }
//
// Records an additional payment on a task SERVER-SIDE. firestore.rules lock the
// financial fields (financialPaid/financialTotal/financialRemaining/paymentStatus)
// to admin / Admin SDK only — so the delivery gate's paid-amount input can't be
// forged by a non-admin client. Operators record extra payments through here
// instead of a direct client updateDoc. The amount is clamped to the remaining
// balance inside the transaction.
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  const body = await request.json().catch(() => ({}));
  const taskId: string = typeof body?.taskId === 'string' ? body.taskId.trim() : '';
  const amount = Number(body?.amount);
  const method: string = typeof body?.method === 'string' ? body.method.trim() : '';
  const receiptUrls = Array.isArray(body?.receiptUrls)
    ? body.receiptUrls.filter((u: unknown) => typeof u === 'string')
    : [];

  if (!taskId || !Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: 'taskId و amount صالح مطلوبان' }, { status: 400 });
  }

  const db = getAdminDb();
  const ref = db.collection('tasks').doc(taskId);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error('TASK_NOT_FOUND');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const t = snap.data() as any;

      const total = Number(t.financialTotal) || 0;
      const prevPaid = Number(t.financialPaid) || 0;
      const remaining = total - prevPaid;
      if (amount > remaining + 1e-9) throw new Error('AMOUNT_EXCEEDS_REMAINING');

      const newPaid = prevPaid + amount;
      const newRemaining = total - newPaid;
      const paymentStatus = newRemaining <= 1e-9 ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const updates: Record<string, any> = {
        financialPaid: newPaid,
        financialRemaining: newRemaining,
        paymentStatus,
        updatedAt: Timestamp.now(),
      };
      if (method) {
        updates.paymentMethod2 = method;
        // مبلغ الدفعة التانية بطريقتها — من غيره تفصيل طرق الدفع في «الأرباح اليومية»
        // كان بيقسم إجمالي المدفوع نص-نص افتراضياً (1000 كاش + 500 فودافون كانت بتتسجل
        // 750/750)، وده الرقم اللي بتتراجع بيه الخزنة. بيتجمع لو اتسجلت أكتر من دفعة.
        updates.paymentAmount2 = (Number(t.paymentAmount2) || 0) + amount;
      }
      if (receiptUrls.length) updates.payment2Urls = receiptUrls;

      tx.update(ref, updates);
      return { financialPaid: newPaid, financialRemaining: newRemaining, paymentStatus };
    });

    await shadowReceipt(db, { source: 'manual', sourceId: taskId + '_' + Date.now(), amount, target: { type: 'task', id: taskId }, actor: op.uid, method, payload: { receiptUrls } });
    return NextResponse.json({ ok: true, ...result });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : '';
    if (msg === 'AMOUNT_EXCEEDS_REMAINING') {
      return NextResponse.json({ error: 'AMOUNT_EXCEEDS_REMAINING' }, { status: 400 });
    }
    if (msg === 'TASK_NOT_FOUND') {
      return NextResponse.json({ error: 'TASK_NOT_FOUND' }, { status: 404 });
    }
    console.error('[tasks/add-payment] failed:', e);
    return NextResponse.json({ error: 'ADD_PAYMENT_FAILED' }, { status: 500 });
  }
}
