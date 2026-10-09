import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { apiError } from '@/lib/orders/server/common';
import { listInventory, adjustInventory } from '@/lib/orders/server/inventory-store';
type Context = { params: Promise<{ brandId: string }> };
export async function GET(request: NextRequest, context: Context) {
  const op = await requireCapability(request, 'inventory.view');
  if (op instanceof NextResponse) return op;
  try {
    const { brandId } = await context.params;
    return NextResponse.json({ inventory: await listInventory(brandId, op, request.nextUrl.searchParams.get('low') === '1') }, { headers: { 'Cache-Control': 'no-store' } });
  } catch(e) { return apiError(e); }
}
export async function POST(request: NextRequest, context: Context) {
  const op = await requireCapability(request, 'inventory.manage');
  if (op instanceof NextResponse) return op;
  try {
    const { brandId } = await context.params;
    return NextResponse.json(await adjustInventory(brandId, await request.json(), op));
  } catch(e) { return apiError(e); }
}
