import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { registerSaleCore } from '@/lib/whatsapp/register-sale-core';

export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  return registerSaleCore(request, op);
}
