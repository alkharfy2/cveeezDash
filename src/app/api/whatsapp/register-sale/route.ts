import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getDb, Timestamp } from '@/lib/whatsapp/db';
import { sendConversationPurchase } from '@/lib/whatsapp/purchase-capi';

// POST /api/whatsapp/register-sale — create a sale (Admin SDK, bypasses the
// client-write rules that were silently blocking the dialog) + fire the CAPI
// Purchase deduped by the sale id.
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  try {
    const b = await request.json();
    const {
      clientName, clientPhone, conversationId, packageId, packageName,
      originalPrice, promoCode, discount, finalAmount, currency,
      paymentStatus, paymentMethod, notes, createdBy, createdByName,
      channel, brandId,
    } = b;

    if (!packageId || !conversationId) {
      return NextResponse.json({ error: 'packageId و conversationId مطلوبان' }, { status: 400 });
    }

    // ── Funnel double-booking guard (merge phase 2) ────────────────────────
    // The funnel books its own sale at unlock (sales/funnel_<conversationId>).
    // A moderator registering the same money by hand — because they saw the
    // receipt in the inbox — used to create a SECOND sale and a second CAPI
    // Purchase. Block while funnel money is in flight or freshly booked;
    // best-effort (a read failure must not stop a human registering a real
    // sale — a rare duplicate is recoverable, a blocked sale is lost data).
    try {
      const convSnap = await getDb().collection('whatsapp_conversations').doc(String(conversationId)).get();
      const c = convSnap.data() || {};
      const fVars = (c.funnelState as { vars?: Record<string, string> } | undefined)?.vars || {};
      if (c.awaitingPaymentReview === true || fVars.__awaitingPayment === '1') {
        return NextResponse.json({
          error: 'المحادثة دي فيها دفع للفانل تحت المراجعة — أكّد الدفع من بانر «تأكيد الدفع» في المحادثة بدل تسجيل بيع يدوي، عشان البيع مايتسجلش مرتين.',
        }, { status: 409 });
      }
      const paidAtMs = (c.funnelPaidAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
      if (c.funnelCvDelivered === true && paidAtMs && Date.now() - paidAtMs < 24 * 3600_000) {
        return NextResponse.json({
          error: 'الفانل سجّل البيع ده تلقائيًا من أقل من ٢٤ ساعة (البيع والتاسك موجودين بالفعل) — لو دي بيعة تانية جديدة فعلًا، سجّلها بعد مراجعة سجل المبيعات.',
          existingSaleId: `funnel_${conversationId}`,
        }, { status: 409 });
      }
    } catch { /* guard is best-effort */ }

    const now = Timestamp.now();
    const ref = await getDb().collection('sales').add({
      clientName: clientName || null,
      clientPhone: clientPhone || null,
      conversationId,
      // Transport + gateway brand — so multi-brand gateway sales are attributable
      // per brand in revenue/reports (null for official channels).
      channel: channel || null,
      brandId: brandId || null,
      packageId,
      packageName: packageName || packageId,
      originalPrice: Number(originalPrice) || 0,
      promoCode: promoCode || null,
      discount: Number(discount) || 0,
      finalAmount: Number(finalAmount) || 0,
      currency: currency || 'EGP',
      paymentStatus: paymentStatus || 'pending',
      paymentMethod: paymentMethod || null,
      notes: notes || null,
      createdBy: createdBy || null,
      createdByName: createdByName || null,
      createdAt: now,
      updatedAt: now,
    });

    // ── قفل الملكية على البايع (سياسة الحصرية، أغسطس 2026) ──────────────────
    // من دلوقتي المحادثة دي بتاعت المودريتور ده وحده: مش هتتعاد توزيعها تلقائيًا،
    // ومش هتظهر لأي مودريتور تاني، ولو هو مش أونلاين رسايل العميل بتتحوّل لواتساب
    // بتاعه بدل ما تتفتح لباقي الفريق.
    //
    // بنقفل على `createdBy` (اللي سجّل البيع فعلاً) مش على `assignedModerator`:
    // البيع ممكن يتسجّل من واحد غير المعيّن حاليًا — وقتها البايع هو صاحب الحق،
    // وده كمان بيصلّح التعيين لو كان لسه على 'AI' من الليل.
    //
    // best-effort عن قصد: البيع اتسجّل خلاص وفلوس العميل اتحسبت، ففشل القفل
    // ما يصحّش يرجّع خطأ للبايع ويخلّيه يسجّل البيع تاني.
    const owner = String(createdBy || '').trim();
    if (owner) {
      try {
        await getDb().collection('whatsapp_conversations').doc(String(conversationId)).set({
          ownerModerator: owner,
          ownerModeratorName: createdByName || null,
          ownerLocked: true,
          ownerLockedAt: now,
          ownerLockedReason: 'sale',
          assignedModerator: owner,
          assignedModeratorName: createdByName || null,
          // المحادثة بقت لبني آدم — الـAI ما يكملش رد فوقه.
          assignedToAi: false,
          // مقفولة = عمرها ما تتعرض كـ«محتاجة تغطية» لباقي الفريق. لو سبناها true
          // من رسالة قديمة، القفل كان هيبقى شكلي: هي مقفولة بس لسه بتظهر للكل.
          needsCoverage: false,
          coverageSince: null,
          updatedAt: now,
        }, { merge: true });
      } catch (lockErr) {
        console.error(`[register-sale] ownership lock failed for ${conversationId}:`, lockErr);
      }
    } else {
      console.warn(`[register-sale] sale ${ref.id} has no createdBy — conversation ${conversationId} left UNLOCKED`);
    }

    // Fire the CAPI Purchase (deduped by sale id) when there's a real amount.
    let capiSent = false;
    const value = Number(finalAmount) || 0;
    if (value <= 0) {
      console.warn(`[register-sale] sale ${ref.id} created with finalAmount=${finalAmount} (<= 0) — راجع الباقة/المبلغ`);
    }
    if (value > 0) {
      try {
        const r = await sendConversationPurchase(conversationId, {
          value,
          eventId: `sale_${ref.id}`,
          contentName: packageName || packageId,
          contentIds: [packageId],
        });
        capiSent = r.success;
      } catch (capiErr) {
        // Non-fatal — the sale is already saved; log so CAPI failures aren't invisible.
        console.error(`[register-sale] CAPI Purchase failed for sale ${ref.id}:`, capiErr instanceof Error ? capiErr.message : capiErr);
      }
    }

    return NextResponse.json({ saleId: ref.id, capiSent });
  } catch (e) {
    console.error('register-sale error:', e);
    return NextResponse.json({ error: 'فشل تسجيل البيع' }, { status: 500 });
  }
}
