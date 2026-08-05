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

  const rawConversationId = String(body?.conversationId || '').trim();
  const paymentRef = String(body?.paymentRef || '').trim();
  const amountEgp = Number(body?.amountEgp);

  // REJECT a malformed id, never rewrite it. Stripping non-digits meant a
  // mistyped or mangled id could silently collapse onto a DIFFERENT existing
  // conversation — unlocking and sending that customer's CV while the person
  // who actually paid got nothing, with no error anywhere.
  if (!/^\d{8,20}$/.test(rawConversationId)) {
    return NextResponse.json({ error: 'رقم المحادثة مش صالح' }, { status: 400 });
  }
  const conversationId = rawConversationId;
  if (paymentRef.length < 4) {
    // Not optional, and not a single character. The reference is what stops one
    // transfer unlocking several CVs — the site claims it — and it is the audit
    // trail for a disputed order, so "-" is worse than useless.
    return NextResponse.json({ error: 'رقم عملية الدفع مطلوب (٤ خانات على الأقل)' }, { status: 400 });
  }
  // Floor matches the site's own MIN_UNLOCK_EGP, so a typo fails here with a
  // readable message instead of as an opaque schema rejection from the bridge.
  //
  // ⚠️ THIS ROUTE DELIVERS. So the floor is not a "did they pay something"
  // check — it is "have they paid enough to receive the product".
  //
  // It briefly sat at 70 to honour a 50/50 offer on the teaser, and that was a
  // straight revenue hole: the route hands over the PDF and Word on any accepted
  // amount and then refuses every later attempt (`funnelCvDelivered`), so half
  // the money bought the whole product and the balance became structurally
  // uncollectible. The offer has been withdrawn — the preview is this flow's
  // deposit — and the floor is back to covering fees and rounding on a genuine
  // full payment, not a half one.
  //
  // Still not an equality check: management-approved discounts are real here and
  // blocking them pushes staff to work around the tool. A short payment is
  // recorded with its balance and flagged, not silently accepted as full.
  const MIN_ACCEPTED_EGP = 100;
  const MAX_ACCEPTED_EGP = 5000;
  if (!Number.isFinite(amountEgp) || amountEgp < MIN_ACCEPTED_EGP) {
    return NextResponse.json(
      { error: `المبلغ لازم يكون ${MIN_ACCEPTED_EGP} جنيه على الأقل` },
      { status: 400 },
    );
  }
  // A ceiling too: "750" instead of "75" passed every check, zeroed the balance
  // and booked 750 EGP received. Every fat-finger biased toward "fully paid".
  if (amountEgp > MAX_ACCEPTED_EGP) {
    return NextResponse.json(
      { error: `المبلغ كبير غير معقول (${amountEgp}) — راجع الإيصال` },
      { status: 400 },
    );
  }

  const db = getAdminDb();
  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
  const snap = await convRef.get();
  if (!snap.exists) return NextResponse.json({ error: 'مفيش محادثة بالرقم ده' }, { status: 404 });

  const conv = snap.data() || {};

  // ── Has this customer actually paid? ───────────────────────────────
  // The banner only renders when `awaitingPaymentReview` is set, but the BANNER
  // is not the security boundary — this route is, and it checked nothing beyond
  // "a CV exists for this conversation". So any staff account (or a hijacked
  // staff session) could POST a conversation id and hand out the full paid CV
  // to somebody who generated a preview and never paid a pound.
  if (conv.awaitingPaymentReview !== true) {
    return NextResponse.json(
      {
        error: 'المحادثة دي مش في انتظار مراجعة دفع',
        hint: 'العميل لازم يبعت إيصال الدفع الأول. لو دفع بطريقة تانية، سجّل الدفع على المحادثة قبل التسليم.',
      },
      { status: 409 },
    );
  }

  // ── Already delivered? ─────────────────────────────────────────────
  // No idempotency guard existed on this side at all. Two moderators with the
  // conversation open, a stale tab, or a retry after the Firestore write failed
  // would each re-run the whole flow: the customer receives their CV twice, and
  // every repeat silently overwrites the payment audit trail with whatever was
  // typed the second time.
  if (conv.funnelCvDelivered === true) {
    return NextResponse.json(
      {
        error: 'السيرة اتبعتت للعميل ده بالفعل',
        deliveredAt: conv.funnelPaidAt || null,
        hint: 'لو محتاج تبعتها تاني، ابعتها يدوي من المحادثة.',
      },
      { status: 409 },
    );
  }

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
  // What is still owed, if this was a deposit. The 50/50 split is offered on
  // the teaser, so a short payment is expected — and the second half is only
  // ever collected if somebody can see it is outstanding. In the transcripts
  // the balance was chased by hand and sometimes forgotten.
  const quoted = typeof conv.previewPriceEgp === 'number' ? conv.previewPriceEgp : PREVIEW_UNLOCK_PRICE_EGP;
  // CUMULATIVE, not "the last amount typed". Overwriting meant a client who
  // paid in two transfers had the books show only the second one — and since
  // the site keeps the FIRST reference on its unlock record, the two systems
  // then disagreed permanently about which transfer paid for the CV.
  const paidBefore = typeof conv.funnelPaidAmount === 'number' ? conv.funnelPaidAmount : 0;
  const paidTotal = Math.round(paidBefore + amountEgp);
  const balanceDue = Math.max(0, Math.round(quoted - paidTotal));

  const patch: Record<string, unknown> = {
    funnelPaidAt: Timestamp.now(),
    funnelPaidAmount: paidTotal,
    // Every reference that contributed, not just the newest — this is the audit
    // trail for a disputed order.
    funnelPaymentRefs: FieldValue.arrayUnion(paymentRef),
    funnelPaymentRef: paymentRef,
    funnelPaidBy: op.name,
    funnelBalanceDueEgp: balanceDue,
    updatedAt: Timestamp.now(),
  };
  // Money tags only once the client actually HAS the file. Tagging a thread
  // `purchased` while the render is broken and nothing was sent buries a paying
  // customer who received nothing.
  if (sentToClient) {
    patch.tags = FieldValue.arrayUnion(balanceDue > 0 ? 'partial_payment' : 'purchased');
  }
  if (sentToClient) {
    patch.awaitingPaymentReview = false;
    patch.funnelCvDelivered = true;
    // A missing Word file is a PROMISE STILL OUTSTANDING, not a footnote. The
    // client was told "PDF + Word" in writing and on the image they bought. The
    // banner disappears the moment awaitingPaymentReview clears, so without a
    // durable record the only trace of the failure was a console line and the
    // customer had no way to get the file they paid for.
    if (sendError) {
      patch.funnelWordPending = true;
      patch.funnelWordError = sendError;
    }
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
    balanceDueEgp: balanceDue,
    // The moderator needs to know WHICH half failed: an unlock with no file
    // sent still means the client owns the CV and can open their magic link.
    renderError,
    sendError,
    magicLink: typeof conv.bridgeMagicLink === 'string' ? conv.bridgeMagicLink : undefined,
    // The NEGOTIATED price for this conversation (written at preview time) — the fixed
    // constant is only the legacy fallback for states that predate the merge.
    expectedPriceEgp: typeof conv.previewPriceEgp === 'number' ? conv.previewPriceEgp : PREVIEW_UNLOCK_PRICE_EGP,
  });
}
