/**
 * POST /api/funnel/unlock — release the paid CV to a client who has paid.
 *
 * ⚠️ THIS ROUTE IS THE SECOND HALF OF THE SALE, AND IT DID NOT EXIST.
 *
 * The funnel was complete right up to the money: the client answered every
 * question, received the blurred teaser, was quoted 150 EGP, sent their
 * transfer receipt, and was told — in writing —
 *
 *     "وصلني الإيصال ✅ بنراجعه دلوقتي وهبعتلك السيرة كاملة (PDF + Word) خلال دقايق."
 *
 * …and then nothing could happen. `requestCvUnlock` was written, tested and
 * deployed on both sides of the bridge with ZERO callers: no route, no button,
 * no cron. A moderator confirming the payment had no way to deliver what the
 * client had paid for. Every individual file was correct; the path between them
 * was missing, which is the kind of gap only an end-to-end trace finds.
 *
 * What this does, in order:
 *   1. verifies the caller is staff
 *   2. finds the CV the funnel generated for this conversation
 *   3. asks the site to mark it paid and render the clean PDF
 *   4. sends that PDF to the client on WhatsApp
 *   5. clears the payment-review flag and records the sale
 *
 * Steps 3-5 are ordered so a failure never costs the client their entitlement:
 * the unlock is persisted on the site first, so if the WhatsApp send fails the
 * CV is still theirs and a retry re-sends it.
 */

import { NextRequest, NextResponse } from 'next/server';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { requireOperator, STAFF_ROLES } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
// The funnel's own price, deliberately NOT from pricing-config — that file
// drives quotes for the human-sold services and must not silently rewrite what
// the automated funnel charges.
import { PREVIEW_UNLOCK_PRICE_EGP } from '@/lib/funnel/runtime';

export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  // Confirming money is a moderator action, not an admin-only one — they are
  // the people actually reading the transfer receipts.
  if (!STAFF_ROLES.includes(op.role || '')) {
    return NextResponse.json({ error: 'الصفحة دي لفريق العمل فقط' }, { status: 403 });
  }

  const body = await request.json().catch(() => null) as {
    conversationId?: unknown; paymentRef?: unknown; amountEgp?: unknown;
  } | null;

  const conversationId = String(body?.conversationId || '').replace(/\D/g, '');
  const paymentRef = String(body?.paymentRef || '').trim();
  const amountEgp = Number(body?.amountEgp);

  if (!conversationId) {
    return NextResponse.json({ error: 'المحادثة مطلوبة' }, { status: 400 });
  }
  if (!paymentRef) {
    // Not optional. The reference is what stops one transfer unlocking several
    // CVs — the site claims it — and it is the audit trail for a disputed order.
    return NextResponse.json({ error: 'رقم عملية الدفع مطلوب' }, { status: 400 });
  }
  if (!Number.isFinite(amountEgp) || amountEgp <= 0) {
    return NextResponse.json({ error: 'المبلغ مطلوب' }, { status: 400 });
  }

  const db = getAdminDb();
  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
  const snap = await convRef.get();
  if (!snap.exists) return NextResponse.json({ error: 'مفيش محادثة بالرقم ده' }, { status: 404 });

  const conv = snap.data() || {};
  const docId = typeof conv.bridgeCvDocId === 'string' ? conv.bridgeCvDocId : '';
  if (!docId) {
    return NextResponse.json(
      {
        error: 'مفيش سيرة متولّدة للمحادثة دي',
        hint: 'الفلو لازم يكون وصل لمرحلة المعاينة الأول. لو العميل دفع من غير معاينة، سلّم التاسك يدويًا.',
      },
      { status: 409 },
    );
  }

  const { isBridgeConfigured, requestCvUnlock } = await import('@/lib/bridge/client');
  if (!isBridgeConfigured()) {
    return NextResponse.json({ error: 'الجسر مش متظبط (BRIDGE_SHARED_SECRET)' }, { status: 503 });
  }

  let pdfBase64: string | undefined;
  let docxBase64: string | undefined;
  let renderError: string | undefined;
  try {
    // Deterministic: the SAME payment confirmed twice must reuse the site's
    // idempotency record rather than mint a second unlock.
    const res = await requestCvUnlock({
      requestId: `unlock-${conversationId}-${docId}-${paymentRef}`.slice(0, 128),
      docId,
      phone: conversationId,
      // Matches what the funnel sent at generation time, so both sides of the
      // bridge agree on which order this is.
      taskId: conversationId,
      amountEgp,
      paymentRef,
    });
    pdfBase64 = res.pdfBase64;
    docxBase64 = res.docxBase64;
    renderError = res.renderError;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[funnel/unlock] bridge call failed', err);
    // Surface the site's own error text: "PAYMENT_REF_REUSED" is a completely
    // different action for the moderator than "the renderer fell over".
    return NextResponse.json({ error: 'الموقع رفض فك القفل', details: message }, { status: 502 });
  }

  // ── Deliver ────────────────────────────────────────────────────────
  // The unlock is already persisted on the site, so a failure from here on
  // costs a re-send, never the client's entitlement.
  let sentToClient = false;
  let sendError: string | undefined;
  if (pdfBase64) {
    try {
      const api = await import('@/lib/whatsapp-api');
      const { saveOutboundMessage } = await import('@/lib/whatsapp/messages');
      const clientName = typeof conv.clientName === 'string' ? conv.clientName : 'حضرتك';

      const safeName = `CV-${clientName}`.replace(/[\\/:*?"<>|]/g, '-');

      const send = async (b64: string, mime: string, filename: string, caption?: string) => {
        const mediaId = await api.uploadMedia(Buffer.from(b64, 'base64'), mime, filename);
        const waMessageId = await api.sendMediaByIdMessage(conversationId, 'document', mediaId, {
          ...(caption ? { caption } : {}),
          filename,
        });
        await saveOutboundMessage({
          to: conversationId,
          type: 'document',
          content: { text: filename },
          waMessageId,
          sentBy: `staff:${op.name}`,
          clientName: typeof conv.clientName === 'string' ? conv.clientName : undefined,
        } as Parameters<typeof saveOutboundMessage>[0]);
      };

      await send(pdfBase64, 'application/pdf', `${safeName}.pdf`,
        'اتفضل يا فندم سيرتك كاملة ✅ بالتوفيق في التقديم 🤍');
      sentToClient = true;

      // The Word file is part of what they bought ("PDF + Word"), but it is
      // sent SECOND and separately: if it fails, the client still has the PDF
      // and the sale is not held up by it.
      if (docxBase64) {
        try {
          await send(
            docxBase64,
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            `${safeName}.docx`,
            'ودي نسخة Word تقدر تعدّل عليها 📝',
          );
        } catch (docxErr) {
          sendError = `Word: ${docxErr instanceof Error ? docxErr.message : String(docxErr)}`;
          console.error('[funnel/unlock] docx send failed — PDF already delivered', docxErr);
        }
      } else {
        sendError = 'الموقع مبعتش نسخة Word — ابعتها يدوي لو العميل طلبها';
      }
    } catch (err) {
      sendError = err instanceof Error ? err.message : String(err);
      console.error('[funnel/unlock] PDF send failed — the unlock IS persisted', err);
    }
  }

  // ── Record the sale ────────────────────────────────────────────────
  // `awaitingPaymentReview` is cleared only once the client actually has the
  // file: leaving it set is what keeps the conversation in the moderator's
  // queue, and clearing it after a failed send would hide a client who paid
  // and received nothing.
  const patch: Record<string, unknown> = {
    funnelPaidAt: Timestamp.now(),
    funnelPaidAmount: amountEgp,
    funnelPaymentRef: paymentRef,
    funnelPaidBy: op.name,
    tags: FieldValue.arrayUnion('purchased'),
    updatedAt: Timestamp.now(),
  };
  if (sentToClient) {
    patch.awaitingPaymentReview = false;
    patch.funnelCvDelivered = true;
    // Leave the funnel's own wait state behind too. `__awaitingPayment` is what
    // routes every later message into the payment branch — without clearing it,
    // a client who says "شكراً" after receiving their CV is answered with
    // "ابعتلي صورة الإيصال", and the gate keeps the thread pinned to a purchase
    // that is already finished.
    patch['funnelState.vars.__awaitingPayment'] = FieldValue.delete();
    patch['funnelState.vars.__paymentSent'] = FieldValue.delete();
    patch['funnelState.completedAt'] = Timestamp.now();
  }
  // update(), not set(merge): the dot-paths above must reach INTO funnelState
  // rather than creating a literal "funnelState.vars.__awaitingPayment" field.
  await convRef.update(patch);

  console.log(
    `[funnel/unlock] ${conversationId} doc=${docId} ${amountEgp}EGP by ${op.name}`
    + ` (delivered=${sentToClient})`,
  );

  return NextResponse.json({
    ok: true,
    docId,
    delivered: sentToClient,
    // The moderator needs to know WHICH half failed: an unlock with no file
    // sent still means the client owns the CV and can open their magic link.
    renderError,
    sendError,
    magicLink: typeof conv.bridgeMagicLink === 'string' ? conv.bridgeMagicLink : undefined,
    expectedPriceEgp: PREVIEW_UNLOCK_PRICE_EGP,
  });
}
