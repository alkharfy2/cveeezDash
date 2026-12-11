import { gatewayMessageIsPrivate } from './gateway/privacy';
// Persist-layer for voice-note transcription: runs `transcribeAudio` on ONE stored message and
// writes the result back onto its Firestore doc, for ANY channel (official whatsapp_messages,
// sales_whatsapp_messages, messenger_messages, gateway_messages).
//
// Why this exists: transcription used to live inline in the official Meta webhook's media handler
// ONLY, so voice notes arriving on the gateway (WAHA) / Messenger / sales lines were never
// transcribed at all — which is why the 📝 line appeared under some voice notes and not others.
// Both the automatic webhook paths and the manual "retry" button now go through this one helper.
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
// NOTE: `@/lib/audio-transcribe` is imported LAZILY inside transcribeAndStore. It statically pulls
// the Gemini + Groq SDKs, and this module is imported at the top of the WhatsApp/WAHA webhooks —
// a static import here would drag both SDKs into every webhook cold start for nothing.

export type TranscribeFailure = 'no_media' | 'engine_failed' | 'disabled';

export type TranscribeResult =
  | { ok: true; transcription: string }
  | { ok: false; reason: TranscribeFailure };

/** Cost kill-switch for the AUTOMATIC (webhook/cron) paths. The manual retry button ignores it —
 *  a human explicitly asking for one transcript is never the thing that blows a budget. */
export function isAutoTranscribeDisabled(): boolean {
  return process.env.DISABLE_AUTO_TRANSCRIBE === 'true';
}

/**
 * Transcribe `audioUrl` and store it on `{messagesCollection}/{messageDocId}`.
 *
 * Always records the outcome on the doc (`transcriptionStatus` + `transcriptionAttempts`) so the
 * UI can tell "never tried" from "tried and failed", and so a retry can be capped.
 *
 * `conversationsCollection` + `conversationId` + `messageTsMs` are optional: pass them to refresh
 * the thread's last-message preview, which is only done when this message is still the newest one
 * (a transcription can land seconds — or, on a manual retry, days — after newer messages arrived;
 * the old official-webhook code overwrote the preview unconditionally and could clobber it).
 */
export async function transcribeAndStore(opts: {
  messagesCollection: string;
  messageDocId: string;
  audioUrl: string | null | undefined;
  mimeType?: string | null;
  conversationsCollection?: string;
  conversationId?: string;
  messageTsMs?: number;
}): Promise<TranscribeResult> {
  const db = getAdminDb();
  const msgRef = db.collection(opts.messagesCollection).doc(opts.messageDocId);
  // Manual retries share this boundary too; Sanad audio stays on its paid-provider path after handoff.
  if (opts.messagesCollection === 'gateway_messages' && await gatewayMessageIsPrivate(db, (await msgRef.get()).data())) {
    return { ok: false, reason: 'disabled' };
  }

  if (!opts.audioUrl) {
    await markAttempt(msgRef, 'no_media');
    return { ok: false, reason: 'no_media' };
  }

  // The mime type is forwarded into Gemini's inlineData, so it decides how the bytes are
  // interpreted. It comes off a message doc, and firestore.rules still let a moderator CREATE
  // whatsapp_messages client-side — so anything that isn't audio/* is replaced rather than
  // trusted, and a forged `text/plain` can't turn the transcriber into a file reader.
  const mimeType = /^audio\//i.test(opts.mimeType || '') ? opts.mimeType! : 'audio/ogg';

  let transcript: string | null = null;
  try {
    const { transcribeAudio } = await import('@/lib/audio-transcribe');
    transcript = await transcribeAudio(opts.audioUrl, mimeType);
  } catch (err) {
    console.error('[transcribe-message] engine threw', opts.messageDocId, err);
  }

  if (!transcript) {
    await markAttempt(msgRef, 'engine_failed');
    return { ok: false, reason: 'engine_failed' };
  }

  // merge:true (not update with dotted paths) so a message doc that lost a race with another
  // writer — or that never had a `content` map — still ends up with the transcript.
  const evidenceUpdate = {
    content: { transcription: transcript },
    transcriptionStatus: 'done',
    transcribedAt: Timestamp.now(),
    updatedAt: FieldValue.serverTimestamp(),
  };
  const conversationCollections: Record<string, string> = {
    whatsapp_messages: 'whatsapp_conversations', sales_whatsapp_messages: 'sales_whatsapp_conversations',
    gateway_messages: 'gateway_conversations', messenger_messages: 'messenger_conversations',
  };
  const conversationCollection = opts.conversationsCollection || conversationCollections[opts.messagesCollection];
  const conversationId = opts.conversationId || (conversationCollection ? (await msgRef.get()).data()?.conversationId : null);
  if (conversationCollection && typeof conversationId === 'string' && conversationId) {
    await db.runTransaction(async tx => {
      const conversationRef = db.collection(conversationCollection).doc(conversationId);
      const conversation = await tx.get(conversationRef);
      tx.set(msgRef, evidenceUpdate, { merge: true });
      // Older audio matters too: refreshPreview deliberately skips it, but its
      // newly available words must invalidate a quality review of this thread.
      if (conversation.exists) tx.update(conversationRef, { qcEvidenceUpdatedAt: FieldValue.serverTimestamp() });
    });
  } else await msgRef.set(evidenceUpdate, { merge: true });

  if (opts.conversationsCollection && opts.conversationId) {
    await refreshPreview(
      opts.conversationsCollection,
      opts.conversationId,
      opts.messageTsMs ?? 0,
      transcript,
    ).catch((e) => console.warn('[transcribe-message] preview refresh failed (non-fatal)', e));
  }

  console.log(`[transcribe-message] ${opts.messagesCollection}/${opts.messageDocId}: ${transcript.slice(0, 40)}...`);
  return { ok: true, transcription: transcript };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function markAttempt(msgRef: any, reason: TranscribeFailure): Promise<void> {
  try {
    await msgRef.set(
      {
        transcriptionStatus: 'failed',
        transcriptionFailedReason: reason,
        transcriptionFailedAt: Timestamp.now(),
        transcriptionAttempts: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  } catch (e) {
    console.warn('[transcribe-message] could not record failed attempt', e);
  }
}

// The two timestamps compared below are NOT written off the same clock: on the official Meta
// channel `whatsapp_messages.timestamp` is Meta's SEND time while `whatsapp_conversations
// .lastMessageAt` is `Timestamp.now()` at webhook-processing time (src/lib/whatsapp/messages.ts:43
// vs :82), so the newest message always looks "older" than its own conversation by the webhook
// latency. A strict `<` comparison therefore skipped every official-channel preview update.
// This slack absorbs that skew while still being far smaller than the gap that matters — a manual
// retry on a voice note from hours or days ago, which must never clobber the current preview.
const PREVIEW_CLOCK_SLACK_MS = 2 * 60 * 1000;

/** Only refresh the thread preview when the transcribed message is still effectively the newest. */
async function refreshPreview(
  conversationsCollection: string,
  conversationId: string,
  messageTsMs: number,
  transcript: string,
): Promise<void> {
  const db = getAdminDb();
  const ref = db.collection(conversationsCollection).doc(conversationId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const lastMs = (snap.data()?.lastMessageAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
    // Meaningfully older than the thread's newest message → someone has spoken since; leave it.
    if (messageTsMs + PREVIEW_CLOCK_SLACK_MS < lastMs) return;
    tx.update(ref, { lastMessage: `🎤 ${transcript.slice(0, 80)}` });
  });
}
