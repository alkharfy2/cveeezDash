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
    } = b;

    if (!packageId || !conversationId) {
      return NextResponse.json({ error: 'packageId و conversationId مطلوبان' }, { status: 400 });
    }

    const now = Timestamp.now();
    const ref = await getDb().collection('sales').add({
      clientName: clientName || null,
      clientPhone: clientPhone || null,
      conversationId,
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

    // Fire the CAPI Purchase (deduped by sale id) when there's a real amount.
    let capiSent = false;
    const value = Number(finalAmount) || 0;
    if (value > 0) {
      try {
        const r = await sendConversationPurchase(conversationId, {
          value,
          eventId: `sale_${ref.id}`,
          contentName: packageName || packageId,
          contentIds: [packageId],
        });
        capiSent = r.success;
      } catch { /* non-fatal — the sale is still saved */ }
    }

    return NextResponse.json({ saleId: ref.id, capiSent });
  } catch (e) {
    console.error('register-sale error:', e);
    return NextResponse.json({ error: 'فشل تسجيل البيع' }, { status: 500 });
  }
}
