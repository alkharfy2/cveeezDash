import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { wahaSessionApi } from '@/lib/gateway/waha-client';

export const dynamic = 'force-dynamic';

// POST /api/waha/sessions/refresh-webhook — re-push the webhook config to EXISTING sessions WITHOUT
// re-linking / re-scanning QR. Admin only.
// Run this once after ANY change to the `events` list below — a live session keeps whatever config it
// was created with, so an added/removed event does nothing for already-linked numbers until this runs.
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });

  const hookUrl = (process.env.WAHA_HOOK_URL || '').trim();
  const hmacKey = (process.env.WAHA_WEBHOOK_HMAC_KEY || '').trim();
  if (!hookUrl || !hmacKey) {
    return NextResponse.json({ error: 'gateway not configured (WAHA_HOOK_URL + WAHA_WEBHOOK_HMAC_KEY)' }, { status: 503 });
  }

  const snap = await getAdminDb().collection('gateway_sessions').get();
  const results: Record<string, string> = {};
  for (const doc of snap.docs) {
    const name = doc.id;
    const d = doc.data() as { brandId?: string; label?: string };
    const config = {
      metadata: { brandId: d.brandId, label: d.label },
      webhooks: [
        {
          url: hookUrl,
          // Keep in sync with the create path (POST /api/waha/sessions). `message.ack` is
          // deliberately absent — unhandled by the webhook and 3-4× per message.
          events: ['session.status', 'message', 'message.any'],
          hmac: { key: hmacKey },
          retries: { policy: 'exponential', delaySeconds: 2, attempts: 15 },
        },
      ],
    };
    try {
      const res = await wahaSessionApi('PUT', `/api/sessions/${encodeURIComponent(name)}`, { config }, 20000);
      results[name] = res.ok ? 'updated' : `failed:${res.status}`;
    } catch {
      results[name] = 'error';
    }
  }
  return NextResponse.json({ ok: true, results });
}
