import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { apiError } from '@/lib/orders/server/common';
import { brandDashboard } from '@/lib/orders/server/dashboard-store';
export async function GET(request: NextRequest, context: { params: Promise<{ brandId: string }> }) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  try {
    return NextResponse.json(await brandDashboard((await context.params).brandId, op), { headers: { 'Cache-Control': 'no-store' } });
  } catch(e) { return apiError(e); }
}
