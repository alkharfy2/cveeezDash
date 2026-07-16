import { NextRequest, NextResponse } from 'next/server';
import { after } from 'next/server';
import crypto from 'crypto';
import { mapContactToPsid } from '@/lib/messenger/sendpulse';
import { getDb, Timestamp, FieldValue } from '@/lib/whatsapp/db';

// POST /api/messenger/sendpulse-webhook?token=... — inbound Messenger messages
// relayed by SendPulse (whose Meta app is approved, unlike ours which awaits
// pages_messaging review). SendPulse webhooks have NO signature mechanism —
// the URL token IS the credential. Body is a JSON ARRAY of events; delivery is
// at-most-once (no documented retries), so respond 200 fast and write
// idempotently on message id.

const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

function timingSafeEq(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

// The exact Messenger channel_data shape is undocumented (docs only show the
// WhatsApp flavor) — extract defensively with fallbacks.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractText(e: any): string {
  const m = e?.info?.message?.channel_data?.message;
  if (typeof m?.text === 'string') return m.text; // Meta-native {text:"..."}
  if (typeof m?.text?.body === 'string') return m.text.body; // WhatsApp-style
  if (typeof e?.contact?.last_message === 'string') return e.contact.last_message;
  return '';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractMessageId(e: any): string {
  const m = e?.info?.message;
  const id = m?.channel_data?.message?.id || m?.channel_data?.message?.mid || m?.channel_data?.message_id || m?.id;
  return id ? String(id).replace(/[\/#?]/g, '_') : '';
}

export async function POST(request: NextRequest) {
  const expected = (process.env.SENDPULSE_WEBHOOK_TOKEN || '').trim();
  const provided = request.nextUrl.searchParams.get('token') || '';
  if (!expected || !timingSafeEq(provided, expected)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let events: any[];
  try {
    const body = await request.json();
    events = Array.isArray(body) ? body : [body];
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const pageId = (process.env.MESSENGER_PAGE_ID || '').trim();
  const db = getDb();

  // Debug: log raw payloads to R2 while the Messenger channel_data shape is
  // unconfirmed (same pattern as the WhatsApp webhook). Non-fatal.
  after(async () => {
    try {
      const { PutObjectCommand } = await import('@aws-sdk/client-s3');
      const { r2Client, R2_BUCKET } = await import('@/lib/r2');
      await r2Client.send(new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: `sendpulse-logs/${Date.now()}-${events[0]?.title || 'unknown'}.json`,
        Body: JSON.stringify(events, null, 2).slice(0, 50000),
        ContentType: 'application/json',
      }));
    } catch { /* non-fatal */ }
  });

  for (const e of events) {
    try {
      if (e?.title !== 'incoming_message') continue;
      // Don't gate on e.service — its FB value is unconfirmed in docs.
      // Verify the event belongs to our page when external_id is present.
      if (e?.bot?.external_id && pageId && String(e.bot.external_id) !== pageId) continue;

      const contactId = e?.contact?.id ? String(e.contact.id) : '';
      if (!contactId) continue;

      // Bridge SendPulse contact → PSID (cached after first lookup) so the
      // conversation merges with the existing PSID-keyed inbox.
      const info = await mapContactToPsid(contactId);
      const convKey = info?.psid || `sp_${contactId}`; // fallback key — never drop a message
      const clientName = info?.name || e?.contact?.name || e?.contact?.username || '';

      const text = extractText(e);
      const mid = extractMessageId(e) || `sp_${contactId}_${e?.date || Date.now()}`;

      // Idempotent write (poll importer may have raced us on the same Graph mid).
      const msgRef = db.collection('messenger_messages').doc(mid);
      if ((await msgRef.get()).exists) continue;

      const tsMs = e?.date ? Number(e.date) * 1000 : Date.now();
      const now = Timestamp.now();
      await msgRef.set({
        conversationId: convKey,
        from: convKey,
        to: pageId,
        direction: 'inbound' as const,
        type: 'text' as const,
        content: { text: text || '[مرفق]' },
        status: 'delivered' as const,
        timestamp: Timestamp.fromMillis(tsMs),
        metadata: { psid: info?.psid || null, sendpulseContactId: contactId, viaSendpulse: true },
        createdAt: now,
      });

      const convRef = db.collection('messenger_conversations').doc(convKey);
      const convSnap = await convRef.get();
      const base = {
        clientName: clientName || (convSnap.data()?.clientName ?? ''),
        clientPhone: convKey,
        sendpulseContactId: contactId,
        ...(info?.profilePic ? { clientAvatar: info.profilePic } : {}),
        lastMessage: (text || '[مرفق]').slice(0, 100),
        lastMessageAt: Timestamp.fromMillis(tsMs),
        lastMessageDirection: 'inbound' as const,
        status: 'active',
        source: 'messenger',
        isInServiceWindow: true,
        serviceWindowExpiresAt: Timestamp.fromMillis(tsMs + WINDOW_24H_MS),
        updatedAt: now,
      };
      if (convSnap.exists) {
        await convRef.set(
          { ...base, unreadCount: FieldValue.increment(1), messageCount: FieldValue.increment(1) },
          { merge: true }
        );
      } else {
        await convRef.set({
          ...base,
          unreadCount: 1,
          messageCount: 1,
          firstMessageAt: Timestamp.fromMillis(tsMs),
          createdAt: now,
        });
      }

      // Co-Pilot suggestion for inbound text (post-response, non-blocking).
      if (text) {
        after(async () => {
          try {
            const { generateAndSaveMessengerSuggestion } = await import('@/lib/messenger/ai-suggestion');
            await generateAndSaveMessengerSuggestion(convKey, mid, clientName || undefined);
          } catch (err) {
            console.error('SendPulse suggestion failed (non-fatal):', err);
          }
          // Heat classification so the inbox heat filter works on messenger too.
          try {
            const { classifyConversationIfDue } = await import('@/lib/whatsapp/classify-conversation');
            await classifyConversationIfDue(convKey, 'messenger_conversations', 'messenger_messages', clientName || undefined);
          } catch { /* non-fatal */ }
        });
      }
    } catch (err) {
      console.error('SendPulse webhook event failed (continuing):', err);
    }
  }

  return NextResponse.json({ status: 'ok' });
}
