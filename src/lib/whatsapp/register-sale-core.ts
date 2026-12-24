import { safeErrorDetail } from '@/lib/sanad/redact';
import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { NextRequest, NextResponse } from 'next/server';
import type { Operator } from '@/lib/api-auth';
import { getDb, Timestamp } from '@/lib/whatsapp/db';
import { sendConversationPurchase } from '@/lib/whatsapp/purchase-capi';
// POST /api/whatsapp/register-sale — create a sale (Admin SDK, bypasses the
// client-write rules that were silently blocking the dialog) + fire the CAPI
// Purchase deduped by the sale id.
export async function registerSaleCore(request: Pick<NextRequest, 'json'>, op: Operator, persistSale?: (data: Record<string, unknown>) => Promise<{
  id: string;
}>) {
  try {
    const b = await request.json();
    const { clientName, clientPhone, conversationId, packageId, packageName, originalPrice, promoCode, discount, finalAmount, currency, paymentStatus, paymentMethod, notes, channel, brandId, } = b;
    // The seller is the signed-in caller, never a request field: the body's createdBy let any
    // operator book a sale (and its commission + ownership lock) under someone else.
    const createdBy = op.uid;
    const createdByName = op.name;
    if (!packageId || !conversationId) {
      return NextResponse.json({
        error: 'packageId و conversationId مطلوبان'
      }, {
        status: 400
      });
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
      const fVars = (c.funnelState as {
        vars?: Record<string, string>;
      } | undefined)?.vars || {};
      if (c.awaitingPaymentReview === true || fVars.__awaitingPayment === '1') {
        return NextResponse.json({
          error: 'المحادثة دي فيها دفع للفانل تحت المراجعة — أكّد الدفع من بانر «تأكيد الدفع» في المحادثة بدل تسجيل بيع يدوي، عشان البيع مايتسجلش مرتين.',
        }, {
          status: 409
        });
      }
      const paidAtMs = (c.funnelPaidAt as {
        toMillis?: () => number;
      } | undefined)?.toMillis?.() ?? 0;
      if (c.funnelCvDelivered === true && paidAtMs && Date.now() - paidAtMs < 24 * 3600000) {
        return NextResponse.json({
          error: 'الفانل سجّل البيع ده تلقائيًا من أقل من ٢٤ ساعة (البيع والتاسك موجودين بالفعل) — لو دي بيعة تانية جديدة فعلًا، سجّلها بعد مراجعة سجل المبيعات.',
          existingSaleId: `funnel_${conversationId}`,
        }, {
          status: 409
        });
      }
    }
    catch { /* guard is best-effort */
    }
    const { getChannelById } = await import('../channel-config');
    const { conversationBrand } = await import('./brand-access');
    const { getBrandRegistry, requireActiveBrand } = await import('../brands/server');
    const config = getChannelById(String(channel || 'cveeez'));
    if (!config) return NextResponse.json({ error: 'قناة غير صحيحة' }, { status: 400 });
    const conv = (await getDb().collection(config.conversationsCollection).doc(String(conversationId)).get()).data();
    const saleBrandId = persistSale ? String(brandId) : conversationBrand(String(channel || 'cveeez'), conv?.brandId, await getBrandRegistry());
    try {
      const brand = await requireActiveBrand(saleBrandId);
      if (brand.features.registerSale === false) throw new Error('تسجيل البيع مغلق');
    } catch(e) { return NextResponse.json({ error: (e as Error).message }, { status: 409 }); }
    const now = Timestamp.now();
    const saleData = {
      clientName: clientName || null,
      clientPhone: clientPhone || null,
      conversationId,
      // Transport + gateway brand — so multi-brand gateway sales are attributable
      // per brand in revenue/reports (null for official channels).
      channel: channel || null,
      brandId: brandId || (channel === 'gateway' || channel === 'messenger' ? saleBrandId : null),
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
    };
    const ref = persistSale ? await persistSale(saleData) : await (async () => {
      const db = getDb();
      const ref = db.collection('sales').doc();
      await db.runTransaction(async tx => {
        const brand = await tx.get(db.collection('gateway_brands').doc(saleBrandId));
        if (brand.data()?.status === 'stopped' || brand.data()?.features?.registerSale === false) throw new Error('البراند موقوف أو تسجيل البيع مغلق');
        tx.create(ref, saleData);
      });
      return ref;
    })();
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
    try {
      const { lockConversationOwnership } = await import('@/lib/whatsapp-firestore');
      // `createdBy` = البايع الفعلي. البيع ممكن يتسجّل من واحد غير المعيّن حاليًا،
      // ووقتها هو صاحب الحق — والدالة بترجع لصاحب المحادثة لو مبعتش uid.
      // ⚠️ **مجموعة القناة الصح**، مش الافتراضية.
      //
      // البيع بيتسجّل من أربع قنوات، وكل واحدة مجموعتها. من غير التمرير ده كان
      // بيع البوابة بيروح يقفل في `whatsapp_conversations` بمعرّف محادثة بوابة —
      // فيخلق مستند وهمي هناك ويسيب المحادثة الحقيقية مفتوحة. اتكشف على
      // الإنتاج: الشارة فضلت «جديد» بعد تسجيل بيع ناجح.
      // `getChannelById` مش `getChannelConfig`: القيمة جاية من الطلب فممكن تكون
      // أي حاجة، والتانية بترجّع undefined بصمت على مفتاح مش معروف.
      const { getChannelById } = await import('@/lib/channel-config');
      const convCollection = getChannelById(String(channel || 'cveeez'))
        ?.conversationsCollection || 'whatsapp_conversations';
      // ⚠️ القفل بيروح لصاحب المحادثة، مش لللي ضغط الزرار.
      //
      // `createdBy` هو اللي سجّل البيع — وده صح للتدقيق. لكن لو **مدير** سجّل
      // بيع على محادثة مودريتور (حالة عادية)، القفل كان بيروح للمدير: العميل
      // يبقى «ملك» المدير، ويختفي من عند المودريتور اللي شغال عليه فعلاً.
      // اتكشف على الإنتاج: البيع اتسجّل بـuid الأدمن وباسم «Marwa Nasser» —
      // الاتنين مختلفين، لأن نافذة البيع بتاخد الـuid من اللي داخل والاسم من
      // المحادثة.
      //
      // بنسيب `ownerUid` فاضي عمدًا لو اللي سجّل مش صاحب المحادثة: الدالة
      // ساعتها بترجع لـ`assignedModerator` من المستند نفسه — وده الصح دايمًا.
      // `ownerUid: null` معناه «اقرا صاحبها من المستند» — الاسم والـuid مع بعض،
      // فمفيش خطر إنهم يتخلطوا. بنمرّر المسجّل بس لو المحادثة **مالهاش صاحب**.
      // A subscription Sanad activated by itself (#156) has no seller: a chat locked to a user who does not exist is hidden from everybody.
      const registrar = createdBy === 'sanad-system' ? '' : String(createdBy || '').trim();
      const convOwner = String((await getDb().collection(convCollection).doc(String(conversationId)).get()
        .then((s) => s.data()?.assignedModerator).catch(() => null)) || '').trim();
      const hasHumanOwner = !!convOwner && convOwner !== 'AI';
      if (hasHumanOwner && registrar && convOwner !== registrar) {
        console.log(`[register-sale] ${registrar} سجّل بيع على محادثة ${convOwner} — القفل راح لصاحبها`);
      }
      const r = await lockConversationOwnership({
        conversationId: String(conversationId),
        ownerUid: hasHumanOwner ? null : (registrar || null),
        ownerName: hasHumanOwner ? null : (createdByName || null),
        reason: 'sale',
        conversationsCollection: convCollection,
      });
      if (!r.locked) {
        console.warn(`[register-sale] sale ${ref.id}: conversation ${gatewayLogRef(conversationId)} left UNLOCKED — ${r.reason}`);
      }
    }
    catch (lockErr) {
      console.error(`[register-sale] ownership lock failed for ${gatewayLogRef(conversationId)}:`, safeErrorDetail(lockErr));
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
          contentIds: [
            packageId
          ],
        });
        capiSent = r.success;
      }
      catch (capiErr) {
        // Non-fatal — the sale is already saved; log so CAPI failures aren't invisible.
        console.error(
          `[register-sale] CAPI Purchase failed for sale ${ref.id}:`,
          safeErrorDetail(capiErr));
      }
    }
    return NextResponse.json({
      saleId: ref.id,
      capiSent
    });
  }
  catch (e) {
    console.error('register-sale error:', safeErrorDetail(e));
    return NextResponse.json({
      error: 'فشل تسجيل البيع'
    }, {
      status: 500
    });
  }
}
