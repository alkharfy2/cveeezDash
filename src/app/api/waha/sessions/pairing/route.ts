import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { wahaRequestPairing } from '@/lib/gateway/waha-client';

export const dynamic = 'force-dynamic';

// POST /api/waha/sessions/pairing  { name, phoneNumber } — phone-number login (alt to QR).
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 }); // linking is admin-only (D4)
  let body: { name?: string; phoneNumber?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }
  const name = String(body.name || '');
  const phone = String(body.phoneNumber || '').replace(/\D/g, '');
  if (!name || !phone) return NextResponse.json({ error: 'name + phoneNumber required' }, { status: 400 });
  const r = await wahaRequestPairing(name, phone);
  if (!r?.code) return NextResponse.json({ error: 'pairing not available' }, { status: 502 });
  return NextResponse.json({ code: r.code });
}
