/**
 * UNLOCK CORE — the second half of the sale, extracted so it has TWO triggers.
 *
 * Phase 2 of the sales-systems merge. The unlock logic used to live inside
 * POST /api/funnel/unlock and could only be fired by a staff member pressing
 * the banner button — which meant a client who paid at 3am waited five hours
 * for a file the machine could have rendered in twenty seconds. The owner's
 * decision: instant delivery, even at night, with any doubt going to a human.
 *
 * So the route's core moved here, unchanged in its ordering guarantees
 * (unlock persisted on the site FIRST, so a failed send never costs the client
 * their entitlement), and gained two things:
 *
 *   1. `performCvUnlock` — callable by the staff route AND by the machine.
 *   2. UNIFIED FINANCIALS — the funnel's money used to be invisible: unlock
 *      wrote only conversation fields, so reports, payroll and Meta ads never
 *      saw the sale. Now every successful unlock books the task (done — the
 *      machine already delivered), the sale record, and the CAPI Purchase,
 *      exactly like night-sale does for classic sales. Deterministic doc ids
 *      (`funnel_<conversationId>`) make every write idempotent.
 *
 * `tryAutoUnlockFromReceipt` is the machine trigger: the funnel's receipt
 * branch calls it BEFORE escalating. It re-uses night-sale's trust bar (same
 * OCR, same receiver whitelist, same staleness/replay checks) plus one check
 * night-sale cannot make: the amount must match THE negotiated price of this
 * exact conversation. Anything less than a full-confidence full-amount match
 * declines silently and the existing human-review path runs verbatim — the
 * auto path can only ADD a faster outcome, never remove the safe one.
 */

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';

// Route-parity bounds: see the long comments in the original route about why
// the floor is "paid enough to receive the product" and the ceiling exists.
const MIN_ACCEPTED_EGP = 100;
const MAX_ACCEPTED_EGP = 5000;

/** The funnel's four templates mapped onto the dashboard's Service enums. */
const TEMPLATE_TASK_SERVICE: Record<string, { type: string; name: string }> = {
  ats: { type: 'سيرة ذاتية (ATS)', name: 'سيرة ذاتية ATS' },
  standard: { type: 'سيرة ذاتية (Standard)', name: 'سيرة ذاتية Standard' },
  gulf: { type: 'سيرة ذاتية بنمط الخليج', name: 'سيرة ذاتية بنمط الخليج' },
  europass: { type: 'سيرة ذاتية بنمط Europass', name: 'سيرة ذاتية Europass' },
};

export interface UnlockRequest {
  conversationId: string;
  paymentRef: string;
  amountEgp: number;
  /** Who confirmed the money — a staff name, or the machine's identity. */
  byName: string;
  /**
   * uid اللي أكّد الفلوس. **مطلوب في مسار الموظف** — بيتكتب كـ`sentBy` وبالتالي
   * بيبقى صاحب المحادثة. `byName` للعرض بس (شوف `sentBy` تحت).
   */
  byUid?: string;
  /** True when the machine (not a person) verified the receipt. */
  auto?: boolean;
  paymentMethod?: string | null;
  /** wamid of the receipt image — stamps appliedPaymentMessageIds on the task
   *  so payment-analyzer's own apply-transaction can never double-add it. */
  receiptMessageId?: string | null;
  /** Override the deal price. For GATEWAY payments (Kashier) the charged
   *  amount IS the authoritative price — booking against a stale teaser quote
   *  would tag a client who paid exactly what the site asked as
   *  partial_payment and dun them for the difference. */
  quotedEgp?: number;
}

export interface UnlockOutcome {
  taskId?: string;
  ok: boolean;
  /** HTTP-shaped status so the route can pass it straight through. */
  status: number;
  error?: string;
  hint?: string;
  details?: string;
  deliveredAt?: unknown;
  docId?: string;
  delivered?: boolean;
  balanceDueEgp?: number;
  renderError?: string;
  sendError?: string;
  magicLink?: string;
  expectedPriceEgp?: number;
  /** Set when the files reached the client but the conversation-state write
   *  failed — the thread needs a human eye, NOT a re-delivery. */
  bookkeepingError?: string;
}

export async function performCvUnlock(req: UnlockRequest): Promise<UnlockOutcome> {
  const conversationId = String(req.conversationId || '').trim();
  const paymentRef = String(req.paymentRef || '').trim();
  const amountEgp = Number(req.amountEgp);

  // REJECT a malformed id, never rewrite it — a mangled id must not collapse
  // onto a DIFFERENT conversation and hand out somebody else's CV.
  if (!/^\d{8,20}$/.test(conversationId)) {
    return { ok: false, status: 400, error: 'رقم المحادثة مش صالح' };
  }
  if (paymentRef.length < 4) {
    return { ok: false, status: 400, error: 'رقم عملية الدفع مطلوب (٤ خانات على الأقل)' };
  }
  if (!Number.isFinite(amountEgp) || amountEgp < MIN_ACCEPTED_EGP) {
    return { ok: false, status: 400, error: `المبلغ لازم يكون ${MIN_ACCEPTED_EGP} جنيه على الأقل` };
  }
  if (amountEgp > MAX_ACCEPTED_EGP) {
    return { ok: false, status: 400, error: `المبلغ كبير غير معقول (${amountEgp}) — راجع الإيصال` };
  }

  const db = getAdminDb();
  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
  const snap = await convRef.get();
  if (!snap.exists) return { ok: false, status: 404, error: 'مفيش محادثة بالرقم ده' };

  const conv = snap.data() || {};
  // The legacy fixed price, imported lazily: runtime.ts dynamically imports
  // THIS module from its receipt branch, so a static import back into runtime
  // would create an initialization cycle.
  const { PREVIEW_UNLOCK_PRICE_EGP } = await import('./runtime');

  // ── Has this customer actually paid? ───────────────────────────────
  // The banner is not the security boundary — this check is. The auto path
  // satisfies it too: tryAutoUnlockFromReceipt sets the flag the moment the
  // trust bar passes, BEFORE calling here, which also means a failure later
  // in this function leaves the client sitting in the human review queue.
  if (conv.awaitingPaymentReview !== true) {
    return {
      ok: false, status: 409,
      error: 'المحادثة دي مش في انتظار مراجعة دفع',
      hint: 'العميل لازم يبعت إيصال الدفع الأول. لو دفع بطريقة تانية، سجّل الدفع على المحادثة قبل التسليم.',
    };
  }

  // ── Already delivered? ─────────────────────────────────────────────
  if (conv.funnelCvDelivered === true) {
    return {
      ok: false, status: 409,
      error: 'السيرة اتبعتت للعميل ده بالفعل',
      deliveredAt: conv.funnelPaidAt || null,
      hint: 'لو محتاج تبعتها تاني، ابعتها يدوي من المحادثة.',
    };
  }

  const docId = typeof conv.bridgeCvDocId === 'string' ? conv.bridgeCvDocId : '';
  if (!docId) {
    return {
      ok: false, status: 409,
      error: 'مفيش سيرة متولّدة للمحادثة دي',
      hint: 'الفلو لازم يكون وصل لمرحلة المعاينة الأول. لو العميل دفع من غير معاينة، سلّم التاسك يدويًا.',
    };
  }

  const { isBridgeConfigured, requestCvUnlock } = await import('@/lib/bridge/client');
  if (!isBridgeConfigured()) {
    return { ok: false, status: 503, error: 'الجسر مش متظبط (BRIDGE_SHARED_SECRET)' };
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
      taskId: conversationId,
      amountEgp,
      paymentRef,
    });
    pdfBase64 = res.pdfBase64;
    docxBase64 = res.docxBase64;
    renderError = res.renderError;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[funnel/unlock-core] bridge call failed', err);
    return { ok: false, status: 502, error: 'الموقع رفض فك القفل', details: message };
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
      // The `ai-` prefix is LOAD-BEARING: saveOutboundMessage treats any other
      // sender as a human reply — which would stamp lastHumanReplyAt (muting
      // the funnel+AI for 12h) and reassign the thread to a non-existent
      // "moderator", orphaning the client right after their purchase. The
      // staff path SHOULD read as human: a person really did press the button.
      // ⚠️ كان `staff:${req.byName}` — **اسم عربي للعرض** مش uid. والاسم ده
      // بيعدّي من `isHumanSender`، ومحادثات الفانل مملوكة لـ'AI'، فـ
      // `saveOutboundMessage` كان بيكتب `assignedModerator: 'staff:محمد جرجس'`
      // وبعدها `lockConversationOwnership` بيقفلها على نفس النص.
      //
      // النتيجة على عميل **دافع وتم تسليمه**: `ownerOf` بترجع نص مش بتاع أي
      // مستخدم، فالمحادثة تبقى مخفية عن كل المودريتورز — بما فيهم اللي باع —
      // والصف لسه مكتوب عليه «AI (الفلو)» فمحدش يعرف. والتعليق اللي فوق كان
      // بيوصف الكارثة دي بالحرف («orphaning the client right after their
      // purchase») وبيحمي منها في مسار الـauto بس.
      //
      // الـuid بيحقق الغرضين: بيتقرا كبني آدم (فبيختم `lastHumanReplyAt` ويسكّت
      // الفانل 12 ساعة زي ما المفروض)، وفي نفس الوقت ملكية صحيحة لشخص حقيقي.
      // من غير uid بنرجع لهوية الآلة — أحسن من إننا نيتّم عميل دافع.
      const sentBy = req.auto || !req.byUid ? 'ai-funnel-unlock' : req.byUid;

      const send = async (b64: string, mime: string, filename: string, caption?: string) => {
        const mediaId = await api.uploadMedia(Buffer.from(b64, 'base64'), mime, filename);
        const waMessageId = await api.sendMediaByIdMessage(conversationId, 'document', mediaId, {
          ...(caption ? { caption } : {}),
          filename,
        });
        // The client HAS the file from this point. Bookkeeping below must not
        // be able to flip that back to "not delivered": a saveOutboundMessage
        // throw used to leave sentToClient=false, which made the auto path
        // decline → escalate → tell a client holding their CV "بنراجعها
        // دلوقتي" → and re-send a duplicate on the staff retry.
        sentToClient = true;
        try {
          await saveOutboundMessage({
            to: conversationId,
            type: 'document',
            content: { text: filename },
            waMessageId,
            sentBy,
            clientName: typeof conv.clientName === 'string' ? conv.clientName : undefined,
          } as Parameters<typeof saveOutboundMessage>[0]);
        } catch (logErr) {
          console.warn('[funnel/unlock-core] outbound bookkeeping failed (file already sent):', logErr);
        }
      };

      await send(pdfBase64, 'application/pdf', `${safeName}.pdf`,
        'اتفضل يا فندم سيرتك كاملة ✅ بالتوفيق في التقديم 🤍');

      // Word is part of what they bought, but sent SECOND and separately: if it
      // fails, the client still has the PDF and the sale is not held up by it.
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
          console.error('[funnel/unlock-core] docx send failed — PDF already delivered', docxErr);
        }
      } else {
        sendError = 'الموقع مبعتش نسخة Word — ابعتها يدوي لو العميل طلبها';
      }
    } catch (err) {
      sendError = err instanceof Error ? err.message : String(err);
      console.error('[funnel/unlock-core] PDF send failed — the unlock IS persisted', err);
    }
  }

  // ── Record the payment on the conversation ─────────────────────────
  const quoted = typeof req.quotedEgp === 'number' && req.quotedEgp >= MIN_ACCEPTED_EGP && req.quotedEgp <= MAX_ACCEPTED_EGP
    ? req.quotedEgp
    : typeof conv.previewPriceEgp === 'number' ? conv.previewPriceEgp : PREVIEW_UNLOCK_PRICE_EGP;
  const paidBefore = typeof conv.funnelPaidAmount === 'number' ? conv.funnelPaidAmount : 0;
  // CUMULATIVE — but the SAME reference must not count twice. A retry after a
  // failed send re-runs the whole flow with the same ref; the bridge dedupes
  // by requestId, and without this check the books added the money again.
  const refsBefore: unknown[] = Array.isArray(conv.funnelPaymentRefs) ? conv.funnelPaymentRefs : [];
  const refAlreadyCounted = refsBefore.includes(paymentRef);
  const paidTotal = refAlreadyCounted ? Math.round(paidBefore) : Math.round(paidBefore + amountEgp);
  const balanceDue = Math.max(0, Math.round(quoted - paidTotal));

  const now = Timestamp.now();
  const patch: Record<string, unknown> = {
    funnelPaidAt: now,
    funnelPaidAmount: paidTotal,
    funnelPaymentRefs: FieldValue.arrayUnion(paymentRef),
    funnelPaymentRef: paymentRef,
    funnelPaidBy: req.byName,
    funnelBalanceDueEgp: balanceDue,
    // balanceDue clamps at zero, which HIDES an overcount — a retyped ref for
    // the same transfer, or a fat-fingered amount, silently inflates the paid
    // figure that payroll/reports read. Surface the excess for reconciliation.
    ...(paidTotal > Math.round(quoted) ? { funnelPaidExcessEgp: paidTotal - Math.round(quoted) } : {}),
    updatedAt: now,
  };
  if (sentToClient) {
    patch.tags = FieldValue.arrayUnion(balanceDue > 0 ? 'partial_payment' : 'purchased');
    patch.awaitingPaymentReview = false;
    patch.funnelCvDelivered = true;
    if (sendError) {
      patch.funnelWordPending = true;
      patch.funnelWordError = sendError;
    }
    // Clear the funnel's own wait state so a post-purchase "شكراً" is not
    // answered with "ابعتلي صورة الإيصال".
    patch['funnelState.vars.__awaitingPayment'] = FieldValue.delete();
    patch['funnelState.vars.__paymentSent'] = FieldValue.delete();
    patch['funnelState.completedAt'] = now;
  }
  // update(), not set(merge): the dot-paths must reach INTO funnelState.
  //
  // Once the client HAS the files, a Firestore blip here must not throw the
  // whole unlock away: an uncaught throw made the runtime fall through to the
  // human-review escalation, telling a client holding their CV "بنراجعها
  // دلوقتي" and booking nothing. Retry once; if it still fails, carry on to
  // the financial writes (independent — they may well succeed) and surface
  // the inconsistency loudly instead of pretending the unlock never happened.
  let bookkeepingError: string | undefined;
  try {
    await convRef.update(patch);
  } catch (firstErr) {
    try {
      await convRef.update(patch);
    } catch (retryErr) {
      bookkeepingError = retryErr instanceof Error ? retryErr.message : String(retryErr);
      console.error('[funnel/unlock-core] conversation patch failed TWICE after unlock', firstErr, retryErr);
      if (!sentToClient) {
        // Nothing was delivered and nothing was recorded — this genuinely is a
        // failed unlock; let the caller fall back to the human path.
        return { ok: false, status: 500, error: 'فشل تسجيل حالة الفتح', details: bookkeepingError };
      }
    }
  }

  // ── UNIFIED FINANCIALS (merge phase 2) ─────────────────────────────
  // The bridge unlock persisted, so the sale is REAL even if the WhatsApp send
  // failed above (the client owns the CV; a re-send costs nothing). Everything
  // here is best-effort and idempotent: deterministic ids + .create() mean a
  // retry updates the money instead of double-booking it.
  const taskDocId = `funnel_${conversationId}`;
  const displayId = String(Date.now());
  const vars = (conv.funnelState as { vars?: Record<string, string> } | undefined)?.vars || {};
  const templateKnown = Boolean(TEMPLATE_TASK_SERVICE[vars.cvTemplate || '']);
  const svc = TEMPLATE_TASK_SERVICE[vars.cvTemplate || ''] || TEMPLATE_TASK_SERVICE.ats;
  // Booking a gulf CV as "ATS" because a seed went missing is a silent lie in
  // the books — the enum forces SOME service type, so flag the guess loudly.
  const templateWarning = templateKnown
    ? ''
    : ' ⚠️ نوع القالب مش مسجل في حالة الفانل — النوع هنا تقديري، راجع المحادثة وصحّحه.';
  const svcLanguage = vars.cvLanguage === 'en' ? 'إنجليزي' : vars.cvLanguage === 'both' ? 'ثنائي (ع+E)' : 'عربي';
  const paymentStatus: 'paid' | 'partial' = balanceDue > 0 ? 'partial' : 'paid';
  const clientName = (typeof conv.clientName === 'string' && conv.clientName) || conversationId;
  const clientPhone = (typeof conv.clientPhone === 'string' && conv.clientPhone) || conversationId;
  const packageId = `funnel_${vars.cvTemplate || 'cv'}`;
  const packageName = `${svc.name} — تسليم فوري (الفانل)`;

  // Best-effort link to an existing client record — exact-match-only.
  let clientId: string | null = null;
  try {
    const cm = await db.collection('clients').where('phone', '==', clientPhone).limit(2).get();
    if (cm.size === 1) clientId = cm.docs[0].id;
  } catch { /* non-fatal */ }

  try {
    await db.collection('tasks').doc(taskDocId).create({
      taskId: displayId,
      clientName,
      clientPhone,
      ...(clientId ? { clientId } : {}),
      services: [{
        type: svc.type,
        language: svcLanguage,
        deliveryTime: '3 ساعات',
        notes: (sentToClient
          ? 'اتولّدت واتسلّمت أوتوماتيك من الفانل (PDF + Word على واتساب) — مفيش شغل مطلوب من مصمم. '
            + 'لو العميل طلب تعديل، افتح تاسك تعديل جديد واربطه بالمحادثة.'
          : '⚠️ الفتح اتسجل على الموقع لكن إرسال الملفات على واتساب فشل — العميل دفع ولسه مستلمش. '
            + 'ابعت الملفات من زر «تأكيد الدفع» في المحادثة (بيعيد الإرسال بأمان).') + templateWarning,
      }],
      financialCurrency: 'EGP',
      financialTotal: Math.round(quoted),
      financialPaid: paidTotal,
      financialRemaining: balanceDue,
      paymentStatus,
      ...(req.paymentMethod ? { paymentMethod: req.paymentMethod } : {}),
      lastPaymentAt: now,
      lastPaymentAmount: Math.round(amountEgp),
      lastPaymentSource: req.auto ? 'funnel-auto-unlock' : 'funnel-unlock',
      // Stamped at creation so payment-analyzer's apply-transaction treats the
      // receipt as already applied — the double-add path is closed by
      // construction, not by timing (same trick as night-sale).
      ...(req.receiptMessageId ? { appliedPaymentMessageIds: [req.receiptMessageId] } : {}),
      designerId: '',
      moderatorId: '',
      // Delivered → the product is already in the client's hands and this task
      // exists for the BOOKS (reports, payroll, revenue), not the work board.
      // Send failed → the money is real but the client is WAITING: keep the
      // task open and urgent so the morning board cannot miss it.
      status: sentToClient ? 'done' : 'new',
      priority: sentToClient ? 'medium' : 'high',
      taskDate: now,
      dueDate: now,
      notes: `⚡ بيع الفانل — ${packageName} | العميل دفع ${paidTotal} من ${Math.round(quoted)} ج.م`
        + (balanceDue > 0 ? ` (متبقي ${balanceDue} ج.م)` : '')
        + (sentToClient
          ? ` | التسليم تم أوتوماتيك${req.auto ? ' بعد تأكيد الإيصال آليًا' : ` بعد تأكيد ${req.byName}`}.`
          : ' | ⚠️ التسليم فشل — أعد الإرسال من بانر تأكيد الدفع.'),
      conversationId,
      conversationLinkSource: 'auto',
      hasUnlinkedPayment: true,
      isExternalTask: false,
      createdAt: now,
      updatedAt: now,
      createdBy: req.auto ? 'funnel-auto-unlock' : req.byName,
      createdVia: 'funnel-unlock',
    });
  } catch (err: unknown) {
    const code = (err as { code?: number | string })?.code;
    if (code === 6 || code === 'ALREADY_EXISTS' || /already exists/i.test(String((err as Error)?.message))) {
      // Second run on the same conversation (a retry after a failed send, or a
      // balance payment) — update the money, never mint a second task. A retry
      // that DID deliver this time also closes the task it left open.
      try {
        await db.collection('tasks').doc(taskDocId).update({
          financialPaid: paidTotal, financialRemaining: balanceDue, paymentStatus,
          lastPaymentAt: now, lastPaymentAmount: Math.round(amountEgp), updatedAt: now,
          ...(sentToClient ? {
            status: 'done',
            notes: `⚡ بيع الفانل — ${packageName} | مدفوع ${paidTotal} من ${Math.round(quoted)} ج.م | التسليم تم (بعد إعادة محاولة).`,
          } : {}),
        });
      } catch (updErr) { console.warn('[funnel/unlock-core] task money update failed (non-fatal):', updErr); }
    } else {
      console.warn('[funnel/unlock-core] task create failed (non-fatal — unlock already done):', err);
    }
  }

  try {
    await db.collection('sales').doc(taskDocId).create({
      clientName,
      clientPhone,
      conversationId,
      channel: 'cveeez',
      brandId: null,
      packageId,
      packageName,
      originalPrice: Math.round(quoted),
      promoCode: null,
      discount: 0,
      finalAmount: Math.round(quoted),
      currency: 'EGP',
      paymentStatus,
      paymentMethod: req.paymentMethod || null,
      notes: `⚡ بيع الفانل (${req.auto ? 'فتح أوتوماتيكي' : `تأكيد ${req.byName}`}) — التاسك ${displayId}` + templateWarning,
      createdBy: req.auto ? 'funnel-auto-unlock' : req.byName,
      createdByName: req.auto ? 'AI Funnel Unlock' : req.byName,
      createdAt: now,
      updatedAt: now,
    });
  } catch (err: unknown) {
    const code = (err as { code?: number | string })?.code;
    if (code === 6 || code === 'ALREADY_EXISTS' || /already exists/i.test(String((err as Error)?.message))) {
      try {
        await db.collection('sales').doc(taskDocId).update({ paymentStatus, updatedAt: now });
      } catch { /* non-fatal */ }
    } else {
      console.warn('[funnel/unlock-core] sale record failed (non-fatal):', err);
    }
  }

  try {
    await convRef.set({ linkedTaskId: taskDocId }, { merge: true });
  } catch { /* non-fatal */ }

  // قفل الحصرية على البايع (سياسة المالك، أغسطس 2026). الفانل بيحمل اسم المؤكِّد
  // مش uid، فالدالة بتاخد صاحب المحادثة الحالي — وهو الشخص الصح: هو اللي كان
  // ماسك العميل لحد ما دفع. فتح أوتوماتيكي على محادثة بتاعت الـAI ما بيقفلش،
  // عشان شيفت الصبح يقدر يلقط العميل.
  try {
    const { lockConversationOwnership } = await import('@/lib/whatsapp-firestore');
    await lockConversationOwnership({ conversationId, reason: 'funnel' });
  } catch (lockErr) { console.warn('[funnel/unlock-core] ownership lock failed (non-fatal):', lockErr); }

  // Meta CAPI Purchase — deduped by eventId, so a retry cannot double-fire.
  try {
    const { sendConversationPurchase } = await import('@/lib/whatsapp/purchase-capi');
    await sendConversationPurchase(conversationId, {
      value: Math.round(quoted),
      eventId: `sale_funnel_${conversationId}`,
      contentName: packageName,
      contentIds: [packageId],
    });
  } catch (capiErr) { console.warn('[funnel/unlock-core] CAPI purchase failed (non-fatal):', capiErr); }

  console.log(
    `[funnel/unlock-core] ${conversationId} doc=${docId} ${amountEgp}EGP by ${req.byName}`
    + ` (auto=${!!req.auto} delivered=${sentToClient} paid=${paidTotal}/${Math.round(quoted)})`,
  );

  return {
    ok: true,
    status: 200,
    docId,
    taskId: taskDocId,
    delivered: sentToClient,
    balanceDueEgp: balanceDue,
    renderError,
    sendError,
    bookkeepingError,
    magicLink: typeof conv.bridgeMagicLink === 'string' ? conv.bridgeMagicLink : undefined,
    expectedPriceEgp: quoted,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// The machine trigger — called by the funnel's receipt branch BEFORE escalating.
// ═══════════════════════════════════════════════════════════════════════════

export interface AutoUnlockParams {
  conversationId: string;
  waId: string;
  clientName?: string;
  mediaId: string;
  mediaMime?: string;
  /** The negotiated price of THIS conversation — resolvePipelinePrice(vars). */
  expectedPriceEgp: number;
  /** wamid of the receipt message (idempotency + audit). */
  receiptWamid?: string;
  /** Lets the runtime's burst logic know a message went out. */
  onSent?: () => void;
}

export type AutoUnlockResult =
  | { outcome: 'unlocked'; balanceDueEgp: number }
  /** Trust bar not met OR unlock failed — the caller MUST fall through to the
   *  existing human-review escalation, which is exactly what happened before
   *  this module existed. The auto path only ever ADDS a faster outcome. */
  | { outcome: 'declined'; reason: string };

export async function tryAutoUnlockFromReceipt(p: AutoUnlockParams): Promise<AutoUnlockResult> {
  const decline = (reason: string): AutoUnlockResult => {
    console.log(`[funnel/auto-unlock] ${p.conversationId}: ${reason} — human review`);
    return { outcome: 'declined', reason };
  };

  // OCR models read images; a PDF receipt (InstaPay exports) stays human.
  if (p.mediaMime && !p.mediaMime.startsWith('image/')) return decline('pdf_or_non_image_receipt');
  if (!Number.isFinite(p.expectedPriceEgp) || p.expectedPriceEgp < MIN_ACCEPTED_EGP) {
    return decline('no_valid_expected_price');
  }

  // Owner kill switch — the SAME one that governs night-sale, because it means
  // the same thing: "the machine may confirm money on its own". Fails CLOSED.
  try {
    const { getWhatsAppSettings } = await import('@/lib/whatsapp/settings');
    if (!(await getWhatsAppSettings()).nightSaleEnabled) return decline('night_sale_disabled');
  } catch {
    return decline('settings_unreadable');
  }

  // ── OCR the receipt ────────────────────────────────────────────────
  let data: import('@/lib/payment-analyzer').PaymentData | null = null;
  try {
    const api = await import('@/lib/whatsapp-api');
    const url = await api.getMediaUrl(p.mediaId);
    const buffer = await api.downloadMedia(url);
    const dataUrl = `data:${p.mediaMime || 'image/jpeg'};base64,${buffer.toString('base64')}`;
    const { extractReceiptData } = await import('@/lib/payment-analyzer');
    data = await extractReceiptData(dataUrl);
  } catch (err) {
    return decline(`ocr_failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!data || data.amount == null) return decline('no_amount_found');

  // ── Trust bar (night-sale's, plus the negotiated-price match) ──────
  const { isEgp, receiptClearlyOld, RECEIVER_WHITELIST } = await import('@/lib/night-sale');
  const amount = data.amount;
  if (data.confidence !== 'high') return decline(`confidence_${data.confidence}`);
  if (!isEgp(data.currency)) return decline(`currency_${data.currency}`);
  if (!Number.isFinite(amount) || amount < MIN_ACCEPTED_EGP || amount > MAX_ACCEPTED_EGP) {
    return decline(`amount_out_of_bounds_${amount}`);
  }
  const receiver = data.receiverName;
  if (receiver && receiver.trim().length >= 3 && !RECEIVER_WHITELIST.some((re) => re.test(receiver))) {
    return decline(`receiver_not_ours: ${receiver}`);
  }
  if (receiptClearlyOld(data.date)) return decline(`receipt_old: ${data.date}`);

  // FULL payment only. The preview is this flow's deposit — a partial amount
  // is a negotiation, and negotiations belong to people.
  const expected = p.expectedPriceEgp;
  const withinTolerance = Math.abs(amount - expected) / expected <= 0.05;
  if (!withinTolerance && amount < expected) {
    return decline(`amount_short_${amount}_vs_${expected}`);
  }

  // Transaction-id replay: the SAME transfer resent as a fresh photo carries
  // the same reference. Fail CLOSED on money.
  const db = getAdminDb();
  const txnId = (data.transactionId || '').trim();
  if (txnId.length >= 4) {
    try {
      const seen = await db.collection('payment_verifications')
        .where('transactionId', '==', txnId).limit(1).get();
      if (!seen.empty) return decline(`txn_replay_${txnId}`);
    } catch {
      return decline('txn_dedup_check_failed');
    }
  }

  // ── Unlock ─────────────────────────────────────────────────────────
  // The flag is performCvUnlock's precondition AND the safety net: if anything
  // past this point fails, the client is already sitting in the human review
  // queue with their money acknowledged — never dropped on the floor.
  const convRef = db.collection('whatsapp_conversations').doc(p.conversationId);
  await convRef.set({ awaitingPaymentReview: true }, { merge: true });

  const paymentRef = txnId.length >= 4 ? txnId : `auto-${(p.receiptWamid || String(Date.now())).slice(-24)}`;
  const res = await performCvUnlock({
    conversationId: p.conversationId,
    paymentRef,
    amountEgp: Math.round(amount),
    byName: 'AI Auto-Unlock',
    auto: true,
    paymentMethod: data.paymentMethod || null,
    receiptMessageId: p.receiptWamid || null,
  });

  if (!res.ok || !res.delivered) {
    // Unlock or send failed AFTER a verified receipt — the caller escalates on
    // the normal path and the moderator delivers by hand. Nothing was promised
    // to the client yet, so the conditional "لو دي إيصال الدفع بنراجعها" reply
    // stays honest.
    return decline(`unlock_failed: ${res.error || res.sendError || 'send_failed'}`);
  }

  // ── Success: confirm, record, tell the team ────────────────────────
  const now = Timestamp.now();

  // Tell the parallel AI reply pipeline this turn is handled — same stamp
  // night-sale uses, read by ai-handler's pre-send guard.
  try {
    await convRef.set({ paymentHandledAt: now, updatedAt: now }, { merge: true });
  } catch { /* non-fatal */ }

  try {
    const { sendTextMessage } = await import('@/lib/whatsapp-api');
    const { saveOutboundMessage } = await import('@/lib/whatsapp/messages');
    // No "المتبقي X ج.م" line here on purpose: the auto path only fires on a
    // FULL match, so any non-zero balance is a ≤5% tolerance artifact (fees,
    // rounding) that the trust bar already accepted — dunning a client for
    // 10 EGP right after they bought is noise. The books stay exact
    // (funnelBalanceDueEgp), the message stays gracious.
    const confirm = `✅ تم تأكيد الدفع (${Math.round(amount)} ج.م) — ألف مبروك يا فندم! 🎉\nلو حبيت أي تعديل على السيرة ابعتلي هنا 🤍`;
    const sentId = await sendTextMessage(p.waId, confirm);
    // `ai-` prefix required — see the sentBy comment in performCvUnlock.
    await saveOutboundMessage({ to: p.waId, type: 'text', content: { text: confirm }, waMessageId: sentId, sentBy: 'ai-funnel-unlock' });
    p.onSent?.();
  } catch (err) { console.warn('[funnel/auto-unlock] confirm message failed (non-fatal):', err); }

  // Audit record — ALSO what makes the transactionId replay check above work
  // for the NEXT receipt carrying this reference.
  try {
    await db.collection('payment_verifications').add({
      conversationId: p.conversationId,
      messageId: p.receiptWamid || null,
      imageUrl: null,
      clientPhone: p.waId,
      clientName: p.clientName || '',
      extractedAmount: amount,
      currency: data.currency,
      confidence: data.confidence,
      paymentMethod: data.paymentMethod || null,
      transactionId: txnId || null,
      senderName: data.senderName || null,
      receiverName: data.receiverName || null,
      matchedTaskId: `funnel_${p.conversationId}`,
      matchedTaskDisplayId: null,
      amountMatch: true,
      autoApplied: true,
      status: 'matched',
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) { console.warn('[funnel/auto-unlock] payment_verifications write failed (non-fatal):', err); }

  // Team visibility: the same channels night-sale uses.
  try {
    const { sendPushToUsers } = await import('@/lib/push-fcm');
    await sendPushToUsers({
      userIds: [],
      title: '⚡ الفانل سلّم لوحده',
      body: `${p.clientName || p.waId} دفع ${Math.round(amount)} ج.م والسيرة اتبعتت أوتوماتيك (PDF + Word)`,
      conversationId: p.conversationId,
      event: 'whatsapp_low_confidence',
      includeAdmins: true,
    });
  } catch { /* non-fatal */ }
  try {
    const admins = await db.collection('users').where('role', '==', 'admin').limit(3).get();
    for (const a of admins.docs) {
      await db.collection('notifications').add({
        userId: a.id,
        title: res.bookkeepingError ? '🚨 تسليم أوتوماتيكي — فشل تسجيل الحالة' : '⚡ تسليم أوتوماتيكي من الفانل',
        message: res.bookkeepingError
          // The files reached the client but the conversation-state write failed —
          // whoever opens this must NOT re-deliver; the thread just needs its
          // flags fixed by hand.
          ? `${p.clientName || p.waId} دفع ${Math.round(amount)} ج.م والملفات وصلته فعلًا، لكن تسجيل حالة المحادثة فشل (${res.bookkeepingError.slice(0, 120)}) — راجع المحادثة وصحّح العلامات يدويًا، ومتبعتش الملفات تاني.`
          : `${p.clientName || p.waId} دفع ${Math.round(amount)} ج.م واستلم سيرته فورًا (PDF + Word) — البيع والتاسك اتسجلوا تلقائيًا.`,
        type: 'payment',
        link: `/dashboard/tasks/funnel_${p.conversationId}`,
        isRead: false,
        createdAt: now,
      });
    }
  } catch { /* non-fatal */ }
  try {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    await db.collection('ai_night_activity').doc(day).set({
      salesClosed: FieldValue.increment(1),
      salesRevenue: FieldValue.increment(Math.round(amount)),
      updatedAt: now,
    }, { merge: true });
  } catch { /* non-fatal */ }

  console.log(`[funnel/auto-unlock] ✅ ${p.conversationId}: verified ${amount} EGP and delivered automatically`);
  return { outcome: 'unlocked', balanceDueEgp: res.balanceDueEgp || 0 };
}
