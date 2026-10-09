import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { credentials } from '@/lib/orders/server/store';
import { apiError } from '@/lib/orders/server/common';
export async function GET(request: NextRequest, context: {
  params: Promise<{
    id: string;
  }>;
}) {
  const op = await requireCapability(request, 'orders.view');
  if (op instanceof NextResponse) {
    return op;
  }
  try {
    return NextResponse.json(await credentials((await context.params).id, op), {
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  }
  catch (e) {
    return apiError(e);
  }
}
