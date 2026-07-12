import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { saveGatewayInboundMessage } from '@/lib/gateway/save';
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
  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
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
      const env: WahaWebhookEnvelope<WahaMessagePayload> = {
        id: `requeue_${doc.id}`,
        timestamp: Date.now(),
        event: 'message',
        session: d.session,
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
