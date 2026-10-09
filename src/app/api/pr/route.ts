import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { createContact, listContacts } from '@/lib/pr/server/store';
import { apiError } from '@/lib/orders/server/common';
export async function POST(request: NextRequest) {
  const op = await requireCapability(request, 'pr.log');
  if (op instanceof NextResponse) {
    return op;
  }
  try {
    const result = await createContact(await request.json(), op);
    return result instanceof NextResponse ? result : NextResponse.json(result, {
      status: 201
    });
  }
  catch (e) {
    return apiError(e);
  }
}
export async function GET(request: NextRequest) {
  const op = await requireCapability(request, 'pr.log');
  if (op instanceof NextResponse) {
    return op;
  }
  try {
    return NextResponse.json(await listContacts(request.nextUrl.searchParams, op), {
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  }
  catch (e) {
    return apiError(e);
  }
}
