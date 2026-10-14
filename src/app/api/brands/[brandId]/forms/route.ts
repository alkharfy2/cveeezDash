import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { apiError, parseVia } from '@/lib/orders/server/common';
import { getBrandForm, saveBrandForm } from '@/lib/orders/server/form-store';
type Context = { params: Promise<{ brandId: string }> };
export async function GET(request: NextRequest, context: Context) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  try {
    const { brandId } = await context.params;
    return NextResponse.json({ form: await getBrandForm(brandId, op, undefined, parseVia(request.nextUrl.searchParams.get('conversation'))) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch(e) { return apiError(e); }
}
export async function POST(request: NextRequest, context: Context) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  try {
    const { brandId } = await context.params;
    return NextResponse.json(await saveBrandForm(brandId, await request.json(), op));
  } catch(e) { return apiError(e); }
}
