// WhatsApp Sales Firestore Service — PromptMaster channel
// Saves messages & conversations to separate collections to avoid interfering with Cveeez

import { initializeApp, getApps, cert, App } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import type { WhatsAppMessageType } from './types';
import { resolveInboundIdentity, officialSendAddress, isBsuid, type OfficialAddressable } from './whatsapp/identity';

// ====== Firebase Admin (reuse existing) ======

let app: App | undefined;
let db: ReturnType<typeof getFirestore> | null = null;

export function getDb() {
  if (db) return db;
  if (getApps().length > 0) {
    app = getApps()[0];
    db = getFirestore(app);
    return db;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    try {
      const serviceAccount = JSON.parse(serviceAccountJson);
      app = initializeApp({ credential: cert(serviceAccount) });
      db = getFirestore(app);
      return db;
    } catch (error) {
      console.error('Failed to parse FIREBASE_SERVICE_ACCOUNT:', error);
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error('Firebase Admin credentials not configured');
  }
  if (privateKey.includes('\\n')) {
    privateKey = privateKey.replace(/\\n/g, '\n');
  }
  privateKey = privateKey.replace(/^["']|["']$/g, '');

  app = initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
  db = getFirestore(app);
  return db;
}

// ====== Helpers ======

function normalizePhone(phone: string): string {
  return phone.startsWith('+') ? phone : `+${phone}`;
}

function stripPlus(phone: string): string {
  return phone.replace('+', '');
}

interface MessageContent {
  text?: string;
  mediaId?: string;
  mediaUrl?: string;
  storedMediaUrl?: string;
  mimeType?: string;
  fileName?: string;
  caption?: string;
  latitude?: number;
  longitude?: number;
  templateName?: string;
  buttonReplyId?: string;
  buttonReplyTitle?: string;
  reactionEmoji?: string;
  reactionMessageId?: string;
  replyToMessageId?: string;
  replyToPreview?: string;
  replyToDirection?: string;
}

function getMessagePreview(type: WhatsAppMessageType, content: MessageContent): string {
  switch (type) {
    case 'text': return content.text || '';
    case 'image': return content.caption || '📷 صورة';
    case 'document': return content.fileName || '📄 مستند';
    case 'audio': return '🎵 رسالة صوتية';
    case 'video': return content.caption || '🎥 فيديو';
    case 'location': return '📍 موقع';
    case 'interactive': return content.buttonReplyTitle || '🔘 رد تفاعلي';
    case 'reaction': return `${content.reactionEmoji || '👍'}`;
    case 'sticker': return '🏷️ ملصق';
    default: return '💬 رسالة';
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stripUndefined(obj: Record<string, any>): Record<string, any> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseMessageContent(msg: any): { type: WhatsAppMessageType; content: MessageContent } {
  const type = (msg.type || 'unknown') as WhatsAppMessageType;
  const content: MessageContent = {};

  // Context (reply)
  if (msg.context?.id) {
    content.replyToMessageId = msg.context.id;
  }

  switch (type) {
    case 'text':
      content.text = msg.text?.body || '';
      break;
    case 'image':
      content.mediaId = msg.image?.id;
      content.mimeType = msg.image?.mime_type;
      content.caption = msg.image?.caption;
      break;
    case 'document':
      content.mediaId = msg.document?.id;
      content.mimeType = msg.document?.mime_type;
      content.fileName = msg.document?.filename;
      content.caption = msg.document?.caption;
      break;
    case 'audio':
      content.mediaId = msg.audio?.id;
      content.mimeType = msg.audio?.mime_type;
      break;
    case 'video':
      content.mediaId = msg.video?.id;
      content.mimeType = msg.video?.mime_type;
      content.caption = msg.video?.caption;
      break;
    case 'sticker':
      content.mediaId = msg.sticker?.id;
      content.mimeType = msg.sticker?.mime_type;
      break;
    case 'location':
      content.latitude = msg.location?.latitude;
      content.longitude = msg.location?.longitude;
      break;
    case 'interactive':
      content.buttonReplyId = msg.interactive?.button_reply?.id || msg.interactive?.list_reply?.id;
      content.buttonReplyTitle = msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title;
      break;
    case 'reaction':
      content.reactionEmoji = msg.reaction?.emoji;
      content.reactionMessageId = msg.reaction?.message_id;
      break;
  }

  return { type, content };
}

// ====== Collections (separate from main Cveeez WhatsApp) ======

const SALES_MESSAGES = 'sales_whatsapp_messages';
const SALES_CONVERSATIONS = 'sales_whatsapp_conversations';

// ====== Save Inbound Message ======

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function saveSalesInboundMessage(webhookData: any): Promise<{
  conversationId: string;
  /** Phone digits or BSUID — what the sales send helpers should be given. */
  address: string;
  messageText: string;
  clientName: string;
  isNewConversation: boolean;
} | null> {
  const db = getDb();
  const entry = webhookData.entry?.[0];
  const change = entry?.changes?.[0];
  const value = change?.value;

  if (!value?.messages?.length) return null;

  const msg = value.messages[0];
  const contact = value.contacts?.[0];
  const metadata = value.metadata;

  const messageId = msg.id;
  if (!messageId) return null;

  // Idempotency
  const msgRef = db.collection(SALES_MESSAGES).doc(messageId);
  const existing = await msgRef.get();
  if (existing.exists) return null;

  const { type, content } = parseMessageContent(msg);

  const to = metadata?.display_phone_number || process.env.SALES_WHATSAPP_PHONE_NUMBER_ID || '';
  // Same identity rules as the main line (src/lib/whatsapp/identity.ts): phone
  // first, else the BSUID of a username-only customer; neither → skip, never 500.
  const identity = resolveInboundIdentity(value);
  const profileName = identity.profileName;
  if (!identity.address) {
    console.warn('[sales] inbound entry without a sender — skipped', { id: messageId, type: msg.type, keys: Object.keys(msg) });
    return null;
  }
  let conversationId = identity.phone || identity.userId!;
  const from = conversationId;
  const waId = conversationId;
  // A known customer who now writes as username-only keeps their phone-keyed
  // thread; a BSUID-keyed thread adopts the phone once Meta discloses it.
  let convRef = db.collection(SALES_CONVERSATIONS).doc(conversationId);
  let convSnap = await convRef.get();
  if (!convSnap.exists && identity.userId) {
    const byUser = await db.collection(SALES_CONVERSATIONS).where('clientUserId', '==', identity.userId).limit(1).get();
    if (!byUser.empty) { convSnap = byUser.docs[0]; convRef = convSnap.ref; conversationId = convSnap.id; }
  }
  const address = convSnap.exists
    ? (officialSendAddress({ id: conversationId, ...(convSnap.data() as OfficialAddressable) }) || identity.address)
    : identity.address;

  const now = Timestamp.now();
  const msgTimestamp = msg.timestamp
    ? Timestamp.fromMillis(parseInt(msg.timestamp) * 1000)
    : now;

  // Save message
  const messageData = {
    conversationId,
    from: normalizePhone(from),
    to: normalizePhone(to),
    direction: 'inbound' as const,
    type,
    content,
    status: 'delivered' as const,
    timestamp: msgTimestamp,
    channel: 'sales' as const,
    metadata: {
      profileName,
      phoneNumberId: metadata?.phone_number_id,
      waId,
      ...(identity.userId ? { userId: identity.userId } : {}),
      ...(identity.username ? { username: identity.username } : {}),
    },
    createdAt: now,
  };

  await msgRef.set(messageData);

  // Update or create conversation
  const preview = getMessagePreview(type, content);
  let isNewConversation = false;

  if (convSnap.exists) {
    await convRef.update({
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'inbound',
      unreadCount: FieldValue.increment(1),
      messageCount: FieldValue.increment(1),
      status: 'active',
      updatedAt: now,
      ...(profileName && { clientName: profileName }),
      ...(identity.userId ? { clientUserId: identity.userId } : {}),
      ...(identity.username ? { clientUsername: identity.username } : {}),
      ...(identity.phone && !convSnap.get('clientPhone') ? { clientPhone: normalizePhone(identity.phone), phonePending: FieldValue.delete() } : {}),
    });
  } else {
    isNewConversation = true;
    await convRef.set({
      clientName: profileName,
      // Phone-less (username-only) customer: keyed by BSUID, flagged like a gateway lid thread.
      clientPhone: identity.phone ? normalizePhone(identity.phone) : null,
      ...(identity.userId ? { clientUserId: identity.userId } : {}),
      ...(identity.username ? { clientUsername: identity.username } : {}),
      ...(identity.phone ? {} : { phonePending: true }),
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'inbound',
      unreadCount: 1,
      status: 'active' as const,
      messageCount: 1,
      firstMessageAt: now,
      source: 'direct',
      channel: 'sales',
      isInServiceWindow: true,
      serviceWindowExpiresAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now,
    });
  }

  return {
    conversationId,
    address,
    messageText: content.text || preview,
    clientName: profileName,
    isNewConversation,
  };
}

// ====== Save Outbound Message ======

export async function saveSalesOutboundMessage(data: {
  to: string;
  type: WhatsAppMessageType;
  content: MessageContent;
  waMessageId: string;
  sentBy: string;
  clientName?: string;
}): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();
  let conversationId = stripPlus(data.to);
  // Same seam as the main line's saveOutboundMessage: a thread keyed by the
  // other identity (BSUID-keyed thread answered on its phone, or vice versa)
  // is looked up only when nothing sits at the derived id.
  let convRef = db.collection(SALES_CONVERSATIONS).doc(conversationId);
  let convSnap = await convRef.get();
  if (!convSnap.exists) {
    const byKey = isBsuid(data.to)
      ? await db.collection(SALES_CONVERSATIONS).where('clientUserId', '==', data.to).limit(1).get()
      : await db.collection(SALES_CONVERSATIONS).where('clientPhone', '==', normalizePhone(data.to)).limit(1).get();
    if (!byKey.empty) { convSnap = byKey.docs[0]; convRef = convSnap.ref; conversationId = convSnap.id; }
  }
  const from = process.env.SALES_WHATSAPP_PHONE_NUMBER_ID || '';

  // Save message
  const msgRef = db.collection(SALES_MESSAGES).doc(data.waMessageId);
  await msgRef.set({
    conversationId,
    from: normalizePhone(from),
    to: normalizePhone(data.to),
    direction: 'outbound',
    type: data.type,
    content: stripUndefined(data.content),
    status: 'sent',
    timestamp: now,
    channel: 'sales' as const,
    metadata: { phoneNumberId: from },
    createdAt: now,
  });

  // Update conversation
  const preview = getMessagePreview(data.type, data.content);

  if (convSnap.exists) {
    const convData = convSnap.data();
    const updateData: Record<string, unknown> = {
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'outbound',
      messageCount: FieldValue.increment(1),
      updatedAt: now,
    };
    if (!convData?.firstResponseAt) {
      updateData.firstResponseAt = now;
      if (convData?.firstMessageAt) {
        const firstMsgTime = convData.firstMessageAt.toMillis();
        updateData.responseTimeSeconds = Math.round((Date.now() - firstMsgTime) / 1000);
      }
    }
    await convRef.update(updateData);
  } else {
    await convRef.set({
      clientName: data.clientName || '',
      clientPhone: normalizePhone(data.to),
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'outbound',
      unreadCount: 0,
      status: 'active',
      messageCount: 1,
      firstMessageAt: now,
      firstResponseAt: now,
      source: 'unknown',
      channel: 'sales',
      isInServiceWindow: false,
      createdAt: now,
      updatedAt: now,
    });
  }
}

// ====== Update Message Status ======

export async function updateSalesMessageStatus(
  messageId: string,
  status: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _errorInfo?: any
): Promise<void> {
  const db = getDb();
  const msgRef = db.collection(SALES_MESSAGES).doc(messageId);
  const snap = await msgRef.get();
  if (!snap.exists) return;

  const statusOrder = { sent: 1, delivered: 2, read: 3, failed: 0 };
  const currentStatus = snap.data()?.status || 'sent';
  const currentOrder = statusOrder[currentStatus as keyof typeof statusOrder] ?? 0;
  const newOrder = statusOrder[status as keyof typeof statusOrder] ?? 0;

  if (newOrder > currentOrder || status === 'failed') {
    await msgRef.update({
      status,
      ...(status === 'read' && { readAt: Timestamp.now() }),
    });
  }
}

// ====== Get Sales AI Settings ======

export interface SalesAISettings {
  aiEnabled: boolean;
  autoSendEnabled: boolean;
  customInstructions?: string;
}

export async function getSalesAISettings(): Promise<SalesAISettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('ai_sales').get();
  if (!snap.exists) {
    return { aiEnabled: true, autoSendEnabled: false };
  }
  const data = snap.data()!;
  return {
    aiEnabled: data.aiEnabled ?? true,
    autoSendEnabled: data.autoSendEnabled ?? false,
    customInstructions: data.customInstructions ?? undefined,
  };
}

// ====== Save AI Suggestion ======

export async function saveSalesAiSuggestion(data: {
  conversationId: string;
  messageId: string;
  suggestedReply: string;
  intent: string;
  confidence: number;
  suggestedAction?: string;
}): Promise<void> {
  const db = getDb();
  // suggestedAction is optional and the sales webhook forwards it unconditionally, so an AI reply
  // that doesn't set one would put `suggestedAction: undefined` in the document — a value Firestore
  // refuses, which would throw away the whole suggestion instead of saving it without the field.
  const { suggestedAction, ...rest } = data;
  await db.collection('sales_ai_suggestions').add({
    ...rest,
    ...(suggestedAction ? { suggestedAction } : {}),
    channel: 'sales',
    createdAt: Timestamp.now(),
    status: 'pending',
  });
}

// ====== Get Latest AI Suggestion ======

export async function getSalesAiSuggestion(conversationId: string): Promise<Record<string, unknown> | null> {
  const db = getDb();
  const snap = await db.collection('sales_ai_suggestions')
    .where('conversationId', '==', conversationId)
    .where('status', '==', 'pending')
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();

  if (snap.empty) return null;
  return { id: snap.docs[0].id, ...snap.docs[0].data() };
}
