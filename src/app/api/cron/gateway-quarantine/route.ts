import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { saveGatewayInboundMessage } from '@/lib/gateway/save';
import { findLiveSessionForNumber } from '@/lib/gateway/session-heal';
import type { WahaWebhookEnvelope, WahaMessagePayload } from '@/lib/types/gateway';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Re-drives gateway_quarantine — inbound messages whose @lid did not resolve on first contact
// (a brand-new customer whose lid→pn mapping had not synced yet). On a later run the lids API
// usually resolves, so the message is threaded and the quarantine doc removed. Schedule ~every
// 10-15 min (cron-job.org / Vercel Cron) with Authorization: Bearer <CRON_SECRET>. Phase-4 review H5.
export async function POST(request: NextRequest) {
  return run(request);
}
export async function GET(request: NextRequest) {
  return run(request);
}

async function run(request: NextRequest): Promise<NextResponse> {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization') || '';
  if (!isCronAuthorized(authHeader, cronSecret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const db = getAdminDb();
  let resolved = 0;
  let stillStuck = 0;
  let dropped = 0;
  try {
    const snap = await db.collection('gateway_quarantine').orderBy('createdAt', 'asc').limit(50).get();
    for (const doc of snap.docs) {
      const d = doc.data() as { session?: string; payload?: WahaMessagePayload };
      if (!d.session || !d.payload) {
        await doc.ref.delete();
        dropped++;
        continue;
      }
      // ── الجلسة اللي اتغيّر اسمها ────────────────────────────────────────
      // رسالة اتحجزت على جلسة اتشالت بعدين (الرقم اتشال واتضاف تاني) عمرها ما
      // هتخرج من الحجر: `resolveLidToPhone` بينده WAHA بالاسم القديم، WAHA يرد
      // 422، والكود يعتبره خطأ مؤقت ويعيد المحاولة للأبد. حصل فعلاً مع رقم 38
      // (رسالتين لعميل اسمه Ahmed، متعلقين من 11 أغسطس).
      // بنحوّلها للجلسة الحيّة لنفس الرقم قبل إعادة التشغيل.
      let session = d.session;
      const liveNow = await db.collection('gateway_sessions').doc(session).get().catch(() => null);
      if (!liveNow?.exists) {
        const ourNumber = (d.payload as { to?: string } | undefined)?.to;
        const live = await findLiveSessionForNumber(String(ourNumber || ''));
        if (live) {
          console.warn(`[cron/gateway-quarantine] ${session} اتشالت — إعادة التشغيل على ${live}`);
          session = live;
        }
      }
      const env: WahaWebhookEnvelope<WahaMessagePayload> = {
        id: `requeue_${doc.id}`,
        timestamp: Date.now(),
        event: 'message',
        session,
        metadata: {},
        me: null,
        payload: d.payload,
      };
      try {
        const res = await saveGatewayInboundMessage(env);
        if (res.saved) {
          await doc.ref.delete(); // threaded (or already a duplicate) → remove from the dead-letter
          resolved++;
        } else if (res.reason === 'quarantined_unresolved_from') {
          stillStuck++; // still unresolvable — leave it for the next run
        } else {
          await doc.ref.delete(); // now classified as skip (non-customer/noise) → drop
          dropped++;
        }
      } catch {
        stillStuck++; // transient (lids API / Firestore) — retry next run
      }
    }
  } catch (e) {
    console.error('[cron/gateway-quarantine] failed', e);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, resolved, stillStuck, dropped });
}
