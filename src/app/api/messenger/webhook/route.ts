import { NextRequest, NextResponse } from 'next/server';
import { after } from 'next/server';
import crypto from 'crypto';
import { saveInboundMessengerMessage } from '@/lib/messenger/save-message';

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
          pageId: entry.id,
        });
      } catch (err) {
        console.error('Messenger inbound save failed:', err);
      }

      // Co-Pilot: draft an AI suggestion for this inbound text message (after the
      // 200 response, non-blocking). Suggestion-only — never auto-sends.
      if (msg.text) {
        after(async () => {
          try {
            const { generateAndSaveMessengerSuggestion } = await import('@/lib/messenger/ai-suggestion');
            await generateAndSaveMessengerSuggestion(psid, mid);
          } catch (e) {
            console.error('Messenger suggestion scheduling failed (non-fatal):', e);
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
