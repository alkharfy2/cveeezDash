import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { downloadWahaMediaToR2 } from '@/lib/gateway/waha-client';
import { updateGatewayMessageMedia } from '@/lib/gateway/save';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MIN_AGE_MS = 2 * 60 * 1000; // give the inline after() download ~2 min before the cron races it
const MAX_ATTEMPTS = 5; // then mark failed so a genuinely-gone file isn't retried forever

// Recovers inbound gateway media whose R2 download was lost — the serverless instance was reclaimed
// before after() ran, so the message row exists but content.mediaUrl was never filled. Queries the
// single-field `mediaPending == true` flag (auto-indexed → no owner index deploy). Schedule ~every
// 10 min with Authorization: Bearer <CRON_SECRET>. Phase-4 review H16 (durable media).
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
  const nowMs = Date.now();
  let recovered = 0;
  let retried = 0;
  let gaveUp = 0;
  try {
    const snap = await db.collection('gateway_messages').where('mediaPending', '==', true).limit(25).get();
    for (const doc of snap.docs) {
      const d = doc.data() as {
        channelNumberId?: string;
        providerMessageId?: string;
        content?: { mimeType?: string; fileName?: string };
        createdAt?: { toMillis?: () => number };
        mediaAttempts?: number;
      };
      const createdMs = d.createdAt?.toMillis?.() ?? 0;
      if (createdMs && nowMs - createdMs < MIN_AGE_MS) continue; // after() may still be downloading
      if (!d.channelNumberId || !d.providerMessageId) {
        await doc.ref.update({ mediaPending: FieldValue.delete(), mediaFailed: true }); // unrecoverable
        gaveUp++;
        continue;
      }
      const attempts = d.mediaAttempts ?? 0;
      if (attempts >= MAX_ATTEMPTS) {
        await doc.ref.update({ mediaPending: FieldValue.delete(), mediaFailed: true });
        gaveUp++;
        continue;
      }
      retried++;
      // Pass the stored fileName (e.g. "resume.docx") as the ext hint: downloadWahaMediaToR2 sniffs the
      // real extension from it (KNOWN_EXTS), so docx/xlsx/etc. hit the right WAHA files-API path instead
      // of ".bin" (a 404). The mime map is the fallback for media with no filename (Phase-4 trace).
      const stored = await downloadWahaMediaToR2(d.channelNumberId, d.providerMessageId, d.content?.fileName ?? null, d.content?.mimeType ?? null);
      if (stored) {
        await updateGatewayMessageMedia(doc.id, stored); // clears mediaPending
        recovered++;
      } else {
        await doc.ref.update({ mediaAttempts: FieldValue.increment(1) });
      }
    }
  } catch (e) {
    console.error('[cron/gateway-media-retry] failed', e);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, recovered, retried, gaveUp });
}
