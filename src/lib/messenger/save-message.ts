// Firestore writes for the Messenger channel. Mirrors src/lib/whatsapp/messages.ts
// but keyed on the Page-Scoped ID (PSID) instead of a phone number, and writes to
// the dedicated `messenger_conversations` / `messenger_messages` collections so the
// unified inbox can merge + badge them as "Messenger".
//
// Design note: the PSID is stored in BOTH the doc id AND `clientPhone`. The chat
// panel derives the outbound recipient from `clientPhone`, so reusing the PSID
// there lets the existing send composer work unchanged against /api/messenger/send.

import { getDb, Timestamp, FieldValue, type MessageContent } from '../whatsapp/db';
import { getMessagePreview, stripUndefined } from '../whatsapp/message-helpers';
import { resolveSenderName } from '../whatsapp/messages';
import { getMessengerProfile } from '../messenger-api';
import type { WhatsAppMessageType } from '../types';
import { isAutomatedEvidence } from '../quality/conversation-evidence';
import { isHumanSender } from '../whatsapp/ownership';
import { assignConversation } from '../whatsapp/assign';

const CONV_COLLECTION = 'messenger_conversations';
const MSG_COLLECTION = 'messenger_messages';

const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

interface InboundAttachment {
  type: string; // image | video | audio | file | fallback | ...
  url?: string;
}

// Map a Messenger attachment type onto our shared WhatsAppMessageType enum.
const ATTACHMENT_TYPE_MAP: Record<string, WhatsAppMessageType> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  file: 'document',
};

export async function saveInboundMessengerMessage(params: {
  psid: string;
  mid: string;
  text?: string;
  attachments?: InboundAttachment[];
  timestampMs?: number;
  pageId?: string;
  /** Brand of the page (src/lib/messenger/pages.ts). Omitted = the primary page's 'cveeez'. */
  brandId?: string;
}): Promise<void> {
  const { psid, mid } = params;
  const pageId = params.pageId || (process.env.MESSENGER_PAGE_ID || '').trim();
  const brandId = params.brandId || 'cveeez';
  if (!psid || !mid) return;

  const db = getDb();

  // Idempotency: Meta can redeliver the same webhook.
  const msgRef = db.collection(MSG_COLLECTION).doc(mid);
  const existing = await msgRef.get();
  if (existing.exists) return;

  // Resolve type + content (first attachment wins, else text).
  let type: WhatsAppMessageType = 'text';
  const content: MessageContent = {};
  const att = params.attachments?.[0];
  if (att) {
    type = ATTACHMENT_TYPE_MAP[att.type] || 'document';
    if (att.url) content.mediaUrl = att.url;
    if (params.text) content.caption = params.text;
  } else {
    content.text = params.text || '';
  }

  const now = Timestamp.now();
  const msgTimestamp = params.timestampMs ? Timestamp.fromMillis(params.timestampMs) : now;

  await msgRef.set({
    conversationId: psid,
    from: psid,
    to: pageId,
    direction: 'inbound' as const,
    type,
    content: stripUndefined(content),
    status: 'delivered' as const,
    timestamp: msgTimestamp,
    metadata: { psid, pageId: params.pageId || null },
    brandId,
    createdAt: now,
  });

  const convRef = db.collection(CONV_COLLECTION).doc(psid);
  const convSnap = await convRef.get();
  const preview = getMessagePreview(type, content);

  if (convSnap.exists) {
    await convRef.update({
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'inbound',
      unreadCount: FieldValue.increment(1),
      messageCount: FieldValue.increment(1),
      isInServiceWindow: true,
      serviceWindowExpiresAt: Timestamp.fromMillis(Date.now() + WINDOW_24H_MS),
      status: 'active',
      pageId,
      brandId,
      updatedAt: now,
    });
  } else {
    // First message from this PSID — fetch the display name + avatar once.
    const profile = await getMessengerProfile(psid, pageId);
    await convRef.set({
      clientName: profile.name || '',
      clientPhone: psid, // PSID doubles as the outbound recipient id
      clientAvatar: profile.profilePic || '',
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'inbound',
      unreadCount: 1,
      status: 'active',
      messageCount: 1,
      firstMessageAt: now,
      source: 'messenger',
      pageId,
      brandId,
      isInServiceWindow: true,
      serviceWindowExpiresAt: Timestamp.fromMillis(Date.now() + WINDOW_24H_MS),
      createdAt: now,
      updatedAt: now,
    });
  }
}

export async function saveOutboundMessengerMessage(data: {
  to: string; // PSID
  type: WhatsAppMessageType;
  content: MessageContent;
  messageId: string;
  sentBy: string;
  clientName?: string;
  /** The conversation's page (src/lib/messenger/pages.ts). Omitted = the primary page. */
  pageId?: string;
  brandId?: string;
  automated?: boolean;
}): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();
  const psid = data.to;
  const pageId = data.pageId || (process.env.MESSENGER_PAGE_ID || '').trim();
  const brandId = data.brandId || 'cveeez';

  const sentByName = await resolveSenderName(data.sentBy);

  await db.collection(MSG_COLLECTION).doc(data.messageId).set({
    conversationId: psid,
    from: pageId,
    to: psid,
    direction: 'outbound' as const,
    type: data.type,
    content: stripUndefined(data.content),
    status: 'sent' as const,
    sentBy: data.sentBy,
    automated: isAutomatedEvidence({ id: data.messageId, sentBy: data.sentBy, automated: data.automated }),
    ...(sentByName ? { sentByName } : {}),
    timestamp: now,
    metadata: { psid },
    brandId,
    createdAt: now,
    updatedAt: FieldValue.serverTimestamp(),
  });

  const convRef = db.collection(CONV_COLLECTION).doc(psid);
  const preview = getMessagePreview(data.type, data.content);
  const humanSender = isHumanSender(data.sentBy, data.automated);

  const existed = await db.runTransaction(async (tx) => {
    const convSnap = await tx.get(convRef);
    if (!convSnap.exists) return false;
    const convData = convSnap.data();
    const update: Record<string, unknown> = {
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'outbound',
      messageCount: FieldValue.increment(1),
      updatedAt: now,
    };
    if (!convData?.firstResponseAt) {
      update.firstResponseAt = now;
      if (convData?.firstMessageAt) {
        update.responseTimeSeconds = Math.round((Date.now() - convData.firstMessageAt.toMillis()) / 1000);
      }
    }
    // Ownership like the gateway (saveGatewayOutboundMessage) and the official line: a
    // human reply ends the coverage wait, the first human reply on an unowned thread takes
    // it, and a colleague who covers keeps seeing the thread through `coveredBy`.
    let ownershipFields = {};
    if (humanSender) {
      const owner = convData?.assignedModerator as string | undefined;
      Object.assign(update, {
        unreadCount: 0,
        needsCoverage: false,
        coverageSince: null,
        ...(owner && owner !== 'AI' && owner !== data.sentBy
          ? { coveredBy: FieldValue.arrayUnion(data.sentBy) }
          : owner === data.sentBy
            ? { coveredBy: [] }
            : {}),
        ...(!convData?.firstModeratorReplyAt ? { firstModeratorReplyAt: now } : {}),
      });
      if (!owner) {
        const result = await assignConversation(db, {
          collection: CONV_COLLECTION, conversationId: psid,
          to: data.sentBy, name: sentByName ?? null, reason: 'manual', by: data.sentBy,
          transaction: tx, guard: (c) => !c.assignedModerator,
        });
        if (result.changed) ownershipFields = result.ownershipFields || {};
      }
    }
    tx.update(convRef, { ...update, ...ownershipFields });
    return true;
  });

  if (!existed) {
    await convRef.set({
      clientName: data.clientName || '',
      clientPhone: psid,
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'outbound',
      unreadCount: 0,
      status: 'active',
      messageCount: 1,
      firstMessageAt: now,
      firstResponseAt: now,
      source: 'messenger',
      pageId,
      brandId,
      isInServiceWindow: false,
      createdAt: now,
      updatedAt: now,
    });
  }
}
