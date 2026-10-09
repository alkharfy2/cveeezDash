import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { createOrder, listOrders } from '@/lib/orders/server/store';
import { apiError } from '@/lib/orders/server/common';
export async function POST(request: NextRequest) {
  const op = await requireCapability(request, 'orders.create');
  if (op instanceof NextResponse) {
    return op;
  }
  try {
    const result = await createOrder(await request.json(), op);
    return result instanceof NextResponse ? result : NextResponse.json(result, {
      status: 201
    });
  }
  catch (e) {
    return apiError(e);
  }
}
export async function GET(request: NextRequest) {
  const op = await requireCapability(request, 'orders.view');
  if (op instanceof NextResponse) {
    return op;
  }
  try {
    return NextResponse.json(await listOrders(request.nextUrl.searchParams, op), {
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  }
  catch (e) {
    return apiError(e);
  }
}
