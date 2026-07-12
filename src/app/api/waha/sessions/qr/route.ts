import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { wahaGetQr } from '@/lib/gateway/waha-client';

export const dynamic = 'force-dynamic';

// GET /api/waha/sessions/qr?name=... — proxy the rotating QR as base64 (API key stays server-side).
export async function GET(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 }); // linking is admin-only (D4)
  const name = request.nextUrl.searchParams.get('name') || '';
  if (!name) return NextResponse.json({ error: 'name required' }, { status: 400 });
  const qr = await wahaGetQr(name);
  if (!qr?.data) {
    return NextResponse.json({ error: 'qr not available (session WORKING/STARTING or offline)' }, { status: 404 });
  }
  return NextResponse.json(qr);
}
