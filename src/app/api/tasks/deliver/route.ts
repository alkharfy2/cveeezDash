import { can } from '@/lib/access/capabilities';
import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';

// POST /api/tasks/deliver
//   { taskId, deliveryUrls?, deliveryLink?, cvUrls?, status?, override?, overrideReason? }
//
// The SINGLE server-enforced gate for delivering / submitting a task. It is the
// ONLY path allowed to write the delivery fields (deliveryUrls/deliveryLink/cvUrls/
// completedAt) or move a task into a delivered status (submitted/to_review/done) —
// firestore.rules denies those writes to every CLIENT identity (including admin),
// so a task can never be delivered without passing this payment check.
//
// Gate policy (owner decision): a deposit is enough to deliver. The task is
// deliverable when paid ÷ total ≥ DELIVERY_MIN_PAID_RATIO (default 0.5), or the
// total is 0 (free / internal task). An ADMIN may override an unpaid task; every
// override is recorded append-only under tasks/{id}/deliveryOverrides.
//
// Auth: requireTaskActorOrSecret allows operators AND the task's assigned designer
// (designers are the ones who upload delivery files), plus the internal secret.

const DELIVERED_STATUSES = ['submitted', 'to_review', 'done'];

function minPaidRatio(): number {
  const v = parseFloat(process.env.DELIVERY_MIN_PAID_RATIO ?? '');
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.5;
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const taskId: string = typeof body?.taskId === 'string' ? body.taskId.trim() : '';
  if (!taskId) return NextResponse.json({ error: 'taskId مطلوب' }, { status: 400 });

  const op = await requireTaskActorOrSecret(request, taskId);
  if (op instanceof NextResponse) return op;

  const wantStatus: string | undefined =
    typeof body?.status === 'string' && DELIVERED_STATUSES.includes(body.status) ? body.status : undefined;
  const deliveryUrls = Array.isArray(body?.deliveryUrls) ? body.deliveryUrls.filter((u: unknown) => typeof u === 'string') : undefined;
  const deliveryLink = typeof body?.deliveryLink === 'string' ? body.deliveryLink : undefined;
  const cvUrls = Array.isArray(body?.cvUrls) ? body.cvUrls.filter((u: unknown) => typeof u === 'string') : undefined;
  const override = body?.override === true && can(op.access ?? op, 'tasks.deliverUnpaid');
  const overrideReason = typeof body?.overrideReason === 'string' ? body.overrideReason.trim() : '';

  // Designers may submit their own work or mark it complete — advancing to
  // internal review (to_review) is an operator action.
  if (op.role === 'designer' && wantStatus === 'to_review') {
    return NextResponse.json({ error: 'DESIGNER_SUBMIT_ONLY' }, { status: 403 });
  }

  const db = getAdminDb();
  const ref = db.collection('tasks').doc(taskId);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error('TASK_NOT_FOUND');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const t = snap.data() as any;

      // Payment requirement (server-authoritative read). Non-admin clients cannot
      // forge these — firestore.rules lock the financial fields to admin/Admin SDK.
      const total = Number(t.financialTotal) || 0;
      const paid = Number(t.financialPaid) || 0;
      const requiresPayment = total > 0;
      const ratio = requiresPayment ? paid / total : 1;
      const meetsThreshold = !requiresPayment || ratio + 1e-9 >= minPaidRatio();

      // Gate fires only on the DELIVERY event itself: entering a delivered status
      // from a non-delivered one, or attaching delivery artifacts. Moving BETWEEN
      // already-delivered states (submitted→to_review→done) with no new artifacts
      // is an internal review step and is not re-gated.
      const alreadyDelivered = DELIVERED_STATUSES.includes(t.status);
      const addsArtifacts =
        (deliveryUrls && deliveryUrls.length > 0) || deliveryLink !== undefined || (cvUrls && cvUrls.length > 0);
      const enteringDelivered = !!wantStatus && !alreadyDelivered;
      const isDeliveryEvent = enteringDelivered || addsArtifacts;

      if (isDeliveryEvent && !meetsThreshold && !override) {
        throw new Error('PAYMENT_REQUIRED');
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const updates: Record<string, any> = { updatedAt: Timestamp.now() };
      if (deliveryUrls) updates.deliveryUrls = deliveryUrls;
      if (deliveryLink !== undefined) updates.deliveryLink = deliveryLink;
      if (cvUrls) updates.cvUrls = cvUrls;
      if (wantStatus) {
        updates.status = wantStatus;
        if (wantStatus === 'done' && !t.completedAt) updates.completedAt = Timestamp.now();
      } else if (deliveryUrls && deliveryUrls.length > 0) {
        // Uploading delivery files implies submission for review.
        updates.status = 'submitted';
      }

      tx.update(ref, updates);

      const didOverride = override && isDeliveryEvent && !meetsThreshold;
      if (didOverride) {
        const auditRef = ref.collection('deliveryOverrides').doc();
        tx.set(auditRef, {
          by: op.uid,
          byName: op.name,
          reason: overrideReason || null,
          paid,
          total,
          ratio,
          status: updates.status ?? t.status ?? null,
          at: Timestamp.now(),
        });
      }

      return { status: updates.status ?? t.status, overridden: didOverride, paid, total };
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : '';
    if (msg === 'PAYMENT_REQUIRED') {
      return NextResponse.json({ error: 'PAYMENT_REQUIRED' }, { status: 402 });
    }
    if (msg === 'TASK_NOT_FOUND') {
      return NextResponse.json({ error: 'TASK_NOT_FOUND' }, { status: 404 });
    }
    console.error('[tasks/deliver] failed:', e);
    return NextResponse.json({ error: 'DELIVER_FAILED' }, { status: 500 });
  }
}
