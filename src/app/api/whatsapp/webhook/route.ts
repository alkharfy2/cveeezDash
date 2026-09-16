import { NextRequest, NextResponse } from 'next/server';
import { after } from 'next/server';
import crypto from 'crypto';
import { handleInboundFastPath, type FastPathResult } from './handlers/fast-path';
import { isOptOutMessage } from '@/lib/whatsapp/opt-out';
import { handleStatusUpdates } from './handlers/status-handler';
import { scheduleMediaProcessing } from './handlers/media-handler';
import { scheduleAiProcessing } from './handlers/ai-handler';
import { isFirestoreQuotaError } from '@/lib/firestore-errors';

/**
 * The 200-ack is returned immediately; everything expensive runs in `after()`,
 * and `after()` still lives inside this function's duration budget.
 *
 * The default (15s on Pro) is not enough for what happens here: the AI pipeline
 * alone waits 18s to debounce a typing client, and the funnel's generation step
 * calls cveeez.net, which cold-starts Chromium and renders a CV — comfortably
 * 20-40s. Past the limit the function is killed mid-flight, so the client's
 * message is saved and simply never answered, with no error anywhere.
 *
 * Wall time here is mostly idle waiting, which Fluid compute does not bill as
 * Active CPU, so the ceiling is a safety margin rather than a cost.
 */
export const maxDuration = 120;

// GET /api/whatsapp/webhook — Webhook Verification (Meta sends this once)
export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  if (mode === 'subscribe' && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    console.log('WhatsApp Webhook verified successfully');
    return new NextResponse(challenge, { status: 200 });
  }

  console.warn('WhatsApp Webhook verification failed — invalid token');
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

// POST /api/whatsapp/webhook — Receive messages & status updates
export async function POST(request: NextRequest) {
  const META_APP_SECRET = process.env.META_APP_SECRET;
  if (!META_APP_SECRET) {
    console.error('META_APP_SECRET not configured');
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }

  // 1. Read raw body for HMAC validation
  const rawBody = await request.text();

  // 2. HMAC signature validation
  const signature = request.headers.get('x-hub-signature-256');
  if (!signature) {
    console.warn('WhatsApp Webhook: Missing X-Hub-Signature-256 header');
    return NextResponse.json({ error: 'Missing signature' }, { status: 401 });
  }

  const expectedSignature =
    'sha256=' +
    crypto.createHmac('sha256', META_APP_SECRET).update(rawBody).digest('hex');

  const sigBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
    console.warn('WhatsApp Webhook: Invalid HMAC signature');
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

  // DEBUG: Log every webhook to R2 (bypasses Firestore quota).
  // OFF by default — set WEBHOOK_DEBUG_LOG=1 to re-enable while investigating.
  // This was an unconditional AWAITED network round-trip on the critical receive
  // path, running before the 200-ack for EVERY webhook — including the ~3 status
  // callbacks Meta sends per outbound message. Measured at 80-250 ms warm and
  // 300-700 ms cold, paid on every single inbound and outbound message.
  if (process.env.WEBHOOK_DEBUG_LOG === '1') {
  try {
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    const { r2Client, R2_BUCKET } = await import('@/lib/r2');
    const debugEntry = body.entry?.[0];
    const debugValue = debugEntry?.changes?.[0]?.value;
    const debugMsg = debugValue?.messages?.[0];
    const logData = {
      timestamp: new Date().toISOString(),
      hasMessages: !!debugValue?.messages?.length,
      hasStatuses: !!debugValue?.statuses?.length,
      messageType: debugMsg?.type || null,
      messageId: debugMsg?.id || null,
      from: debugMsg?.from || null,
      hasImageId: !!debugMsg?.image?.id,
      hasVideoId: !!debugMsg?.video?.id,
      hasStickerId: !!debugMsg?.sticker?.id,
      rawMessageKeys: debugMsg ? Object.keys(debugMsg) : [],
      rawBody: rawBody.substring(0, 3000),
    };
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: `webhook-logs/${Date.now()}-${debugMsg?.type || 'status'}.json`,
        Body: JSON.stringify(logData, null, 2),
        ContentType: 'application/json',
      })
    );
  } catch (debugErr) {
    console.error('R2 debug log error (non-fatal):', debugErr);
  }
  }

  const entry = body.entry?.[0];
  const changes = entry?.changes?.[0];
  const value = changes?.value;

  if (!value) {
    return NextResponse.json({ status: 'ok' });
  }

  // FAST PATH: Save message + update conversation (before response)
  let fastPathResult: FastPathResult = {};
  try {
    fastPathResult = (await handleInboundFastPath(body, value)) || {};
  } catch (saveError) {
    console.error('Error saving inbound message:', saveError);
    try {
      const { PutObjectCommand: PutCmd } = await import('@aws-sdk/client-s3');
      const { r2Client: r2, R2_BUCKET: bucket } = await import('@/lib/r2');
      await r2.send(new PutCmd({
        Bucket: bucket,
        Key: `webhook-errors/${Date.now()}-save-error.json`,
        Body: JSON.stringify({
          timestamp: new Date().toISOString(),
          error: saveError instanceof Error ? saveError.message : String(saveError),
          stack: saveError instanceof Error ? saveError.stack : undefined,
          messageType: value.messages?.[0]?.type,
          from: value.messages?.[0]?.from,
        }, null, 2),
        ContentType: 'application/json',
      }));
    } catch { /* ignore R2 logging errors */ }

    // REFUSE the webhook so Meta redelivers it.
    //
    // This used to fall through to the 200 below. Meta treats any 2xx as "delivered" and drops the
    // event, so whenever this save failed — exactly what the Firestore quota outage caused — the
    // customer's message was gone for good: no message doc, no conversation bump, no coverage flag,
    // no AI reply. The moderator saw nothing and believed the customer never wrote.
    //
    // Answering non-2xx is safe because redelivery is a no-op: saveInboundMessage dedups on the
    // wamid. This mirrors the gateway webhook, which already returns 500 for the same reason.
    return NextResponse.json(
      { error: 'save failed', code: isFirestoreQuotaError(saveError) ? 'firestore_quota' : 'save_failed' },
      { status: isFirestoreQuotaError(saveError) ? 503 : 500 },
    );
  }

  try {
    await handleStatusUpdates(value);
  } catch (error) {
    console.error('Error processing WhatsApp webhook (status):', error);
  }

  // SLOW PATH: Media upload + AI processing (after response via after())
  // Skip when the fast path already handled a designer task button (تم الاستلام /
  // رفض المهمة) — that reply must NOT enter the client AI pipeline.
  if (value.messages?.length && !fastPathResult.skipAi) {
    const msg = value.messages[0];
    const contact = value.contacts?.[0];
    // The address to answer and the thread that holds the history come from the
    // save, never from `wa_id || from`: a username-only customer has no phone in
    // the payload (only a BSUID), and a known customer who just adopted a username
    // must keep replying into their existing phone-keyed thread. The fallback only
    // covers the duplicate-redelivery path, where nothing downstream runs anyway.
    const waId = fastPathResult.thread?.address || contact?.wa_id || msg.from;
    const conversationId = fastPathResult.thread?.conversationId || waId?.replace('+', '');
    // Extract text from various message types so AI can reply to all of them
    let messageText = msg.text?.body || msg.caption || '';
    if (!messageText && msg.type === 'interactive') {
      // Client tapped a list row or reply button — feed the chosen title to the AI
      const listReply = msg.interactive?.list_reply;
      const buttonReply = msg.interactive?.button_reply;
      if (listReply?.title) {
        messageText = listReply.description
          ? `${listReply.title} — ${listReply.description}`
          : listReply.title;
      } else if (buttonReply?.title) {
        messageText = buttonReply.title;
      }
    }
    const profileName = contact?.profile?.name || '';
    const messageWamid = msg.id;

    // Determine if opt-out was handled in fast path so AI skips this message.
    // Uses the SAME strict detector as fast-path (single source of truth) so the
    // AI only skips genuine opt-outs, not normal messages containing "إلغاء"/"وقف".
    // Run it against the RESOLVED messageText (which includes interactive button/list titles) so an
    // opt-out tapped as a quick-reply button — not just typed — also stops the AI replying.
    const handledOptOut = isOptOutMessage(messageText);

    scheduleMediaProcessing(msg, messageWamid, waId, conversationId);
    scheduleAiProcessing(msg, contact, waId, conversationId, messageText, profileName, handledOptOut);

    // Click-to-WhatsApp ad attribution — resolve the ad's campaign and tag
    // the conversation + client. Post-response, non-blocking, idempotent.
    const ctwaReferral = msg.referral || value.referral;
    if (ctwaReferral && conversationId) {
      after(async () => {
        try {
          const { attributeCampaign } = await import('@/lib/whatsapp/campaign-write');
          await attributeCampaign(conversationId, waId, ctwaReferral);
        } catch (err) {
          console.error('campaign attribution failed (non-fatal):', err);
        }
      });
    }
  }

  // Opportunistic drain of due scheduled_messages — runs after the 200 response
  // so task-status follow-up templates fire close to their 5-min target without
  // requiring a sub-daily Vercel cron.
  after(async () => {
    try {
      const { processDueScheduledMessages } = await import('@/lib/whatsapp/process-scheduled');
      await processDueScheduledMessages(10);
    } catch (err) {
      console.error('Opportunistic scheduled-message drain failed:', err);
    }
    // Piggyback: poll the Messenger inbox (self-throttled to every 3 min).
    // Needed while pages_messaging is on Standard Access — Meta withholds
    // public `messages` webhooks until App Review approves Advanced Access.
    try {
      const { pollMessengerInbox } = await import('@/lib/messenger/poll-import');
      await pollMessengerInbox();
    } catch (err) {
      console.error('Messenger inbox poll failed (non-fatal):', err);
    }
  });

  // Piggyback: on every inbound message, check shift coverage / late logins.
  // Throttled inside the helper, so calling on every webhook is safe.
  if (value.messages?.length) {
    after(async () => {
      try {
        const { checkAndAlertCoverage, checkAndAlertLateLogins } = await import('@/lib/moderator-alerts');
        await Promise.all([checkAndAlertCoverage(), checkAndAlertLateLogins()]);
      } catch (err) {
        console.error('moderator-alerts check failed (non-fatal):', err);
      }
    });
  }

  return NextResponse.json({ status: 'ok' });
}
