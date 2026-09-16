import { NextRequest, NextResponse, after } from 'next/server';
import crypto from 'crypto';
import {
  saveSalesInboundMessage,
  updateSalesMessageStatus,
  getSalesAISettings,
  saveSalesAiSuggestion,
} from '@/lib/whatsapp-sales-firestore';
import { salesSendTextMessage, salesMarkMessageAsRead } from '@/lib/whatsapp-sales-api';
import { generateSalesReply, getConversationContext } from '@/lib/sales-ai-service';
import { saveSalesOutboundMessage } from '@/lib/whatsapp-sales-firestore';

// GET /api/whatsapp/webhook-sales — Webhook Verification (Meta sends this once)
export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  if (mode === 'subscribe' && token === process.env.SALES_WHATSAPP_VERIFY_TOKEN) {
    console.log('[Sales Webhook] Verified successfully');
    return new NextResponse(challenge, { status: 200 });
  }

  console.warn('[Sales Webhook] Verification failed — invalid token');
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

// POST /api/whatsapp/webhook-sales — Receive messages & status updates
export async function POST(request: NextRequest) {
  const SALES_APP_SECRET = process.env.SALES_META_APP_SECRET;
  if (!SALES_APP_SECRET) {
    console.error('[Sales Webhook] SALES_META_APP_SECRET not configured');
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }

  // 1. Read raw body for HMAC validation
  const rawBody = await request.text();

  // 2. HMAC signature validation
  const signature = request.headers.get('x-hub-signature-256');
  if (!signature) {
    console.warn('[Sales Webhook] Missing X-Hub-Signature-256 header');
    return NextResponse.json({ error: 'Missing signature' }, { status: 401 });
  }

  const expectedSignature =
    'sha256=' +
    crypto.createHmac('sha256', SALES_APP_SECRET).update(rawBody).digest('hex');

  const sigBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
    console.warn('[Sales Webhook] Invalid HMAC signature');
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  // 3. Parse JSON
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  // 4. Extract webhook data
  const entry = body.entry?.[0];
  const changes = entry?.changes?.[0];
  const value = changes?.value;

  if (!value) {
    return NextResponse.json({ status: 'ok' });
  }

  // Handle incoming messages
  if (value.messages?.length) {
    try {
      const result = await saveSalesInboundMessage(body);

      if (result) {
        // Mark as read
        const msg = value.messages[0];
        try {
          await salesMarkMessageAsRead(msg.id);
        } catch { /* non-fatal */ }

        // Process AI in background after returning 200
        after(async () => {
          try {
            const settings = await getSalesAISettings();
            if (!settings.aiEnabled) return;

            // Get conversation context
            const history = await getConversationContext(result.conversationId, 20);

            // Generate AI reply
            const aiResponse = await generateSalesReply(
              result.messageText,
              history,
              result.clientName,
              settings.customInstructions
            );

            // Save AI suggestion
            await saveSalesAiSuggestion({
              conversationId: result.conversationId,
              messageId: msg.id,
              suggestedReply: aiResponse.reply,
              intent: aiResponse.intent,
              confidence: aiResponse.confidence,
              suggestedAction: aiResponse.suggestedAction,
            });

            // Auto-send if confidence is high enough and auto-send is enabled
            if (settings.autoSendEnabled && aiResponse.shouldAutoSend && aiResponse.confidence >= 0.85) {
              // Send address (phone or BSUID) — may differ from the thread id for a
              // username-only customer whose history lives on a phone-keyed thread.
              const waId = result.address;
              const { getDb } = await import('@/lib/whatsapp-sales-firestore');
              const convSnap = await getDb().collection('whatsapp_sales_conversations').doc(result.conversationId).get();
              const conv = convSnap.data();
              const expires = conv?.serviceWindowExpiresAt?.toMillis?.() || 0;
              if (expires > Date.now()) {
                const sentId = await salesSendTextMessage(waId, aiResponse.reply);
                await saveSalesOutboundMessage({
                  to: waId,
                  type: 'text',
                  content: { text: aiResponse.reply },
                  waMessageId: sentId,
                  sentBy: 'ai-claude',
                });
              }
            }
          } catch (aiError) {
            console.error('[Sales Webhook] AI processing error:', aiError);
          }
        });
      }
    } catch (err) {
      console.error('[Sales Webhook] Error saving inbound message:', err);
    }
  }

  // Handle status updates
  if (value.statuses?.length) {
    const status = value.statuses[0];
    try {
      await updateSalesMessageStatus(
        status.id,
        status.status,
        status.errors?.[0]
      );
    } catch (err) {
      console.error('[Sales Webhook] Error updating status:', err);
    }
  }

  return NextResponse.json({ status: 'ok' });
}
