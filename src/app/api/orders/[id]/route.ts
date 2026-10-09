import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { updateOrder, getOrder } from '@/lib/orders/server/store';
import { apiError } from '@/lib/orders/server/common';
type Context = {
  params: Promise<{
    id: string;
  }>;
};
export async function PATCH(request: NextRequest, context: Context) {
  const op = await requireCapability(request, 'orders.view');
  if (op instanceof NextResponse) {
    return op;
  }
  try {
    return NextResponse.json(await updateOrder((await context.params).id, await request.json(), op));
  }
  catch (e) {
    return apiError(e);
  }
}
export async function GET(request: NextRequest, context: Context) {
  const op = await requireCapability(request, 'orders.view');
  if (op instanceof NextResponse) {
    return op;
  }
  try {
    return NextResponse.json(await getOrder((await context.params).id, op), {
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  }
  catch (e) {
    return apiError(e);
  }
}
