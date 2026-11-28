import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { wahaSessionApi } from '@/lib/gateway/waha-client';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// POST /api/waha/sessions/reconnect — bring a dropped number back WITHOUT changing its session name.
//
// WHY THIS EXISTS: the numbers page used to offer only «إضافة» and «حذف». DELETE removes the session
// CONFIG outright, so recovering a dropped number meant delete + re-add — which mints a NEW random
// session name for the same phone. Every gateway conversation id is `{sessionName}__{phone}`, so that
// silently orphaned the number's entire history and made every reply fail with WAHA's
// 422 "Session ... does not exist". It cost number 63 its 325 threads (Aug-16-2026), and WAHA has no
// rename endpoint, so the only repair was renaming session folders on the VPS by hand.
//
// Both modes here keep the session name, so nothing is ever orphaned (per WAHA's session docs):
//   restart → "Stops and starts the session. Maintains existing authentication."   → NO QR needed
//   logout  → "removes session information (authentication info and data), but keeps the session's
//              configuration"                                                       → SCAN_QR_CODE
//
// Try `restart` first: it fixes the common "number went offline / engine wedged" case without ever
// touching the phone. `logout` is only for when the authentication itself is genuinely gone.
export async function POST(request: NextRequest) {
  const auth = await requireCapability(request, 'settings.whatsapp');
  if (auth instanceof NextResponse) return auth;
  // Linking/unlinking a number is admin-only, same as create/delete (D4).

  let body: { name?: string; mode?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const name = String(body.name || '').trim();
  if (!name) return NextResponse.json({ error: 'name required' }, { status: 400 });
  const mode: 'restart' | 'logout' = body.mode === 'logout' ? 'logout' : 'restart';

  try {
    const res = await wahaSessionApi('POST', `/api/sessions/${encodeURIComponent(name)}/${mode}`, {}, 25000);
    if (!res.ok) {
      if (res.status === 409 && (res.data as { error?: unknown } | null)?.error === 'recovery_held') {
        return NextResponse.json(
          { error: 'الرقم ده عليه قفل مؤقت من واتساب أو محتاج تأكيد مفتاح المرور من الموبايل — ممنوع ريستارت أو إعادة ربط لحد ما يتحل.' },
          { status: 409 },
        );
      }
      console.error('[waha-reconnect]', mode, name, res.status, res.data);
      return NextResponse.json(
        { error: `تعذّر تنفيذ العملية على البوابة (HTTP ${res.status})` },
        { status: 502 },
      );
    }

    // After a logout WAHA restarts a RUNNING session into SCAN_QR_CODE by itself, but a session that
    // was already STOPPED stays stopped and would never produce a QR. `start` is idempotent, so
    // calling it unconditionally is safe and guarantees the QR flow can begin.
    if (mode === 'logout') {
      await wahaSessionApi('POST', `/api/sessions/${encodeURIComponent(name)}/start`, {}, 20000)
        .catch(() => { /* already starting — the page polls for status anyway */ });
    }

    return NextResponse.json({ ok: true, name, mode, needsScan: mode === 'logout' });
  } catch (e) {
    console.error('[waha-reconnect] request failed', mode, name, e);
    return NextResponse.json({ error: 'تعذّر الاتصال بالبوابة' }, { status: 502 });
  }
}
