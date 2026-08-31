/**
 * NIGHT-SALE LAST MILE — a NEW customer pays while nobody is awake, and the order still opens.
 *
 * Before this module the receipt pipeline could only match a payment to an EXISTING task with an
 * outstanding balance. A brand-new night customer has no task yet, so their receipt fell through
 * to "جاري مراجعة الدفعة" and sat until morning — the AI sold, collected, and then dropped the
 * order on the floor. This closes that gap: when the receipt is trustworthy AND the amount lines
 * up with what this conversation was actually quoted, the system opens the task, records the
 * sale, confirms to the client, asks for their CV data, and alerts the team.
 *
 * Trust bar (ALL required — anything less falls back to the morning-review path unchanged):
 *   1. OCR confidence 'high' and currency EGP.
 *   2. The amount matches something REAL: a price this conversation was quoted (±5%), a 50%
 *      deposit of one (±5%), or an exact official catalog price. A number that matches nothing
 *      creates nothing.
 *   3. The conversation exists and is not opted out.
 *
 * Idempotency: the task and sale docs use a DETERMINISTIC id derived from the WhatsApp message id
 * of the receipt image, written with .create(). A webhook redelivery hits ALREADY_EXISTS, returns
 * the existing task, and sends nothing twice. financialPaid is stamped at creation together with
 * appliedPaymentMessageIds, so payment-analyzer's own apply-transaction sees the receipt as
 * already applied and cannot double-add it.
 */

import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { SALE_PACKAGES } from './pricing-config';

const AMOUNT_TOLERANCE = 0.05;

export interface NightSaleResult {
  taskId: string;           // Firestore doc id
  taskDisplayId: string;    // human-facing id
  packageName: string;
  total: number;
  paid: number;
  remaining: number;
  paymentStatus: 'paid' | 'partial';
  duplicate: boolean;       // true = this receipt already created the task earlier (retry)
}

/** Firestore doc ids allow most chars but not '/'; wamids can be long — cap defensively. */
function receiptDocId(messageId: string): string {
  return `night_${messageId.replace(/\//g, '_').slice(0, 400)}`;
}

const within = (actual: number, expected: number, tol = AMOUNT_TOLERANCE): boolean =>
  expected > 0 && Math.abs(actual - expected) / expected <= tol;

interface AmountMatch {
  total: number;
  packageId: string;
  packageName: string;
  kind: 'quoted_full' | 'quoted_deposit' | 'catalog';
  /** True when the price does NOT map to exactly one catalog package — the name is a guess. */
  ambiguous: boolean;
  /** Set when the amount ALSO reads as a 50% deposit of another quoted price — flagged for review. */
  depositAlternative?: number;
}

/** Non-legacy catalog packages at exactly this price. 500 EGP maps to FIVE different services. */
const packagesAt = (price: number) => SALE_PACKAGES.filter((p) => p.group !== 'قديمة' && p.price === price);

/**
 * Does this receipt amount correspond to something real for THIS conversation?
 * Priority: full quoted price → 50% deposit of a quoted price → exact official catalog price.
 *
 * NAMING IS SEPARATE FROM MATCHING. A quoted price is whatever the AI negotiated — 150 can be a
 * discounted brand-new ATS CV, while the catalog's only 150 item is the CV *edit*. Claiming the
 * catalog name for a negotiated price told a customer they bought the wrong product. So: the
 * package name is only trusted when the price maps to exactly ONE catalog item, it is marked
 * ambiguous otherwise, and the client-facing confirmation never states a package name at all.
 */
function matchAmount(amount: number, quoted: number[]): AmountMatch | null {
  const resolve = (price: number): { packageId: string; packageName: string; ambiguous: boolean } => {
    const candidates = packagesAt(price);
    if (candidates.length === 1) return { packageId: candidates[0].id, packageName: candidates[0].name, ambiguous: false };
    return { packageId: 'custom', packageName: `خدمة بسعر ${price} ج.م — حدد الباقة من المحادثة`, ambiguous: true };
  };
  // The same amount can read as a FULL price of one quoted item and a 50% DEPOSIT of another
  // (menu [250, 500] and the client pays 250). Full wins — clients overwhelmingly pay the price
  // of the package they chose — but the alternative is surfaced on the task for morning review.
  const depositAlt = quoted.find((q) => within(amount, q / 2) && !within(amount, q));
  for (const q of quoted) {
    if (within(amount, q)) {
      return { total: q, ...resolve(q), kind: 'quoted_full', ...(depositAlt ? { depositAlternative: depositAlt } : {}) };
    }
  }
  for (const q of quoted) {
    if (within(amount, q / 2)) {
      return { total: q, ...resolve(q), kind: 'quoted_deposit' };
    }
  }
  const catalog = packagesAt(amount);
  if (catalog.length >= 1) {
    return {
      total: amount,
      ...(catalog.length === 1
        ? { packageId: catalog[0].id, packageName: catalog[0].name, ambiguous: false }
        : { packageId: 'custom', packageName: `خدمة بسعر ${amount} ج.م — حدد الباقة من المحادثة`, ambiguous: true }),
      kind: 'catalog',
    };
  }
  return null;
}

/** Map a sold package onto the dashboard's Service shape (type/language enums from types/task.ts). */
function packageToService(packageName: string): { type: string; language: string } {
  const n = packageName;
  // Gulf CVs are bilingual by construction ("مزدوجة اللغة") even though the name lacks "لغتين".
  const language = /لغتين|ع\+إن|عربي\s*\+\s*إنجليزي|مزدوجة اللغة/.test(n) ? 'ثنائي (ع+E)' : 'عربي';
  let type = 'سيرة ذاتية (ATS)';
  if (/Standard/i.test(n) && !/ATS/i.test(n)) type = 'سيرة ذاتية (Standard)';
  else if (/تعديل|تحسين سيرة/.test(n)) type = 'تعديل/تحسين السيرة';
  else if (/Europass/i.test(n)) type = 'سيرة ذاتية بنمط Europass';
  else if (/Gulf|الخليج/i.test(n)) type = 'سيرة ذاتية بنمط الخليج';
  else if (/LinkedIn|لينكد/i.test(n) && !/ATS|CV/i.test(n)) type = 'تحسين بروفايل لينكدإن';
  // Landing Pages have no ServiceType of their own — the portfolio bucket is the closest home.
  else if (/Portfolio|بورتفوليو|Landing/i.test(n)) type = 'بورتفوليو أعمال';
  else if (/10 مواقع/.test(n)) type = 'تنسيق وتجهيز 10 مواقع توظيف';
  return { type, language };
}

/** OCR returns the currency in many spellings — Arabic included. Normalize before comparing.
 *  Exported: the funnel's auto-unlock (unlock-core.ts) applies the SAME trust bar. */
export function isEgp(currency: string | null | undefined): boolean {
  const c = (currency || 'EGP').trim();
  if (/جنيه|ج\.?\s*م/.test(c)) return true;
  return ['EGP', 'LE', 'L.E', 'L.E.', 'EGP.'].includes(c.toUpperCase());
}

/**
 * Best-effort staleness check on the OCR'd receipt date. Formats vary wildly, so this only
 * rejects when it can CONFIDENTLY parse a date that is clearly old — an unparseable date is
 * not evidence of anything and must not block a fresh legitimate receipt.
 */
export function receiptClearlyOld(dateStr: string | null | undefined, maxAgeDays = 7): boolean {
  if (!dateStr) return false;
  const normalized = dateStr.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  let ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) {
    const m = normalized.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/); // dd/mm/yyyy
    if (!m) return false;
    ms = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime();
    if (!Number.isFinite(ms)) return false;
  }
  // Future dates = parse garbage → not evidence. Only a confidently-past date rejects.
  const age = Date.now() - ms;
  return age > maxAgeDays * 86_400_000 && age < 5 * 365 * 86_400_000;
}

/** The only legitimate receiver identities on our official wallets/InstaPay. */
export const RECEIVER_WHITELIST = [/خليفه|خليفة/, /alkharfy/i, /عمرو\s*خلف/];

export async function autoCreateTaskFromReceipt(params: {
  conversationId: string;
  messageId: string;
  clientName: string;
  clientPhone: string;
  amount: number;
  currency: string;
  confidence: string;
  paymentMethod?: string | null;
  transactionId?: string | null;
  receiptDate?: string | null;
  receiverName?: string | null;
}): Promise<NightSaleResult | null> {
  const {
    conversationId, messageId, clientName, clientPhone, amount, currency, confidence,
    paymentMethod, transactionId, receiptDate, receiverName,
  } = params;
  const db = getFirestore();

  // ── Trust bar ──────────────────────────────────────────────────────────────
  if (confidence !== 'high') return null;
  if (!isEgp(currency)) return null; // foreign transfer → human
  if (!Number.isFinite(amount) || amount < 100) return null;
  if (!clientPhone) return null;

  // Owner kill switch (settings page) — off means every receipt goes to morning review,
  // without touching the rest of the AI.
  try {
    const { getWhatsAppSettings } = await import('./whatsapp/settings');
    if (!(await getWhatsAppSettings()).nightSaleEnabled) {
      console.log('[night-sale] disabled via settings — morning review');
      return null;
    }
  } catch (setErr) {
    // Fail CLOSED on money: unreadable settings cost a delayed confirmation, never a booking.
    console.warn('[night-sale] settings unreadable — morning review', setErr);
    return null;
  }

  // Receiver check: when OCR extracted who RECEIVED the money and it is not one of our wallets,
  // this is a screenshot of someone else's transfer — the laziest possible fake. Missing/blank
  // receiver proceeds (OCR frequently misses it on real receipts).
  if (receiverName && receiverName.trim().length >= 3 && !RECEIVER_WHITELIST.some((re) => re.test(receiverName))) {
    console.warn(`[night-sale] ${conversationId}: receiver "${receiverName}" is not one of our wallets — morning review`);
    return null;
  }
  // Stale receipt: a re-photographed old transfer must not book a new sale.
  if (receiptClearlyOld(receiptDate)) {
    console.warn(`[night-sale] ${conversationId}: receipt date "${receiptDate}" is clearly old — morning review`);
    return null;
  }

  const convSnap = await db.collection('whatsapp_conversations').doc(conversationId).get();
  if (!convSnap.exists) return null;
  const conv = convSnap.data() || {};
  if (conv.optedOut === true) return null;

  // FUNNEL conversations are OUT. The funnel sells its own unlock at the conversation's
  // NEGOTIATED price with its own delivery path (auto-unlock → staff banner fallback), and its
  // receipt branch already handled this exact image. Without this guard the payment could match
  // a catalog price and book a WRONG task on top of the funnel's own — double-booked and
  // mislabeled.
  const funnelState = conv.funnelState as { stepId?: string; completedAt?: unknown } | undefined;
  if ((funnelState?.stepId && !funnelState.completedAt) || conv.awaitingPaymentReview === true) {
    console.log(`[night-sale] ${conversationId}: active funnel/payment-review — funnel path owns this receipt`);
    return null;
  }

  // ONE auto-sale per conversation per 24h. A second, DIFFERENT screenshot from the same customer
  // (accidental re-send, or the same transfer re-photographed → different wamid, so the doc-id
  // idempotency cannot see it) must not open a second order. Real second purchases within a day
  // exist but are rare — they go to morning review, which costs a delay, not money.
  const lastNightSaleMs = (conv.nightSaleAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
  if (lastNightSaleMs && Date.now() - lastNightSaleMs < 24 * 3600_000) {
    console.warn(`[night-sale] ${conversationId}: already auto-booked ${Math.round((Date.now() - lastNightSaleMs) / 60000)}m ago — morning review for this receipt`);
    return null;
  }

  // Transaction-id replay: the SAME transfer resent as a fresh photo carries the same reference
  // number. payment_verifications stores every analyzed receipt's transactionId, so a hit here
  // means this money was already processed once.
  if (transactionId && transactionId.trim().length >= 4) {
    try {
      const seen = await db.collection('payment_verifications')
        .where('transactionId', '==', transactionId.trim()).limit(1).get();
      if (!seen.empty) {
        console.warn(`[night-sale] ${conversationId}: transactionId ${transactionId} already processed — morning review`);
        return null;
      }
    } catch (txErr) {
      // Fail CLOSED on money: if we cannot verify the reference is fresh, a human should look.
      console.warn('[night-sale] transactionId dedup check failed — morning review', txErr);
      return null;
    }
  }

  const quotedRaw = Array.isArray(conv.lastQuotedAmounts) ? conv.lastQuotedAmounts : [];
  const quoted = quotedRaw.filter((n: unknown): n is number => typeof n === 'number' && n >= 100 && n <= 5000);
  const match = matchAmount(amount, quoted);
  if (!match) {
    console.log(`[night-sale] ${conversationId}: amount ${amount} matches no quote (${quoted.join(',') || 'none'}) and no catalog price — leaving for morning review`);
    return null;
  }

  const now = Timestamp.now();
  const paid = Math.min(amount, match.total);
  const remaining = Math.max(0, match.total - paid);
  const paymentStatus: 'paid' | 'partial' = remaining <= 1e-9 ? 'paid' : 'partial';
  const taskDocId = receiptDocId(messageId);
  const taskRef = db.collection('tasks').doc(taskDocId);
  const displayId = String(Date.now());
  const svc = packageToService(match.packageName);

  // Best-effort link to an existing client record — exact-match-only, same rule as MCP create_task
  // (phone formats vary across the app; ambiguity must not attach the order to the wrong person).
  let clientId: string | null = null;
  try {
    const cm = await db.collection('clients').where('phone', '==', clientPhone).limit(2).get();
    if (cm.size === 1) clientId = cm.docs[0].id;
  } catch { /* non-fatal */ }

  // ── Create the task (atomic; the doc id IS the idempotency key) ────────────
  try {
    await taskRef.create({
      taskId: displayId,
      clientName: (clientName || conv.clientName || clientPhone).toString().trim(),
      clientPhone,
      ...(clientId ? { clientId } : {}),
      services: [{
        type: svc.type,
        language: svc.language,
        deliveryTime: '24 ساعة',
        notes: `أُنشئت تلقائيًا من إيصال دفع (${match.kind === 'quoted_deposit' ? 'عربون 50%' : 'دفع كامل'}) — راجع المحادثة المرتبطة للتفاصيل والبيانات.`
          + (match.ambiguous ? ' ⚠️ نوع الخدمة تقديري — السعر بيطابق أكتر من باقة، حدد الصح من المحادثة.' : '')
          + (match.depositAlternative ? ` ⚠️ المبلغ ممكن يكون كمان عربون 50% لباقة ${match.depositAlternative} ج.م — اتأكد من المحادثة.` : ''),
      }],
      financialCurrency: 'EGP',
      financialTotal: match.total,
      financialPaid: paid,
      financialRemaining: remaining,
      paymentStatus,
      ...(paymentMethod ? { paymentMethod } : {}),
      lastPaymentAt: now,
      lastPaymentAmount: paid,
      lastPaymentSource: 'ai-night-sale',
      // Stamped at creation so payment-analyzer's own apply-transaction treats this receipt as
      // already applied — the double-add path is closed by construction, not by timing.
      appliedPaymentMessageIds: [messageId],
      designerId: '',
      moderatorId: typeof conv.assignedModerator === 'string' && conv.assignedModerator !== 'AI' ? conv.assignedModerator : '',
      status: 'new',
      priority: 'high', // a paid customer waiting overnight goes to the front of the morning board
      taskDate: now,
      dueDate: Timestamp.fromMillis(now.toMillis() + 24 * 3600_000),
      notes: `🌙 بيع ليلي أوتوماتيكي — ${match.packageName} | العميل دفع ${paid} من ${match.total} ج.م` +
        (paymentStatus === 'partial' ? ` (متبقي ${remaining} عند الاستلام)` : '') +
        '. البيانات في المحادثة المرتبطة.',
      conversationId,
      // 'auto' — the declared union is 'manual' | 'auto' | null; provenance lives in createdVia.
      conversationLinkSource: 'auto',
      // Paid via a WhatsApp receipt, not a linked SMS-payment record — that is exactly what the
      // admin «غير مربوطة» reconciliation view exists to surface (QuickCreate sets the same flag
      // for any paid task without a linked sms_payment).
      hasUnlinkedPayment: true,
      isExternalTask: false,
      createdAt: now,
      updatedAt: now,
      createdBy: 'ai-night-sale',
      createdVia: 'ai-night-sale',
    });
  } catch (err: unknown) {
    const code = (err as { code?: number | string })?.code;
    if (code === 6 || code === 'ALREADY_EXISTS' || /already exists/i.test(String((err as Error)?.message))) {
      // Webhook redelivery — the first run did everything. Return the existing task, send nothing.
      const existing = await taskRef.get();
      const t = existing.data() || {};
      return {
        taskId: taskDocId,
        taskDisplayId: (t.taskId as string) || displayId,
        packageName: match.packageName,
        total: Number(t.financialTotal) || match.total,
        paid: Number(t.financialPaid) || paid,
        remaining: Number(t.financialRemaining) || remaining,
        paymentStatus: (t.paymentStatus as 'paid' | 'partial') || paymentStatus,
        duplicate: true,
      };
    }
    console.error('[night-sale] task create failed:', err);
    return null; // fall back to morning review
  }

  // ── Everything below is best-effort: the task exists, so a failure here must not undo it ──

  // Sale record (same shape as /api/whatsapp/register-sale), same idempotency key.
  try {
    await db.collection('sales').doc(taskDocId).create({
      clientName: clientName || conv.clientName || null,
      clientPhone,
      conversationId,
      channel: 'cveeez',
      brandId: null,
      packageId: match.packageId,
      packageName: match.packageName,
      originalPrice: match.total,
      promoCode: null,
      discount: 0,
      finalAmount: match.total,
      currency: 'EGP',
      paymentStatus,
      paymentMethod: paymentMethod || null,
      notes: `🌙 بيع ليلي أوتوماتيكي (${match.kind}) — التاسك ${displayId}`,
      createdBy: 'ai-night-sale',
      createdByName: 'AI Night Sale',
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) { console.warn('[night-sale] sale record failed (non-fatal):', err); }

  // Conversation: purchased tag + task link + the three coordination stamps —
  //  nightSaleAt      → the one-auto-sale-per-24h guard above
  //  paymentHandledAt → tells the parallel AI reply pipeline to stay silent on this turn
  try {
    const { FieldValue } = await import('firebase-admin/firestore');
    await convSnap.ref.set({
      tags: FieldValue.arrayUnion('purchased'),
      linkedTaskId: taskDocId,
      nightSaleTaskId: taskDocId,
      nightSaleAt: now,
      paymentHandledAt: now,
      updatedAt: now,
    }, { merge: true });
  } catch { /* non-fatal */ }

  // قفل الحصرية — بس لو المحادثة عليها مودريتور بشري. بيع الليل الأوتوماتيكي
  // غالبًا بيحصل على محادثة بتاعت الـAI، ووقتها **مفيش قفل** عن قصد: شيفت الصبح
  // هو اللي المفروض يستلم العميل ده، وقفله على الـAI كان هيخفيه عنهم.
  try {
    const { lockConversationOwnership } = await import('./whatsapp-firestore');
    await lockConversationOwnership({ conversationId, reason: 'night-sale' });
  } catch (lockErr) { console.warn('[night-sale] ownership lock failed (non-fatal):', lockErr); }

  // Meta CAPI Purchase — register-sale fires this for every human-registered sale; night sales
  // must not be invisible to ads optimization. Best-effort, deduped upstream via sale_<id>.
  try {
    const { sendConversationPurchase } = await import('./whatsapp/purchase-capi');
    await sendConversationPurchase(conversationId);
  } catch (capiErr) { console.warn('[night-sale] CAPI purchase failed (non-fatal):', capiErr); }

  // Client messages: ONE confirmation, then the data request (with the data-checklist image when
  // the library has it). Wording is careful: confirm what happened, state the next step, and for
  // a deposit state the remaining amount plainly so morning never has to walk anything back.
  try {
    const { sendTextMessage, sendImageMessage } = await import('./whatsapp-api');
    const { saveOutboundMessage } = await import('./whatsapp-firestore');

    // NO package name here on purpose: for a negotiated price the name is an internal guess
    // (150 can be a discounted new ATS CV while the catalog's only 150 item is the CV *edit*),
    // and confirming the wrong product by name is worse than confirming none — the client knows
    // exactly what they just agreed to buy.
    const confirmMsg = paymentStatus === 'paid'
      ? `✅ تم تأكيد الدفع (${paid} ج.م) — تمام يا فندم!\nحجزنا طلب حضرتك وهيبدأ الشغل فور استلام بياناتك.`
      : `✅ تم تأكيد استلام العربون (${paid} ج.م من إجمالي ${match.total}) — تمام يا فندم!\nحجزنا طلب حضرتك، والمتبقي ${remaining} ج.م عند الاستلام.`;

    const dataAsk = 'عشان نبدأ فورًا، ابعتلنا هنا:\n' +
      '1️⃣ الاسم بالكامل\n2️⃣ رقم التواصل والإيميل\n3️⃣ المؤهل والخبرات (أو CV قديم لو موجود)\n' +
      '4️⃣ المهارات واللغات\n5️⃣ الوظيفة المستهدفة\n\nولو حضرتك بعت البيانات قبل كده اكتب "تم" وبس 🙏';

    const wa1 = await sendTextMessage(clientPhone, confirmMsg);
    await saveOutboundMessage({ to: clientPhone, type: 'text', content: { text: confirmMsg }, waMessageId: wa1, sentBy: 'ai-night-sale' });

    // Data-checklist image if the library holds one; text fallback otherwise.
    let sentImage = false;
    try {
      const { listMediaLibrary } = await import('./media-library');
      const items = await listMediaLibrary('global');
      const checklist = items.find((i) => i.name.includes('البيانات المطلوبة') && (i.mimeType || '').startsWith('image/'));
      if (checklist) {
        const wa2 = await sendImageMessage(clientPhone, checklist.r2Url, dataAsk);
        await saveOutboundMessage({
          to: clientPhone, type: 'image',
          content: { text: dataAsk, caption: dataAsk, mediaUrl: checklist.r2Url, mimeType: checklist.mimeType, fileName: checklist.name },
          waMessageId: wa2, sentBy: 'ai-night-sale',
        });
        sentImage = true;
      }
    } catch { /* fall through to text */ }
    if (!sentImage) {
      const wa2 = await sendTextMessage(clientPhone, dataAsk);
      await saveOutboundMessage({ to: clientPhone, type: 'text', content: { text: dataAsk }, waMessageId: wa2, sentBy: 'ai-night-sale' });
    }
  } catch (err) { console.warn('[night-sale] client messaging failed (non-fatal):', err); }

  // Team visibility: bell notifications + push to admins, and the per-day night counter.
  try {
    const { sendPushToUsers } = await import('./push-fcm');
    await sendPushToUsers({
      userIds: [],
      title: '🌙 بيع ليلي — تاسك جديد اتفتح أوتوماتيك',
      body: `${clientName || clientPhone} دفع ${paid} ج.م (${match.packageName}) والتاسك ${displayId} جاهز للتوزيع`,
      conversationId,
      event: 'whatsapp_low_confidence',
      includeAdmins: true,
    });
  } catch { /* non-fatal */ }
  try {
    const admins = await db.collection('users').where('role', '==', 'admin').limit(3).get();
    for (const a of admins.docs) {
      await db.collection('notifications').add({
        userId: a.id,
        title: '🌙 بيع ليلي أوتوماتيكي',
        message: `تم إنشاء التاسك ${displayId} تلقائيًا — ${clientName || clientPhone} | ${match.packageName} | مدفوع ${paid}/${match.total} ج.م. محتاج تعيين مصمم.`,
        type: 'payment',
        link: `/dashboard/tasks/${taskDocId}`,
        isRead: false,
        createdAt: now,
      });
    }
  } catch { /* non-fatal */ }
  try {
    const { FieldValue } = await import('firebase-admin/firestore');
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    await db.collection('ai_night_activity').doc(day).set({
      salesClosed: FieldValue.increment(1),
      salesRevenue: FieldValue.increment(paid),
      updatedAt: now,
    }, { merge: true });
  } catch { /* non-fatal */ }

  console.log(`[night-sale] ✅ ${conversationId}: task ${displayId} created (${match.packageName}, ${paid}/${match.total}, ${match.kind})`);
  return { taskId: taskDocId, taskDisplayId: displayId, packageName: match.packageName, total: match.total, paid, remaining, paymentStatus, duplicate: false };
}
