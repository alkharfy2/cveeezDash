import { canAiAutoReply } from '@/lib/whatsapp/ai-policy-gate';
import { NextRequest, NextResponse, after } from 'next/server';
import crypto from 'crypto';
import {
  getSalesAISettings,
  saveSalesAiSuggestion,
} from '@/lib/whatsapp-sales-firestore';
import {
  saveInboundMessage,
  saveOutboundMessage,
  updateMessageStatus,
  uploadInboundMedia,
  rekeyChangedUserId,
  distributeOfficialInbound,
  parseMessageContent,
  getMessagePreview,
} from '@/lib/whatsapp-firestore';
import { salesSendTextMessage, salesMarkMessageAsRead } from '@/lib/whatsapp-sales-api';
import { generateSalesReply, getConversationContext } from '@/lib/sales-ai-service';
import { isFirestoreQuotaError } from '@/lib/firestore-errors';

/**
 * Same budget as the main webhook: the 200-ack goes out immediately and the media upload,
 * transcription, distribution and AI suggestion all run in `after()`, inside this window.
 */
export const maxDuration = 120;

const LINE = 'promptmaster' as const;
const CONVERSATIONS = 'sales_whatsapp_conversations';
const MESSAGES = 'sales_whatsapp_messages';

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

/**
 * POST /api/whatsapp/webhook-sales — PromptMaster's official number.
 *
 * Runs on the SAME save/ownership/distribution code as the Cveeez line (official-line.ts),
 * so the two numbers behave identically in the inbox: who sent each reply, auto-distribution
 * on the shift roster, exclusivity, shift coverage, unread backlog, media, voice notes.
 * What is deliberately NOT shared is the Cveeez AI (funnel, night sale, CV generation) —
 * it sells CVs. PromptMaster keeps its own suggestion-only AI below.
 */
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

  const value = body.entry?.[0]?.changes?.[0]?.value;
  if (!value) {
    return NextResponse.json({ status: 'ok' });
  }

  // 4. Incoming message
  if (value.messages?.length && !(await rekeyChangedUserId(value, LINE))) {
    let thread: Awaited<ReturnType<typeof saveInboundMessage>>;
    try {
      thread = await saveInboundMessage(body, LINE);
    } catch (err) {
      // Refuse so Meta redelivers — a 200 here drops the customer's message for good.
      // Redelivery is safe: the save dedups on the wamid (same rule as the main webhook).
      console.error('[Sales Webhook] Error saving inbound message:', err);
      const quota = isFirestoreQuotaError(err);
      return NextResponse.json(
        { error: 'save failed', code: quota ? 'firestore_quota' : 'save_failed' },
        { status: quota ? 503 : 500 },
      );
    }

    // null = duplicate redelivery (already processed) or a sender-less entry → no side effects.
    if (thread) {
      const msg = value.messages[0];
      const contact = value.contacts?.[0];
      const profileName: string = contact?.profile?.name || '';
      const { conversationId, address } = thread;
      // Text for notifications + the AI: the body/caption/button title, else the same
      // preview the inbox shows («📷 صورة», «🎵 رسالة صوتية») so the AI never gets "".
      const parsed = parseMessageContent(msg);
      const messageText: string = msg.text?.body || msg.image?.caption || msg.video?.caption
        || msg.document?.caption || getMessagePreview(parsed.type, parsed.content);
      const clientLabel = profileName || thread.phone || address;

      try {
        await salesMarkMessageAsRead(msg.id);
      } catch { /* non-fatal */ }

      // Media → R2 so the chat can show it, then transcribe voice notes (same as Cveeez).
      const mediaId = msg.image?.id || msg.video?.id || msg.audio?.id || msg.document?.id || msg.sticker?.id;
      if (mediaId) {
        const mimeType = msg.image?.mime_type || msg.video?.mime_type || msg.audio?.mime_type
          || msg.document?.mime_type || msg.sticker?.mime_type;
        after(async () => {
          try {
            const url = await uploadInboundMedia(msg.id, mediaId, mimeType, LINE);
            if (msg.audio?.id && url) {
              const { transcribeAndStore, isAutoTranscribeDisabled } = await import('@/lib/transcribe-message');
              if (!isAutoTranscribeDisabled()) {
                await transcribeAndStore({
                  messagesCollection: MESSAGES,
                  messageDocId: msg.id,
                  audioUrl: url,
                  mimeType: msg.audio.mime_type || 'audio/ogg',
                  conversationsCollection: CONVERSATIONS,
                  conversationId,
                  messageTsMs: msg.timestamp ? Number(msg.timestamp) * 1000 : Date.now(),
                });
              }
            }
          } catch (mediaErr) {
            console.error('[Sales Webhook] media/transcription error (non-fatal):', mediaErr);
          }
        });
      }

      // Distribution + notifications, then the shift-coverage sweep for this line.
      after(async () => {
        try {
          await distributeOfficialInbound({ lineId: LINE, conversationId, clientLabel, messageText });
        } catch (distErr) {
          console.error('[Sales Webhook] distribution error (non-fatal):', distErr);
        }
        try {
          const { checkAndEscalateStuckConversations } = await import('@/lib/escalation-check');
          await checkAndEscalateStuckConversations(CONVERSATIONS);
        } catch (escErr) {
          console.error('[Sales Webhook] escalation check error (non-fatal):', escErr);
        }
      });

      // PromptMaster AI: drafts a suggestion for the moderator. Auto-send is OFF unless the
      // official PromptMaster policy is suggestion-only even if a legacy switch is enabled.
      after(async () => {
        try {
          const settings = await getSalesAISettings();
          if (!settings.aiEnabled) return;

          const history = await getConversationContext(conversationId, 20);
          const aiResponse = await generateSalesReply(
            messageText,
            history,
            profileName,
            settings.customInstructions,
          );

          await saveSalesAiSuggestion({
            conversationId,
            messageId: msg.id,
            suggestedReply: aiResponse.reply,
            intent: aiResponse.intent,
            confidence: aiResponse.confidence,
            suggestedAction: aiResponse.suggestedAction,
          });

          if (settings.autoSendEnabled && aiResponse.shouldAutoSend && aiResponse.confidence >= 0.85
            && (await canAiAutoReply({ lineId: 'promptmaster', conversation: {}, nowMs: Date.now() })).allowed) {
            // Read the thread from the collection it actually lives in. This used to read
            // `whatsapp_sales_conversations` — a collection that does not exist — so the
            // window check always failed and auto-send could never fire.
            const { getDb } = await import('@/lib/whatsapp/db');
            const conv = (await getDb().collection(CONVERSATIONS).doc(conversationId).get()).data();
            const windowOpen = (conv?.serviceWindowExpiresAt?.toMillis?.() || 0) > Date.now();
            // Same stand-down rules as the Cveeez AI: never talk over a human. Paused by the
            // moderator, or the thread has a human owner → the AI only suggests.
            const owner = conv?.assignedModerator as string | undefined;
            const humanOwned = !!owner && owner !== 'AI';
            if (windowOpen && conv?.aiPaused !== true && !humanOwned) {
              const sentId = await salesSendTextMessage(address, aiResponse.reply);
              await saveOutboundMessage({
                to: address,
                type: 'text',
                content: { text: aiResponse.reply },
                waMessageId: sentId,
                sentBy: 'ai-claude',
                conversationId,
                line: LINE,
              });
            }
          }
        } catch (aiError) {
          console.error('[Sales Webhook] AI processing error:', aiError);
        }
      });
    }
  }

  // 5. Status updates (sent / delivered / read / failed) — every entry, not just the first.
  if (value.statuses?.length) {
    for (const status of value.statuses) {
      if (!status?.id || !status?.status) continue;
      try {
        await updateMessageStatus(
          status.id,
          status.status,
          status.errors?.[0]?.code,
          status.errors?.[0]?.title,
          LINE,
        );
      } catch (err) {
        console.error('[Sales Webhook] Error updating status:', err);
      }
    }
  }

  return NextResponse.json({ status: 'ok' });
}
