import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { BRAND_FORMS } from '@/lib/orders/brand-forms';
import { canAccessBrand } from '@/lib/whatsapp/brand-access';
import { apiError, brandUser } from '@/lib/orders/server/common';
export async function GET(request: NextRequest) {
  const op = await requireCapability(request, 'orders.view');
  if (op instanceof NextResponse) {
    return op;
  }
  try {
    const user = await brandUser(op);
    const snap = await getAdminDb().collection('users').where('role', '==', 'moderator').get();
    return NextResponse.json({
      staff: snap.docs.filter(d => d.data().isActive !== false).map(d => ({
        uid: d.id,
        name: d.data().name || d.id
      })),
      brands: Object.keys(BRAND_FORMS).filter(b => canAccessBrand(user, b))
    });
  }
  catch (e) {
    return apiError(e);
  }
}
