import { NextRequest, NextResponse } from 'next/server';
import { after } from 'next/server';
import crypto from 'crypto';
import { saveInboundMessengerMessage } from '@/lib/messenger/save-message';
import { findMessengerPage } from '@/lib/messenger/pages';
import { isAiEnabledBrand } from '@/lib/gateway/brands';
import { isAutoTranscribeDisabled } from '@/lib/transcribe-message';

// GET /api/messenger/webhook — Webhook Verification (Meta sends this once)
export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  if (mode === 'subscribe' && token === (process.env.MESSENGER_VERIFY_TOKEN || '').trim()) {
    console.log('Messenger Webhook verified successfully');
    return new NextResponse(challenge, { status: 200 });
  }

  console.warn('Messenger Webhook verification failed — invalid token');
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

// POST /api/messenger/webhook — Receive Messenger messages
export async function POST(request: NextRequest) {
  const META_APP_SECRET = process.env.META_APP_SECRET;
  if (!META_APP_SECRET) {
    console.error('META_APP_SECRET not configured');
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }

  // 1. Read raw body for HMAC validation (same app secret as WhatsApp)
  const rawBody = await request.text();

  // 2. HMAC signature validation
  const signature = request.headers.get('x-hub-signature-256');
  if (!signature) {
    console.warn('Messenger Webhook: Missing X-Hub-Signature-256 header');
    return NextResponse.json({ error: 'Missing signature' }, { status: 401 });
  }

  const expectedSignature =
    'sha256=' + crypto.createHmac('sha256', META_APP_SECRET).update(rawBody).digest('hex');

  const sigBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
    console.warn('Messenger Webhook: Invalid HMAC signature');
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  // 3. Parse JSON after signature verification
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  // Messenger page subscriptions deliver object === 'page'.
  if (body.object !== 'page') {
    return NextResponse.json({ status: 'ok' });
  }

  for (const entry of body.entry || []) {
    // One app webhook serves every connected page; entry.id says which. A page that
    // isn't in the registry (src/lib/messenger/pages.ts) has no brand and no token to
    // reply with, so its messages are dropped rather than filed under the wrong brand.
    const page = await findMessengerPage(entry.id ? String(entry.id) : null);
    if (!page) {
      console.warn(`Messenger Webhook: page ${entry.id} is not connected — skipped`);
      continue;
    }
    for (const messaging of entry.messaging || []) {
      const msg = messaging.message;
      // Skip echoes of our own outbound sends, plus delivery/read receipts and
      // postbacks (out of scope for phase 1).
      if (!msg || msg.is_echo) continue;

      const psid = messaging.sender?.id;
      const mid = msg.mid;
      if (!psid || !mid) continue;

      const attachments = Array.isArray(msg.attachments)
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          msg.attachments.map((a: any) => ({ type: a.type, url: a.payload?.url }))
        : undefined;

      try {
        await saveInboundMessengerMessage({
          psid,
          mid,
          text: msg.text,
          attachments,
          timestampMs: messaging.timestamp,
          pageId: page.pageId,
          brandId: page.brandId,
        });
        // Keep the customer's photo/file on our R2 — Meta's attachment link is signed and expires
        // (src/lib/messenger/media.ts). First attachment = the one the message doc was typed from.
        const firstAtt = attachments?.[0];
        if (firstAtt?.url) {
          const attUrl = firstAtt.url;
          after(async () => {
            const { rehostMessengerMedia } = await import('@/lib/messenger/media');
            const r2 = await rehostMessengerMedia(attUrl, mid);
            if (r2) {
              const { getDb } = await import('@/lib/whatsapp/db');
              await getDb().collection('messenger_messages').doc(mid)
                .update({ 'content.mediaUrl': r2, 'content.storedMediaUrl': r2 })
                .catch((e) => console.error('[messenger-webhook] media url update failed', mid, e));
            }
          });
        }
        // Distribution to moderators, like WhatsApp (the poll path does the same).
        const distBrand = page.brandId;
        after(async () => {
          try {
            const { distributeMessengerInbound } = await import('@/lib/messenger/distribute');
            await distributeMessengerInbound({ psid, brandId: distBrand, messageText: msg.text || '' });
          } catch (e) {
            console.error('[messenger-webhook] distribution failed (non-fatal):', e);
          }
        });
      } catch (err) {
        console.error('Messenger inbound save failed:', err);
      }

      // Voice notes: transcribe on ARRIVAL. Messenger media is not re-hosted — we store Meta's
      // own signed attachment URL (src/lib/messenger/save-message.ts:58), and those expire, so
      // the moment the webhook fires is the only one where the bytes are reliably fetchable.
      // Leaving it to the manual «فرّغ الصوت» button would mean a 403 by the time anyone clicks.
      // First attachment only — that is the one saveInboundMessengerMessage typed the doc from
      // (save-message.ts:56 "first attachment wins"), so this can never attach a transcript to a
      // message the UI renders as an image.
      const audioAtt = attachments?.[0]?.type === 'audio' ? attachments[0] : undefined;
      if (audioAtt?.url && !isAutoTranscribeDisabled()) {
        const audioUrl = audioAtt.url;
        const tsMs = messaging.timestamp;
        after(async () => {
          try {
            const { transcribeAndStore } = await import('@/lib/transcribe-message');
            await transcribeAndStore({
              messagesCollection: 'messenger_messages',
              messageDocId: mid,
              audioUrl,
              mimeType: 'audio/mp4', // Messenger voice clips are m4a/mp4-boxed AAC
              conversationsCollection: 'messenger_conversations',
              conversationId: psid,
              messageTsMs: tsMs,
            });
          } catch (e) {
            console.error('Messenger transcription failed (non-fatal):', e);
          }
        });
      }

      // Co-Pilot: draft an AI suggestion for this inbound text message (after the
      // 200 response, non-blocking). Suggestion-only — never auto-sends. The AI speaks
      // as Cveeez, so pages of brands without AI (e.g. مكة ستور) get no draft.
      if (msg.text) {
        const aiEnabled = isAiEnabledBrand(page.brandId);
        after(async () => {
          if (aiEnabled) {
            try {
              const { generateAndSaveMessengerSuggestion } = await import('@/lib/messenger/ai-suggestion');
              await generateAndSaveMessengerSuggestion(psid, mid);
            } catch (e) {
              console.error('Messenger suggestion scheduling failed (non-fatal):', e);
            }
          }
          // Heat classification so the inbox heat filter works on messenger too.
          try {
            const { classifyConversationIfDue } = await import('@/lib/whatsapp/classify-conversation');
            await classifyConversationIfDue(psid, 'messenger_conversations', 'messenger_messages');
          } catch { /* non-fatal */ }
        });
      }
    }
  }

  return NextResponse.json({ status: 'ok' });
}
