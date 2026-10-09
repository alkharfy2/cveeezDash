import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { updateContact } from '@/lib/pr/server/store';
import { apiError } from '@/lib/orders/server/common';
type Context = {
  params: Promise<{
    id: string;
  }>;
};
export async function PATCH(request: NextRequest, context: Context) {
  const op = await requireCapability(request, 'pr.log');
  if (op instanceof NextResponse) {
    return op;
  }
  try {
    return NextResponse.json(await updateContact((await context.params).id, await request.json(), op));
  }
  catch (e) {
    return apiError(e);
  }
}
