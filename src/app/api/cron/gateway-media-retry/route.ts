import { isCronAuthorized } from '@/lib/server/cron-auth';
import { gatewayMessageIsPrivate } from '@/lib/gateway/privacy';
import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { downloadWahaMediaToR2 } from '@/lib/gateway/waha-client';
import { updateGatewayMessageMedia } from '@/lib/gateway/save';
import { transcribeAndStore, isAutoTranscribeDisabled } from '@/lib/transcribe-message';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MIN_AGE_MS = 2 * 60 * 1000; // give the inline after() download ~2 min before the cron races it
const MAX_ATTEMPTS = 5; // then mark failed so a genuinely-gone file isn't retried forever
const SAVE_BUDGET_MS = 48_000; // stop the loop before Vercel's 60s kill (mirrors /api/waha/import-conversation)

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
  if (!isCronAuthorized(authHeader, cronSecret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const db = getAdminDb();
  const nowMs = Date.now();
  const started = Date.now();
  let recovered = 0;
  let retried = 0;
  let gaveUp = 0;
  let partial = false;
  try {
    const snap = await db.collection('gateway_messages').where('mediaPending', '==', true).limit(25).get();
    for (const doc of snap.docs) {
      // Time budget: each item is a sequential WAHA fetch (25s timeout) + an R2 upload, and audio
      // now adds a download + a speech-to-text call on top — 25 of those cannot fit in the 60s
      // maxDuration. Stop cleanly instead of being killed mid-item; whatever is still pending is
      // picked up by the next run (every write so far is already committed).
      if (Date.now() - started > SAVE_BUDGET_MS) { partial = true; break; }
      const d = doc.data() as {
        channelNumberId?: string;
        providerMessageId?: string;
        type?: string;
        direction?: string;
        historical?: boolean;
        conversationId?: string;
        content?: { mimeType?: string; fileName?: string; transcription?: string };
        timestamp?: { toMillis?: () => number };
        createdAt?: { toMillis?: () => number };
        mediaAttempts?: number;
        privacy?: string;
      };
      if (await gatewayMessageIsPrivate(db, doc.data())) {
        await doc.ref.update({ mediaPending: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
        continue;
      }
      const createdMs = d.createdAt?.toMillis?.() ?? 0;
      if (createdMs && nowMs - createdMs < MIN_AGE_MS) continue; // after() may still be downloading
      if (!d.channelNumberId || !d.providerMessageId) {
        await doc.ref.update({ mediaPending: FieldValue.delete(), mediaFailed: true, updatedAt: FieldValue.serverTimestamp() }); // unrecoverable
        gaveUp++;
        continue;
      }
      const attempts = d.mediaAttempts ?? 0;
      if (attempts >= MAX_ATTEMPTS) {
        await doc.ref.update({ mediaPending: FieldValue.delete(), mediaFailed: true, updatedAt: FieldValue.serverTimestamp() });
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
        // A voice note recovered here missed the webhook's inline transcription (its after() never
        // ran), so transcribe it now — otherwise it would stay a silent bubble with no 📝 line.
        //
        // Deliberately NARROW. This cron's work queue is also fed by the history backfill, which
        // flags every historical media message mediaPending — so an unfiltered rule would put a
        // paid speech-to-text call on months of imported archive, in both directions. Only LIVE
        // INBOUND audio is auto-transcribed; anything else is reachable on demand via the
        // «فرّغ الصوت» button, which is a human deciding that one transcript is worth paying for.
        if (
          d.type === 'audio' &&
          d.direction === 'inbound' &&
          !d.historical &&
          !d.content?.transcription &&
          !isAutoTranscribeDisabled()
        ) {
          await transcribeAndStore({
            messagesCollection: 'gateway_messages',
            messageDocId: doc.id,
            audioUrl: stored,
            mimeType: d.content?.mimeType ?? null,
            conversationsCollection: 'gateway_conversations',
            conversationId: d.conversationId,
            messageTsMs: d.timestamp?.toMillis?.() ?? 0,
          }).catch((e) => console.warn('[cron/gateway-media-retry] transcribe failed (non-fatal)', doc.id, e));
        }
      } else {
        await doc.ref.update({ mediaAttempts: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
      }
    }
  } catch (e) {
    console.error('[cron/gateway-media-retry] failed', e);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, recovered, retried, gaveUp, partial });
}
