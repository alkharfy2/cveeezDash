import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { wahaSessionApi } from '@/lib/gateway/waha-client';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// POST /api/waha/server/restart — full restart of the WAHA gateway process (ADMIN only).
//
// WHY this fixes things a per-session restart can't: when the WAHA container's engine layer wedges
// (webhook-delivery queue stuck, zombie Chromium, memory pressure), individual `sessions/{name}/restart`
// calls do NOT clear it — only a full process restart does. WAHA CORE has no `/api/server/restart`, but
// `POST /api/server/stop {force:true}` stops the process; the container's `restart: always` policy
// (docker-compose.waha.yml) then brings it straight back, and sessions auto-restore from the persisted
// volume (WAHA_WORKER_RESTART_SESSIONS=True) — so NO QR re-scan is needed.
//
// ⚠️ This depends on the container running with `restart: always` (verified in docker-compose.waha.yml).
// If that policy is ever removed, this would stop the gateway WITHOUT bringing it back.
export async function POST(request: NextRequest) {
  const auth = await requireCapability(request, 'settings.whatsapp');
  if (auth instanceof NextResponse) return auth;

  try {
    // force:true = don't wait to gracefully close sessions (we want a fast, clean bounce).
    const res = await wahaSessionApi('POST', '/api/server/stop', { force: true }, 20000);
    if (!res.ok) {
      if (res.status === 409 && (res.data as { error?: unknown } | null)?.error === 'recovery_held') {
        return NextResponse.json(
          { error: 'في رقم عليه قفل مؤقت من واتساب أو محتاج تأكيد مفتاح المرور — ريستارت البوابة كلها ممنوع لحد ما يتحل.' },
          { status: 409 },
        );
      }
      console.error('[waha-server-restart] stop failed', res.status, res.data);
      return NextResponse.json({ error: 'restart failed', status: res.status }, { status: 502 });
    }
    // Container is now bouncing (~30-60s to come back + relaunch the WEBJS sessions).
    return NextResponse.json({ ok: true, restarting: true });
  } catch (e) {
    // A thrown/aborted request here is EXPECTED-ish: stopping the server can drop the in-flight
    // connection before a response is read. Treat a transport error as "stop was very likely issued".
    console.error('[waha-server-restart] request error (server may still be stopping)', e);
    return NextResponse.json({ ok: true, restarting: true, note: 'issued (connection dropped)' });
  }
}
