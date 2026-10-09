import { shadowReceipt } from '@/lib/money/server/receipt';
/**
 * POST /api/bridge/payment-confirmed — cveeez.net tells us a CV was paid for.
 *
 * When a WhatsApp client pays their CV unlock through Kashier (at whatever
 * price was negotiated — the fixed-150 tier is retired), the money lands in
 * the SITE's merchant account (owner decision) while the task and all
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
        // مرآة نفس منطق /api/tasks/add-payment: مبلغ الطريقة التانية يتخزّن مش يتقدّر
        paymentAmount2: (Number(t.paymentAmount2) || 0) + (newPaid - prevPaid),
        paymentSource: 'kashier_site',
        appliedPaymentRefs: [...appliedRefs, paymentRef],
        bridgeCvDocId: docId || t.bridgeCvDocId || null,
        updatedAt: Timestamp.now(),
      });

      return { alreadyApplied: false, ledgerAmount: newPaid - prevPaid, financialPaid: newPaid, financialRemaining: newRemaining, paymentStatus };
    });

    await shadowReceipt(db, { source: 'kashier', sourceId: paymentRef, amount, allocatedAmount: result.alreadyApplied ? amount : result.ledgerAmount, provider: 'kashier', reference: paymentRef, target: { type: 'task', id: taskId }, actor: 'system:bridge' });
    console.log('[bridge/payment-confirmed] applied', { taskId, paymentRef, amount, ...result });
    const { ledgerAmount: _ledgerAmount, ...response } = result;
    return NextResponse.json({ ok: true, ...response });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : '';
    if (msg === 'TASK_NOT_FOUND') {
      // ── Funnel purchase (merge phase 3) ──────────────────────────────
      // For pipeline conversations the site sends taskId = the WhatsApp
      // conversation id, and no tasks doc exists yet — this payment IS the
      // funnel purchase, paid through Kashier instead of a transfer receipt.
      // This was the documented Kashier-breaks-for-funnel blocker: the money
      // landed, the route 404'd, and nothing was delivered or booked. Now it
      // runs the SAME unlock core a verified receipt does: files in seconds,
      // task+sale+CAPI booked, no human needed. No OCR trust bar here — the
      // amount comes from the payment gateway, not from reading a screenshot.
      try {
        const convRef = db.collection('whatsapp_conversations').doc(taskId);
        const convSnap = await convRef.get();
        const conv = convSnap.exists ? (convSnap.data() || {}) : null;
        if (conv && typeof conv.bridgeCvDocId === 'string' && conv.bridgeCvDocId) {
          if (conv.funnelCvDelivered === true) {
            // Kashier retries its webhook with a fresh body — the bridge nonce
            // can't catch that, but the CV is already delivered and booked.
            // linkedTaskId is the document written by performCvUnlock.
            if (typeof conv.linkedTaskId === 'string' && conv.linkedTaskId) await shadowReceipt(db, { source: 'kashier', sourceId: paymentRef, amount, allocatedAmount: Math.round(amount), provider: 'kashier', reference: paymentRef, target: { type: 'task', id: conv.linkedTaskId }, actor: 'system:bridge' });
            console.log(`[bridge/payment-confirmed] funnel ${taskId}: already delivered — idempotent ok`);
            return NextResponse.json({ ok: true, funnel: true, alreadyApplied: true });
          }
          // performCvUnlock's precondition AND the safety net: if anything
          // below fails, the client sits in the review queue with their money
          // acknowledged, and the staff banner can finish the job.
          await convRef.set({ awaitingPaymentReview: true }, { merge: true });
          const { performCvUnlock } = await import('@/lib/funnel/unlock-core');
          const res = await performCvUnlock({
            conversationId: taskId,
            paymentRef,
            amountEgp: Math.round(amount),
            byName: 'Kashier (الموقع)',
            auto: true,
            paymentMethod: method,
            // The gateway charged this — IT is the deal price. Without the
            // override, a site promo charging less than the teaser quote
            // books the client as partial_payment for money nobody owes.
            quotedEgp: Math.round(amount),
          });
          if (res.ok && res.taskId) await shadowReceipt(db, { source: 'kashier', sourceId: paymentRef, amount, allocatedAmount: Math.round(amount), provider: 'kashier', reference: paymentRef, target: { type: 'task', id: res.taskId }, actor: 'system:bridge' });
          if (res.ok && res.delivered) {
            console.log(`[bridge/payment-confirmed] funnel ${taskId}: Kashier ${amount}EGP → delivered automatically`);
            return NextResponse.json({
              ok: true, funnel: true, delivered: true, balanceDueEgp: res.balanceDueEgp,
            });
          }
          // Money is REAL (gateway-confirmed) but delivery failed — page the
          // team loudly; awaitingPaymentReview keeps the banner up.
          console.error(`[bridge/payment-confirmed] funnel ${taskId}: unlock failed after Kashier payment`, res.error || res.sendError);
          try {
            const { sendPushToUsers } = await import('@/lib/push-fcm');
            await sendPushToUsers({
              userIds: [],
              title: '🚨 دفعة Kashier وصلت والتسليم فشل',
              body: `عميل الفانل ${taskId} دفع ${amount} ج.م أونلاين والملفات متبعتتش — افتح المحادثة واضغط تأكيد الدفع`,
              conversationId: taskId,
              event: 'whatsapp_low_confidence',
              includeAdmins: true,
            });
          } catch { /* non-fatal */ }
          return NextResponse.json(
            { ok: false, funnel: true, error: res.error || 'DELIVERY_FAILED', details: res.sendError },
            { status: 502 },
          );
        }
      } catch (funnelErr) {
        console.error('[bridge/payment-confirmed] funnel fallback failed:', funnelErr);
      }
      return NextResponse.json({ error: 'TASK_NOT_FOUND' }, { status: 404 });
    }
    console.error('[bridge/payment-confirmed] failed:', e);
    return NextResponse.json({ error: 'PAYMENT_CONFIRM_FAILED' }, { status: 500 });
  }
}
