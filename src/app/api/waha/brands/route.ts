import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { GATEWAY_BRAND_SEEDS } from '@/lib/gateway/brands';

export const dynamic = 'force-dynamic';

// GET /api/waha/brands — seed brands (code) merged with owner-added ones (Firestore).
export async function GET(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  const { getBrandRegistry } = await import('@/lib/brands/server');
  return NextResponse.json({ brands: await getBrandRegistry() });
}

// Compatibility endpoint; mutations share the audited admin service.
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });
  try {
    const body = await request.json();
    const { mutateBrand } = await import('@/lib/brands/admin-store');
    const { normalizeBrand } = await import('@/lib/brands/registry');
    const id = String(body.id || '').trim();
    return NextResponse.json(await mutateBrand(getAdminDb(), auth, { id, action: 'add', data: normalizeBrand(id, body) }));
  } catch(e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }); }
}
