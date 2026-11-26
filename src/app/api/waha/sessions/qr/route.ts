import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { wahaGetQr, wahaGetScreenshot, wahaSessionApi } from '@/lib/gateway/waha-client';

export const dynamic = 'force-dynamic';

// States in which the session's page is still the WhatsApp login screen (never the chats).
const UNLINKED = new Set(['STARTING', 'SCAN_QR_CODE', 'FAILED']);

// GET /api/waha/sessions/qr?name=... — proxy the rotating QR as base64 (API key stays server-side).
// Fallback (source: 'screenshot'): WEBJS stopped detecting WA Web's new login page (Nov-2026,
// devlikeapro/waha#2379), so /auth/qr is empty while the QR sits on the page — return the page.
export async function GET(request: NextRequest) {
  const auth = await requireCapability(request, 'settings.whatsapp');
  if (auth instanceof NextResponse) return auth;
  const name = request.nextUrl.searchParams.get('name') || '';
  if (!name) return NextResponse.json({ error: 'name required' }, { status: 400 });
  const qr = await wahaGetQr(name);
  if (qr?.data) return NextResponse.json({ ...qr, source: 'qr' });

  const s = await wahaSessionApi('GET', `/api/sessions/${encodeURIComponent(name)}`);
  const status = (s.data as { status?: string } | null)?.status || '';
  if (s.ok && UNLINKED.has(status)) {
    const shot = await wahaGetScreenshot(name);
    if (shot?.data) return NextResponse.json({ ...shot, source: 'screenshot', status });
  }
  return NextResponse.json({ error: 'qr not available (session WORKING/STARTING or offline)' }, { status: 404 });
}
