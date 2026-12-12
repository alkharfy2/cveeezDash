import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { reconcileGatewayWebhook } from '@/lib/gateway/session-webhooks';

export const dynamic = 'force-dynamic';

// Refresh one intended session; unchanged hooks never trigger a WAHA update/restart.
export async function POST(request: NextRequest) {
  const auth = await requireCapability(request, 'settings.whatsapp');
  if (auth instanceof NextResponse) return auth;

  const hookUrl = (process.env.WAHA_HOOK_URL || '').trim();
  const hmacKey = (process.env.WAHA_WEBHOOK_HMAC_KEY || '').trim();
  if (!hookUrl || !hmacKey) {
    return NextResponse.json({ error: 'gateway not configured (WAHA_HOOK_URL + WAHA_WEBHOOK_HMAC_KEY)' }, { status: 503 });
  }

  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  const name = body?.name;
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(name))
    return NextResponse.json({ error: 'name_required' }, { status: 400 });
  if (!(await getAdminDb().collection('gateway_sessions').doc(name).get()).exists)
    return NextResponse.json({ error: 'session_not_found' }, { status: 404 });
  try {
    const outcome = await reconcileGatewayWebhook(name);
    return NextResponse.json({ ok: true, results: { [name]: outcome } });
  } catch {
    return NextResponse.json({ ok: false, error: 'webhook_refresh_failed', results: { [name]: 'failed' } }, { status: 502 });
  }
}
