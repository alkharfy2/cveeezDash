import { initializeApp, getApps, cert, App } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import type {
  WhatsAppMessageType,
  WhatsAppMessageStatus,
  WhatsAppConversationStatus,
} from './types';

// Local content type matching WhatsAppMessage['content'] to avoid
// client/admin Timestamp type conflicts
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
  isNote?: boolean;
  noteBy?: string;
}

// ====== Firebase Admin Initialization ======

let app: App | undefined;
let db: ReturnType<typeof getFirestore> | null = null;

function getDb() {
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

  app = initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  });
  db = getFirestore(app);
  return db;
}

// ====== Phone Helpers ======

function normalizePhone(phone: string): string {
  return phone.startsWith('+') ? phone : `+${phone}`;
}

function stripPlus(phone: string): string {
  return phone.replace('+', '');
}

// ====== Message Content Helpers ======

function getMessagePreview(type: WhatsAppMessageType, content: MessageContent): string {
  switch (type) {
    case 'text': return content.text || '';
    case 'image': return content.caption || '📷 صورة';
    case 'document': return content.fileName || '📄 مستند';
    case 'audio': return '🎵 رسالة صوتية';
    case 'video': return content.caption || '🎥 فيديو';
    case 'location': return '📍 موقع';
    case 'interactive': return content.buttonReplyTitle || '🔘 رد تفاعلي';
    case 'button': return `🔘 ${content.buttonReplyTitle || content.text || 'رد سريع'}`;
    case 'reaction': return `${content.reactionEmoji || '👍'}`;
    case 'sticker': return '🏷️ ملصق';
    case 'contacts': return '📇 جهة اتصال';
    case 'template': return content.text || `📋 ${content.templateName || 'قالب'}`;
    default: return 'رسالة';
  }
}

function mimeToExtension(mime: string): string {
  const map: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'video/mp4': 'mp4', 'video/3gpp': '3gp',
    'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/aac': 'aac', 'audio/amr': 'amr',
    'application/pdf': 'pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/msword': 'doc',
  };
  return map[mime] || 'bin';
}

// Remove undefined values (Firestore rejects them)
function stripUndefined(obj: MessageContent): MessageContent {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as MessageContent;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseMessageContent(msg: any): { type: WhatsAppMessageType; content: MessageContent } {
  const type = (msg.type || 'unknown') as WhatsAppMessageType;
  const content: MessageContent = {};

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
    case 'location':
      content.latitude = msg.location?.latitude;
      content.longitude = msg.location?.longitude;
      break;
    case 'interactive':
      content.buttonReplyId = msg.interactive?.button_reply?.id || msg.interactive?.list_reply?.id;
      content.buttonReplyTitle = msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title;
      break;
    case 'sticker':
      content.mediaId = msg.sticker?.id;
      content.mimeType = msg.sticker?.mime_type;
      break;
    case 'reaction':
      content.reactionEmoji = msg.reaction?.emoji;
      content.reactionMessageId = msg.reaction?.message_id;
      break;
    case 'contacts':
      content.text = msg.contacts?.[0]?.name?.formatted_name || 'جهة اتصال';
      break;
    case 'button':
      // Quick Reply button responses from templates
      content.text = msg.button?.text || '';
      content.buttonReplyTitle = msg.button?.text || '';
      content.buttonReplyId = msg.button?.payload || '';
      break;
    default:
      content.text = JSON.stringify(msg);
  }

  // Parse context (quote reply from client)
  if (msg.context?.id) {
    content.replyToMessageId = msg.context.id;
  }

  return { type, content: stripUndefined(content) };
}

// ====== Messages ======

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function saveInboundMessage(webhookData: any): Promise<void> {
  const db = getDb();
  const entry = webhookData.entry?.[0];
  const change = entry?.changes?.[0];
  const value = change?.value;

  if (!value?.messages?.length) return;

  const msg = value.messages[0];
  const contact = value.contacts?.[0];
  const metadata = value.metadata;

  // Extract referral (Click-to-WhatsApp ad tracking)
  const referral = msg.referral || value.referral || null;

  const messageId = msg.id;
  if (!messageId) return;

  // Idempotency: check if message already exists
  const msgRef = db.collection('whatsapp_messages').doc(messageId);
  const existing = await msgRef.get();
  if (existing.exists) return;

  const { type, content } = parseMessageContent(msg);

  const from = msg.from; // e.g. "201012345678"
  const to = metadata?.display_phone_number || process.env.WHATSAPP_PHONE_NUMBER_ID || '';
  const profileName = contact?.profile?.name || '';
  const waId = contact?.wa_id || from;
  const conversationId = stripPlus(waId);

  const now = Timestamp.now();
  const msgTimestamp = msg.timestamp
    ? Timestamp.fromMillis(parseInt(msg.timestamp) * 1000)
    : now;

  // Save message IMMEDIATELY (before media download) so it appears in chat
  const messageData = {
    conversationId,
    from: normalizePhone(from),
    to: normalizePhone(to),
    direction: 'inbound' as const,
    type,
    content,
    status: 'delivered' as const,
    timestamp: msgTimestamp,
    metadata: {
      profileName,
      phoneNumberId: metadata?.phone_number_id,
      waId,
    },
    createdAt: now,
  };

  await msgRef.set(messageData);

  // Update or create conversation
  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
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
      serviceWindowExpiresAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000),
      status: 'active',
      updatedAt: now,
      windowReopenAttempts: 0,
    });
  } else {
    // New conversation
    const convData: Record<string, unknown> = {
      clientName: profileName,
      clientPhone: normalizePhone(from),
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'inbound',
      unreadCount: 1,
      status: 'active',
      messageCount: 1,
      firstMessageAt: now,
      source: referral?.ctwa_clid ? 'ad' : 'unknown',
      isInServiceWindow: true,
      serviceWindowExpiresAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now,
    };

    // Save ctwa_clid and referral info if from ad
    if (referral?.ctwa_clid) {
      convData.ctwaClid = referral.ctwa_clid;
      convData.referral = {
        sourceUrl: referral.source_url || null,
        headline: referral.headline || null,
        body: referral.body || null,
        sourceId: referral.source_id || null,
        sourceType: referral.source_type || null,
      };
    }

    await convRef.set(convData);

    // Try to link to existing client
    const clientId = await findClientByPhone(normalizePhone(from));
    if (clientId) {
      await convRef.update({ clientId });
    }
  }

}

/**
 * Upload inbound media to R2 and update Firestore message.
 * Called from webhook after() so it runs AFTER the 200 response.
 */
export async function uploadInboundMedia(
  messageWamid: string,
  mediaId: string,
  mimeType?: string
): Promise<string | null> {
  const db = getDb();
  const msgRef = db.collection('whatsapp_messages').doc(messageWamid);

  try {
    const { getMediaUrl, downloadMedia } = await import('@/lib/whatsapp-api');
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    const { r2Client, R2_BUCKET, R2_PUBLIC_URL } = await import('@/lib/r2');

    const waMediaUrl = await getMediaUrl(mediaId);
    const mediaBuffer = await downloadMedia(waMediaUrl);
    const ext = mimeToExtension(mimeType || 'application/octet-stream');
    const filePath = `whatsapp-media/${Date.now()}-${mediaId}.${ext}`;

    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: filePath,
        Body: mediaBuffer,
        ContentType: mimeType || 'application/octet-stream',
        CacheControl: 'public, max-age=31536000',
      })
    );

    const publicUrl = `${R2_PUBLIC_URL}/${filePath}`;
    await msgRef.update({ 'content.mediaUrl': publicUrl });
    console.log(`Media uploaded to R2 for message ${messageWamid}: ${publicUrl}`);
    return publicUrl;
  } catch (mediaError) {
    console.error(`Failed to upload media for message ${messageWamid}:`, mediaError);
    return null;
  }
}

export async function saveOutboundMessage(data: {
  to: string;
  type: WhatsAppMessageType;
  content: MessageContent;
  waMessageId: string;
  sentBy: string;
  clientName?: string;
}): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();
  const conversationId = stripPlus(data.to);
  const from = process.env.WHATSAPP_PHONE_NUMBER_ID || '';

  // Save message
  const msgRef = db.collection('whatsapp_messages').doc(data.waMessageId);
  const messageData = {
    conversationId,
    from: normalizePhone(from),
    to: normalizePhone(data.to),
    direction: 'outbound',
    type: data.type,
    content: stripUndefined(data.content),
    status: 'sent',
    sentBy: data.sentBy,
    timestamp: now,
    metadata: {
      phoneNumberId: from,
    },
    createdAt: now,
  };
  await msgRef.set(messageData);

  // Update conversation
  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
  const convSnap = await convRef.get();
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

    // Reset follow-up counter when a human moderator replies (not auto-follow-up/system messages)
    if (data.sentBy && !['auto-follow-up', 'ai-auto-reply', 'ai-hybrid-reply', 'escalation-system', 'feedback-system', 'optout-system'].includes(data.sentBy)) {
      updateData.autoFollowUpsSent = 0;
      updateData.lastAutoFollowUpAt = null;
    }

    // Calculate response time if this is the first outbound message
    if (!convData?.firstResponseAt) {
      updateData.firstResponseAt = now;
      if (convData?.firstMessageAt) {
        const firstMsgTime = convData.firstMessageAt.toMillis();
        updateData.responseTimeSeconds = Math.round((Date.now() - firstMsgTime) / 1000);
      }
    }

    await convRef.update(updateData);
  } else {
    // Create conversation for outbound-first scenario
    const convData = {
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
      isInServiceWindow: false,
      createdAt: now,
      updatedAt: now,
    };
    await convRef.set(convData);
  }
}

export async function updateMessageStatus(
  messageId: string,
  status: WhatsAppMessageStatus,
  errorCode?: number,
  errorMessage?: string
): Promise<void> {
  const db = getDb();
  const msgRef = db.collection('whatsapp_messages').doc(messageId);
  const snap = await msgRef.get();
  if (!snap.exists) return;

  const updateData: Record<string, unknown> = { status };
  if (errorCode !== undefined) {
    updateData['metadata.errorCode'] = errorCode;
    updateData['metadata.errorMessage'] = errorMessage || '';
  }

  await msgRef.update(updateData);
}

// ====== Conversations ======

export async function getConversations(filters?: {
  status?: WhatsAppConversationStatus;
  assignedModerator?: string;
  limit?: number;
}): Promise<Record<string, unknown>[]> {
  const db = getDb();
  let q = db.collection('whatsapp_conversations').orderBy('lastMessageAt', 'desc');

  if (filters?.status) {
    q = q.where('status', '==', filters.status) as typeof q;
  }
  if (filters?.assignedModerator) {
    q = q.where('assignedModerator', '==', filters.assignedModerator) as typeof q;
  }
  if (filters?.limit) {
    q = q.limit(filters.limit);
  }

  const snap = await q.get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
}

export async function getConversationMessages(
  conversationId: string,
  limit = 50,
  before?: Timestamp
): Promise<Record<string, unknown>[]> {
  const db = getDb();
  let q = db.collection('whatsapp_messages')
    .where('conversationId', '==', conversationId)
    .orderBy('timestamp', 'asc');

  if (before) {
    q = q.where('timestamp', '<', before) as typeof q;
  }

  q = q.limit(limit);

  const snap = await q.get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
}

export async function markConversationRead(conversationId: string): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    unreadCount: 0,
    updatedAt: Timestamp.now(),
  });
}

export async function assignModerator(
  conversationId: string,
  moderatorId: string,
  moderatorName: string
): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    assignedModerator: moderatorId,
    assignedModeratorName: moderatorName,
    updatedAt: Timestamp.now(),
  });
}

// ====== AI Pause per Conversation ======

export async function setConversationAiPaused(
  conversationId: string,
  paused: boolean
): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    aiPaused: paused,
    updatedAt: Timestamp.now(),
  });
}

export async function isConversationAiPaused(conversationId: string): Promise<boolean> {
  const db = getDb();
  const snap = await db.collection('whatsapp_conversations').doc(conversationId).get();
  return snap.exists ? (snap.data()?.aiPaused === true) : false;
}

// ====== Conversation Tags ======

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getConversation(conversationId: string): Promise<any | null> {
  const db = getDb();
  const doc = await db.collection('whatsapp_conversations').doc(conversationId).get();
  return doc.exists ? { id: doc.id, ...doc.data() } : null;
}

export async function updateConversationTags(
  conversationId: string,
  tags: string[]
): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    tags,
    updatedAt: Timestamp.now(),
  });
}

// ====== Conversation Status ======

export async function updateConversationStatus(
  conversationId: string,
  status: 'active' | 'waiting' | 'resolved'
): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    status,
    updatedAt: Timestamp.now(),
  });
}

// ====== Client Linking ======

export async function linkToClient(
  conversationId: string,
  clientId: string
): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    clientId,
    updatedAt: Timestamp.now(),
  });
}

export async function findClientByPhone(phone: string): Promise<string | null> {
  const db = getDb();
  const normalized = normalizePhone(phone);
  const stripped = stripPlus(phone);

  // Search with both formats
  const q1 = db.collection('clients').where('phone', '==', normalized).limit(1);
  const snap1 = await q1.get();
  if (!snap1.empty) return snap1.docs[0].id;

  const q2 = db.collection('clients').where('phone', '==', stripped).limit(1);
  const snap2 = await q2.get();
  if (!snap2.empty) return snap2.docs[0].id;

  return null;
}

// ====== Stats ======

export async function getWhatsAppStats(): Promise<{
  conversationCount: number;
  messageCount: number;
}> {
  const db = getDb();

  const [convSnap, msgSnap] = await Promise.all([
    db.collection('whatsapp_conversations').count().get(),
    db.collection('whatsapp_messages').count().get(),
  ]);

  return {
    conversationCount: convSnap.data().count,
    messageCount: msgSnap.data().count,
  };
}

// ====== WhatsApp AI Settings ======

export interface WhatsAppAISettings {
  aiEnabled: boolean;
  autoSendEnabled: boolean;
  customInstructions?: string;
}

export async function getWhatsAppSettings(): Promise<WhatsAppAISettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('ai').get();
  if (!snap.exists) {
    return { aiEnabled: false, autoSendEnabled: false };
  }
  const data = snap.data()!;
  return {
    aiEnabled: data.aiEnabled ?? false,
    autoSendEnabled: data.autoSendEnabled ?? false,
    customInstructions: data.customInstructions ?? undefined,
  };
}

export async function updateWhatsAppSettings(settings: Partial<WhatsAppAISettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('ai').set(settings, { merge: true });
}

// ====== Starred Replies (Few-Shot Learning) ======

export interface StarredReply {
  id: string;
  conversationId: string;
  messageId: string;
  clientMessage: string;
  moderatorReply: string;
  intent?: string;
  starredAt: { seconds: number };
}

export async function starReply(data: {
  conversationId: string;
  messageId: string;
  clientMessage: string;
  moderatorReply: string;
  channel?: string;
}): Promise<string> {
  const db = getDb();
  const now = Timestamp.now();
  const docRef = await db.collection('ai_starred_replies').add({
    ...data,
    starredAt: now,
  });
  return docRef.id;
}

export async function unstarReply(id: string): Promise<void> {
  const db = getDb();
  await db.collection('ai_starred_replies').doc(id).delete();
}

export async function unstarReplyByMessageId(messageId: string, channel?: string): Promise<void> {
  const db = getDb();
  let q = db.collection('ai_starred_replies')
    .where('messageId', '==', messageId);
  if (channel) {
    q = q.where('channel', '==', channel);
  }
  const snap = await q.limit(1).get();
  if (!snap.empty) {
    await snap.docs[0].ref.delete();
  }
}

export async function getStarredReplies(channel?: string): Promise<StarredReply[]> {
  const db = getDb();
  let q = db.collection('ai_starred_replies').orderBy('starredAt', 'desc').limit(20);
  if (channel) {
    q = db.collection('ai_starred_replies').where('channel', '==', channel).orderBy('starredAt', 'desc').limit(20);
  }
  const snap = await q.get();
  return snap.docs.map(doc => ({
    id: doc.id,
    ...doc.data(),
  })) as StarredReply[];
}

export async function isMessageStarred(messageId: string): Promise<boolean> {
  const db = getDb();
  const snap = await db.collection('ai_starred_replies')
    .where('messageId', '==', messageId)
    .limit(1)
    .get();
  return !snap.empty;
}

// ====== AI Suggestions ======

export async function saveAiSuggestion(
  conversationId: string,
  messageId: string,
  suggestion: {
    suggestedReply: string;
    intent: string;
    confidence: number;
    shouldAutoSend: boolean;
    suggestedAction: string;
  }
): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();
  await db.collection('whatsapp_ai_suggestions').doc(messageId).set({
    conversationId,
    messageId,
    ...suggestion,
    status: suggestion.shouldAutoSend ? 'auto_sent' : 'pending',
    createdAt: now,
  });

  // Also update conversation with latest suggestion
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    latestAiSuggestion: suggestion.suggestedReply,
    latestAiIntent: suggestion.intent,
    latestAiConfidence: suggestion.confidence,
    latestAiAction: suggestion.suggestedAction,
    aiSuggestionAt: now,
  });
}

export async function getAiSuggestion(conversationId: string): Promise<Record<string, unknown> | null> {
  const db = getDb();
  const snap = await db.collection('whatsapp_ai_suggestions')
    .where('conversationId', '==', conversationId)
    .where('status', '==', 'pending')
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();

  if (snap.empty) return null;
  return { id: snap.docs[0].id, ...snap.docs[0].data() };
}

// ====== Smart Distribution ======

export interface DistributionSettings {
  distributionEnabled: boolean;
  distributionMode: 'round_robin' | 'load_based' | 'hybrid';
  hybridIncludeAi: boolean;
  hybridAiConfidenceThreshold: number;
  autoPolicySendEnabled: boolean;
  aiScheduleEnabled: boolean;
  aiScheduleStart: string;
  aiScheduleEnd: string;
  aiScheduleTimezone: string;
}

export async function getDistributionSettings(): Promise<DistributionSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('distribution').get();
  if (!snap.exists) {
    return {
      distributionEnabled: false,
      distributionMode: 'load_based',
      hybridIncludeAi: true,
      hybridAiConfidenceThreshold: 0.5,
      autoPolicySendEnabled: true,
      aiScheduleEnabled: false,
      aiScheduleStart: '10:00',
      aiScheduleEnd: '20:00',
      aiScheduleTimezone: 'Africa/Cairo',
    };
  }
  const data = snap.data()!;
  return {
    distributionEnabled: data.distributionEnabled ?? false,
    distributionMode: data.distributionMode ?? 'load_based',
    hybridIncludeAi: data.hybridIncludeAi ?? true,
    hybridAiConfidenceThreshold: data.hybridAiConfidenceThreshold ?? 0.5,
    autoPolicySendEnabled: data.autoPolicySendEnabled ?? true,
    aiScheduleEnabled: data.aiScheduleEnabled ?? false,
    aiScheduleStart: data.aiScheduleStart ?? '10:00',
    aiScheduleEnd: data.aiScheduleEnd ?? '20:00',
    aiScheduleTimezone: data.aiScheduleTimezone ?? 'Africa/Cairo',
  };
}

function parseHHmmToMinutes(value: string): number | null {
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(value)) return null;
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function getMinutesInTimeZone(now: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 'NaN');
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 'NaN');
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
    return hour * 60 + minute;
  } catch {
    return null;
  }
}

export function isAiAllowedBySchedule(
  settings: Pick<DistributionSettings, 'aiScheduleEnabled' | 'aiScheduleStart' | 'aiScheduleEnd' | 'aiScheduleTimezone'>,
  now: Date = new Date(),
): boolean {
  if (!settings.aiScheduleEnabled) return true;

  const startMin = parseHHmmToMinutes(settings.aiScheduleStart);
  const endMin = parseHHmmToMinutes(settings.aiScheduleEnd);
  const currentMin = getMinutesInTimeZone(now, settings.aiScheduleTimezone || 'Africa/Cairo');

  if (startMin === null || endMin === null || currentMin === null) return false;
  if (startMin === endMin) return false;

  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }

  return currentMin >= startMin || currentMin < endMin;
}

export async function updateDistributionSettings(settings: Partial<DistributionSettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('distribution').set(settings, { merge: true });
}

export async function findBestModerator(): Promise<{ id: string; name: string; isAi?: boolean } | null> {
  const db = getDb();
  const settings = await getDistributionSettings();
  if (!settings.distributionEnabled) return null;

  // Only assign to moderators (exclude team_leader, moderator_manager)
  const usersSnap = await db.collection('users')
    .where('isActive', '==', true)
    .where('role', '==', 'moderator')
    .get();

  // Only consider moderators who are currently online (lastSeenAt within last 10 minutes)
  const tenMinutesAgo = Timestamp.fromMillis(Date.now() - 10 * 60 * 1000);

  const moderators = usersSnap.docs
    .filter(doc => !doc.data().isTrainee) // Exclude trainees
    .filter(doc => {
      const lastSeen = doc.data().lastSeenAt as Timestamp | undefined;
      return lastSeen && lastSeen.toMillis() > tenMinutesAgo.toMillis();
    })
    .map(doc => ({
      id: doc.id,
      uid: doc.data().uid as string,
      name: doc.data().name as string,
      maxDailyTasks: (doc.data().maxDailyTasks as number) || 20,
      serviceExpertise: (doc.data().serviceExpertise as string[]) || [],
    }));

  // Hybrid mode: round-robin between online moderators + AI
  if (settings.distributionMode === 'hybrid') {
    const slots: Array<{ type: 'moderator' | 'ai'; id: string; name: string }> = moderators.map(m => ({
      type: 'moderator' as const,
      id: m.uid,
      name: m.name,
    }));

    if (settings.hybridIncludeAi) {
      slots.push({ type: 'ai', id: 'AI', name: 'AI Assistant' });
    }

    if (slots.length === 0) return null;

    // Get last rotation index
    const lastSlotSnap = await db.collection('whatsapp_settings').doc('hybridRotation').get();
    const lastIndex = lastSlotSnap.exists ? (lastSlotSnap.data()?.lastIndex ?? -1) : -1;

    const nextIndex = (lastIndex + 1) % slots.length;
    const chosen = slots[nextIndex];

    // Update rotation state
    await db.collection('whatsapp_settings').doc('hybridRotation').set({
      lastIndex: nextIndex,
      lastAssigneeId: chosen.id,
      lastAssigneeName: chosen.name,
      lastAssigneeType: chosen.type,
      slotsCount: slots.length,
      slotsList: slots.map(s => `${s.type}:${s.id}`),
      updatedAt: Timestamp.now(),
    });

    if (chosen.type === 'ai') {
      return { id: 'AI', name: 'AI Assistant', isAi: true };
    }
    return { id: chosen.id, name: chosen.name };
  }

  if (moderators.length === 0) return null;

  // Count active conversations per moderator
  const activeConvsSnap = await db.collection('whatsapp_conversations')
    .where('status', '==', 'active')
    .get();

  const convCountByModerator: Record<string, number> = {};
  activeConvsSnap.docs.forEach(doc => {
    const assignedId = doc.data().assignedModerator;
    if (assignedId) {
      convCountByModerator[assignedId] = (convCountByModerator[assignedId] || 0) + 1;
    }
  });

  if (settings.distributionMode === 'round_robin') {
    // Round-robin: pick the moderator who was assigned least recently
    const lastAssignSnap = await db.collection('whatsapp_settings').doc('lastAssigned').get();
    const lastAssignedId = lastAssignSnap.exists ? lastAssignSnap.data()?.moderatorId : null;

    const lastIdx = moderators.findIndex(m => m.uid === lastAssignedId);
    const nextIdx = (lastIdx + 1) % moderators.length;
    const chosen = moderators[nextIdx];

    // Update last assigned
    await db.collection('whatsapp_settings').doc('lastAssigned').set({
      moderatorId: chosen.uid,
      updatedAt: Timestamp.now(),
    });

    return { id: chosen.uid, name: chosen.name };
  }

  // Load-based: pick the moderator with fewest active conversations under their max
  const scored = moderators
    .map(m => ({
      ...m,
      activeConvs: convCountByModerator[m.uid] || 0,
    }))
    .filter(m => m.activeConvs < m.maxDailyTasks) // Only those under capacity
    .sort((a, b) => a.activeConvs - b.activeConvs); // Lowest load first

  if (scored.length === 0) return null; // All at capacity

  return { id: scored[0].uid, name: scored[0].name };
}

export async function autoAssignConversation(conversationId: string): Promise<{ id: string; name: string; isAi?: boolean } | null> {
  const moderator = await findBestModerator();
  if (!moderator) return null;

  if (moderator.isAi) {
    // Mark conversation as AI-assigned
    const db = getDb();
    await db.collection('whatsapp_conversations').doc(conversationId).update({
      assignedToAi: true,
      assignedModerator: 'AI',
      assignedModeratorName: 'AI Assistant',
      updatedAt: Timestamp.now(),
    });
    return moderator;
  }

  await assignModerator(conversationId, moderator.id, moderator.name);
  return moderator;
}

export async function updateModeratorLastSeen(userId: string): Promise<void> {
  const db = getDb();
  await db.collection('users').doc(userId).update({
    lastSeenAt: Timestamp.now(),
  });
}

// ====== Auto Follow-up Pipeline (Server-side) ======

export async function createClientFromWhatsApp(data: {
  name: string;
  phone: string;
  email?: string;
  country?: string;
}): Promise<string> {
  const db = getDb();
  const now = Timestamp.now();

  // Check if client already exists
  const existingId = await findClientByPhone(data.phone);
  if (existingId) return existingId;

  const cleanedData: Record<string, unknown> = {
    name: data.name,
    phone: normalizePhone(data.phone),
    totalTasks: 0,
    completedTasks: 0,
    totalSpent: 0,
    source: 'whatsapp',
    createdAt: now,
    updatedAt: now,
  };

  if (data.email) cleanedData.email = data.email;
  if (data.country) cleanedData.country = data.country;

  const docRef = await db.collection('clients').add(cleanedData);
  return docRef.id;
}

export async function createLeadFromWhatsApp(data: {
  clientName: string;
  clientPhone: string;
  clientEmail?: string;
  assignedModerator: string;
  assignedModeratorName?: string;
  conversationId: string;
  notes?: string;
}): Promise<string> {
  const db = getDb();
  const now = Timestamp.now();

  // Check if lead already exists for this conversation
  const existingSnap = await db.collection('leads')
    .where('whatsappConversationId', '==', data.conversationId)
    .limit(1)
    .get();

  if (!existingSnap.empty) return existingSnap.docs[0].id;

  const leadData: Record<string, unknown> = {
    clientName: data.clientName,
    clientPhone: normalizePhone(data.clientPhone),
    stage: 'new',
    source: 'whatsapp',
    assignedModerator: data.assignedModerator,
    followUpCount: 0,
    whatsappConversationId: data.conversationId,
    createdAt: now,
    updatedAt: now,
    createdBy: 'system-auto',
  };

  if (data.clientEmail) leadData.clientEmail = data.clientEmail;
  if (data.assignedModeratorName) leadData.assignedModeratorName = data.assignedModeratorName;
  if (data.notes) leadData.notes = data.notes;

  const docRef = await db.collection('leads').add(leadData);

  // Link conversation to lead
  await db.collection('whatsapp_conversations').doc(data.conversationId).update({
    leadId: docRef.id,
    updatedAt: now,
  });

  return docRef.id;
}

export async function linkConversationToLead(conversationId: string, leadId: string): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    leadId,
    updatedAt: Timestamp.now(),
  });
}

// ====== Lead Stage Management from Chat ======

export async function getLeadByConversation(conversationId: string): Promise<Record<string, unknown> | null> {
  const db = getDb();
  const snap = await db.collection('leads')
    .where('whatsappConversationId', '==', conversationId)
    .limit(1)
    .get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, ...snap.docs[0].data() };
}

export async function updateLeadStage(
  leadId: string,
  newStage: string,
  extra?: { lostReason?: string }
): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();
  const updates: Record<string, unknown> = {
    stage: newStage,
    updatedAt: now,
  };
  if (newStage === 'lost' && extra?.lostReason) {
    updates.lostReason = extra.lostReason;
  }
  if (newStage === 'in_conversation' || newStage === 'thinking') {
    updates.lastContactDate = now;
  }
  await db.collection('leads').doc(leadId).update(updates);
}

export async function moveLeadToInConversation(conversationId: string): Promise<void> {
  const db = getDb();
  const snap = await db.collection('leads')
    .where('whatsappConversationId', '==', conversationId)
    .where('stage', '==', 'new')
    .limit(1)
    .get();
  if (snap.empty) return;
  const leadDoc = snap.docs[0];
  await leadDoc.ref.update({
    stage: 'in_conversation',
    lastContactDate: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
}

// ====== Auto Follow-Up Settings & Processing ======

export interface FollowUpSettings {
  enabled: boolean;
  followUps: Array<{
    delayHours: number;
    message: string;
  }>;
}

const DEFAULT_FOLLOW_UP_SETTINGS: FollowUpSettings = {
  enabled: false,
  followUps: [
    { delayHours: 72, message: 'مرحباً! 👋 حبينا نتابع معاك — لو عندك أي استفسار عن خدماتنا أو محتاج مساعدة، إحنا موجودين! 😊' },
    { delayHours: 96, message: 'أهلاً! نحن نقدر وقتك 🙏 بس حبينا نفكرك إن فريقنا جاهز يساعدك في أي وقت. لو محتاج عرض خاص أو تفاصيل أكتر، كلمنا! ✨' },
  ],
};

export async function getFollowUpSettings(): Promise<FollowUpSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('follow_up').get();
  if (!snap.exists) return DEFAULT_FOLLOW_UP_SETTINGS;
  const data = snap.data()!;
  return {
    enabled: data.enabled ?? false,
    followUps: data.followUps ?? DEFAULT_FOLLOW_UP_SETTINGS.followUps,
  };
}

export async function updateFollowUpSettings(settings: Partial<FollowUpSettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('follow_up').set(settings, { merge: true });
}

// ====== Window Reopen Settings ======

export interface WindowReopenSettings {
  autoTemplateOnWindowClose: boolean;
  windowCloseTemplateName: string;
  windowCloseTemplateLanguage: string;
  windowCloseMaxRetries: number;
  windowCloseDelayMinutes: number;
}

const DEFAULT_WINDOW_REOPEN_SETTINGS: WindowReopenSettings = {
  autoTemplateOnWindowClose: false,
  windowCloseTemplateName: 'hello_world',
  windowCloseTemplateLanguage: 'en_US',
  windowCloseMaxRetries: 1,
  windowCloseDelayMinutes: 30,
};

export async function getWindowReopenSettings(): Promise<WindowReopenSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('window').get();
  if (!snap.exists) return DEFAULT_WINDOW_REOPEN_SETTINGS;
  const data = snap.data()!;
  return {
    autoTemplateOnWindowClose: data.autoTemplateOnWindowClose ?? false,
    windowCloseTemplateName: data.windowCloseTemplateName ?? 'hello_world',
    windowCloseTemplateLanguage: data.windowCloseTemplateLanguage ?? 'en_US',
    windowCloseMaxRetries: data.windowCloseMaxRetries ?? 1,
    windowCloseDelayMinutes: data.windowCloseDelayMinutes ?? 30,
  };
}

export async function updateWindowReopenSettings(settings: Partial<WindowReopenSettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('window').set(settings, { merge: true });
}

export async function processAutoFollowUps(): Promise<{ sent: number; errors: number }> {
  const db = getDb();
  const settings = await getFollowUpSettings();

  if (!settings.enabled || !settings.followUps.length) {
    return { sent: 0, errors: 0 };
  }

  let sent = 0;
  let errors = 0;
  const now = Date.now();

  // ===== Part 1: Follow up on leads in "thinking" stage =====
  try {
    const leadSnap = await db.collection('leads')
      .where('stage', '==', 'thinking')
      .get();

    const processedConversationIds = new Set<string>();

    for (const doc of leadSnap.docs) {
      const lead = doc.data();
      const conversationId = lead.whatsappConversationId;
      if (!conversationId) continue;

      processedConversationIds.add(conversationId);

      const stageEnteredAt = lead.lastContactDate?.toMillis?.() || lead.updatedAt?.toMillis?.() || 0;
      if (!stageEnteredAt) continue;

      const hoursSinceEntry = (now - stageEnteredAt) / (1000 * 60 * 60);
      const followUpsSent = lead.autoFollowUpsSent || 0;

      if (followUpsSent >= settings.followUps.length) continue;

      const nextFollowUp = settings.followUps[followUpsSent];
      if (hoursSinceEntry < nextFollowUp.delayHours) continue;

      const lastSentAt = lead.lastAutoFollowUpAt?.toMillis?.() || 0;
      if (lastSentAt && (now - lastSentAt) < 3600000) continue;

      try {
        const { sendTextMessage } = await import('@/lib/whatsapp-api');
        const phone = lead.clientPhone?.replace(/[^0-9]/g, '') || conversationId;
        const waMessageId = await sendTextMessage(phone, nextFollowUp.message);

        await saveOutboundMessage({
          to: phone,
          type: 'text',
          content: { text: nextFollowUp.message },
          waMessageId,
          sentBy: 'auto-follow-up',
        });

        await doc.ref.update({
          autoFollowUpsSent: followUpsSent + 1,
          lastAutoFollowUpAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });

        sent++;
      } catch (err) {
        console.error(`Follow-up error for lead ${doc.id}:`, err);
        errors++;
      }
    }
  } catch (leadErr) {
    console.error('Lead follow-up scan error:', leadErr);
  }

  // ===== Part 2: Follow up on conversations where client is waiting =====
  // Target: active conversations where last message is inbound (client sent, no reply)
  try {
    const convSnap = await db.collection('whatsapp_conversations')
      .where('status', '==', 'active')
      .where('lastMessageDirection', '==', 'inbound')
      .get();

    for (const doc of convSnap.docs) {
      const conv = doc.data();
      const conversationId = doc.id;

      // Skip if already processed via leads
      if (conv.leadId) continue;

      const lastMsgAt = conv.lastMessageAt?.toMillis?.() || 0;
      if (!lastMsgAt) continue;

      const hoursSinceLastMsg = (now - lastMsgAt) / (1000 * 60 * 60);
      const followUpsSent = conv.autoFollowUpsSent || 0;

      if (followUpsSent >= settings.followUps.length) continue;

      const nextFollowUp = settings.followUps[followUpsSent];
      if (hoursSinceLastMsg < nextFollowUp.delayHours) continue;

      // Prevent double-sends
      const lastSentAt = conv.lastAutoFollowUpAt?.toMillis?.() || 0;
      if (lastSentAt && (now - lastSentAt) < 3600000) continue;

      try {
        const { sendTextMessage } = await import('@/lib/whatsapp-api');
        const phone = conv.clientPhone?.replace(/[^0-9]/g, '') || conversationId;
        const waMessageId = await sendTextMessage(phone, nextFollowUp.message);

        await saveOutboundMessage({
          to: phone,
          type: 'text',
          content: { text: nextFollowUp.message },
          waMessageId,
          sentBy: 'auto-follow-up',
        });

        await doc.ref.update({
          autoFollowUpsSent: followUpsSent + 1,
          lastAutoFollowUpAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });

        sent++;
      } catch (err) {
        console.error(`Follow-up error for conversation ${conversationId}:`, err);
        errors++;
      }
    }
  } catch (convErr) {
    console.error('Conversation follow-up scan error:', convErr);
  }

  // ===== Part 3: Auto-send template when service window closes =====
  try {
    const windowSettings = await getWindowReopenSettings();
    if (windowSettings.autoTemplateOnWindowClose && windowSettings.windowCloseTemplateName) {
      const now2 = Date.now();
      const delayMs = windowSettings.windowCloseDelayMinutes * 60 * 1000;
      // Find conversations where window JUST closed (within last 2 hours) and last direction is inbound
      const twoHoursAgo = Timestamp.fromMillis(now2 - 2 * 60 * 60 * 1000);
      const nowTs = Timestamp.fromMillis(now2 - delayMs); // Only process after delay

      const windowClosedSnap = await db.collection('whatsapp_conversations')
        .where('status', '==', 'active')
        .where('serviceWindowExpiresAt', '>=', twoHoursAgo)
        .where('serviceWindowExpiresAt', '<=', nowTs)
        .limit(50)
        .get();

      for (const doc of windowClosedSnap.docs) {
        const conv = doc.data();
        const conversationId = doc.id;

        // Skip if last message is outbound (we already responded)
        if (conv.lastMessageDirection !== 'inbound') continue;
        // Skip resolved or tagged as purchased/lost
        if (conv.status === 'resolved') continue;
        const tags = conv.tags || [];
        if (tags.includes('purchased') || tags.includes('lost') || tags.includes('bad_client')) continue;
        // Skip if max retries reached
        const attempts = conv.windowReopenAttempts || 0;
        if (attempts >= windowSettings.windowCloseMaxRetries) continue;

        try {
          const { sendTemplateMessage } = await import('@/lib/whatsapp-api');
          const phone = conv.clientPhone?.replace(/[^0-9]/g, '') || conversationId;
          const waMessageId = await sendTemplateMessage(
            phone,
            windowSettings.windowCloseTemplateName,
            windowSettings.windowCloseTemplateLanguage
          );

          await saveOutboundMessage({
            to: phone,
            type: 'template',
            content: { templateName: windowSettings.windowCloseTemplateName },
            waMessageId,
            sentBy: 'auto-window-reopen',
          });

          await doc.ref.update({
            windowReopenAttempts: attempts + 1,
            updatedAt: Timestamp.now(),
          });

          sent++;
        } catch (err) {
          console.error(`Window reopen error for ${conversationId}:`, err);
          errors++;
        }
      }
    }
  } catch (windowErr) {
    console.error('Window reopen scan error:', windowErr);
  }

  // ===== Part 4: Process scheduled messages =====
  try {
    const nowScheduled = Timestamp.now();
    const scheduledSnap = await db.collection('scheduled_messages')
      .where('status', '==', 'pending')
      .where('scheduledAt', '<=', nowScheduled)
      .limit(30)
      .get();

    for (const doc of scheduledSnap.docs) {
      const msg = doc.data();
      try {
        const phone = msg.to;
        if (msg.type === 'text' && msg.content?.text) {
          const { sendTextMessage } = await import('@/lib/whatsapp-api');
          const waMessageId = await sendTextMessage(phone, msg.content.text);
          await saveOutboundMessage({
            to: phone,
            type: 'text',
            content: { text: msg.content.text },
            waMessageId,
            sentBy: msg.createdBy || 'scheduled',
          });
        } else if (msg.type === 'template' && msg.content?.templateName) {
          const { sendTemplateMessage } = await import('@/lib/whatsapp-api');
          const waMessageId = await sendTemplateMessage(
            phone,
            msg.content.templateName,
            msg.content.languageCode || 'en_US',
            msg.content.components
          );
          await saveOutboundMessage({
            to: phone,
            type: 'template',
            content: { templateName: msg.content.templateName },
            waMessageId,
            sentBy: msg.createdBy || 'scheduled',
          });
        }

        await doc.ref.update({
          status: 'sent',
          sentAt: Timestamp.now(),
        });
        sent++;
      } catch (err) {
        console.error(`Scheduled message error for ${doc.id}:`, err);
        await doc.ref.update({
          status: 'failed',
          errorMessage: err instanceof Error ? err.message : 'Unknown error',
        });
        errors++;
      }
    }
  } catch (schedErr) {
    console.error('Scheduled messages scan error:', schedErr);
  }

  return { sent, errors };
}

// ====== WhatsApp Analytics ======

export async function getWhatsAppAnalytics(startDate?: Date, endDate?: Date): Promise<{
  totalConversations: number;
  activeConversations: number;
  resolvedConversations: number;
  totalMessages: number;
  inboundMessages: number;
  outboundMessages: number;
  avgResponseTimeSeconds: number;
  aiSuggestionsCount: number;
  aiAutoSentCount: number;
  leadsCreated: number;
  moderatorStats: Array<{
    moderatorId: string;
    moderatorName: string;
    conversationCount: number;
    messageCount: number;
    avgResponseTime: number;
  }>;
  dailyMessages: Array<{
    date: string;
    inbound: number;
    outbound: number;
  }>;
}> {
  const db = getDb();

  // Build date range filters
  const startTs = startDate ? Timestamp.fromDate(startDate) : undefined;
  const endTs = endDate ? Timestamp.fromDate(endDate) : undefined;

  // Fetch conversations (no orderBy to avoid composite index requirement)
  const convsSnap = await db.collection('whatsapp_conversations').get();

  const allConvs = convsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Record<string, any>));
  // Filter by date range in JS to avoid Firestore composite index issues
  const conversations = allConvs.filter(c => {
    if (!startTs && !endTs) return true;
    const createdAt = c.createdAt;
    if (!createdAt) return true;
    const ts = createdAt.toDate ? createdAt.toDate().getTime() : new Date(createdAt).getTime();
    if (startTs && ts < startTs.toDate().getTime()) return false;
    if (endTs && ts > endTs.toDate().getTime()) return false;
    return true;
  });
  const totalConversations = conversations.length;
  const activeConversations = conversations.filter(c => c.status === 'active').length;
  const resolvedConversations = conversations.filter(c => c.status === 'resolved').length;

  // Calculate avg response time from conversations that have it
  const convsWithResponse = conversations.filter(c => c.responseTimeSeconds && c.responseTimeSeconds > 0);
  const avgResponseTimeSeconds = convsWithResponse.length > 0
    ? Math.round(convsWithResponse.reduce((sum, c) => sum + (c.responseTimeSeconds as number), 0) / convsWithResponse.length)
    : 0;

  // Moderator stats from conversations
  const moderatorMap: Record<string, { name: string; convs: number; msgs: number; totalResponse: number; responseCount: number }> = {};
  conversations.forEach(c => {
    const modId = c.assignedModerator as string;
    if (!modId) return;
    if (!moderatorMap[modId]) {
      moderatorMap[modId] = {
        name: (c.assignedModeratorName as string) || 'غير معروف',
        convs: 0, msgs: 0, totalResponse: 0, responseCount: 0,
      };
    }
    moderatorMap[modId].convs++;
    moderatorMap[modId].msgs += (c.messageCount as number) || 0;
    if (c.responseTimeSeconds && (c.responseTimeSeconds as number) > 0) {
      moderatorMap[modId].totalResponse += c.responseTimeSeconds as number;
      moderatorMap[modId].responseCount++;
    }
  });

  const moderatorStats = Object.entries(moderatorMap).map(([id, stats]) => ({
    moderatorId: id,
    moderatorName: stats.name,
    conversationCount: stats.convs,
    messageCount: stats.msgs,
    avgResponseTime: stats.responseCount > 0 ? Math.round(stats.totalResponse / stats.responseCount) : 0,
  }));

  // Fetch messages for counts and daily breakdown (no orderBy to avoid composite index)
  const msgsSnap = await db.collection('whatsapp_messages').get();

  let inboundMessages = 0;
  let outboundMessages = 0;
  const dailyMap: Record<string, { inbound: number; outbound: number }> = {};

  msgsSnap.docs.forEach(doc => {
    const data = doc.data();
    // Filter by date range in JS
    const msgTs = data.timestamp;
    if (msgTs) {
      const msgTime = msgTs.toDate ? msgTs.toDate().getTime() : new Date(msgTs).getTime();
      if (startTs && msgTime < startTs.toDate().getTime()) return;
      if (endTs && msgTime > endTs.toDate().getTime()) return;
    }
    const direction = data.direction;
    if (direction === 'inbound') inboundMessages++;
    else outboundMessages++;

    // Daily breakdown
    if (msgTs) {
      const dateObj = msgTs.toDate ? msgTs.toDate() : new Date(msgTs);
      const dateStr = dateObj.toISOString().split('T')[0];
      if (!dailyMap[dateStr]) dailyMap[dateStr] = { inbound: 0, outbound: 0 };
      if (direction === 'inbound') dailyMap[dateStr].inbound++;
      else dailyMap[dateStr].outbound++;
    }
  });

  const dailyMessages = Object.entries(dailyMap)
    .map(([date, counts]) => ({ date, ...counts }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const totalMessages = inboundMessages + outboundMessages;

  // AI suggestions stats
  const aiSnap = await db.collection('whatsapp_ai_suggestions').get();
  let aiSuggestionsCount = 0;
  let aiAutoSentCount = 0;
  aiSnap.docs.forEach(doc => {
    const d = doc.data();
    const aiCreated = d.createdAt;
    if (aiCreated) {
      const aiTime = aiCreated.toDate ? aiCreated.toDate().getTime() : new Date(aiCreated).getTime();
      if (startTs && aiTime < startTs.toDate().getTime()) return;
      if (endTs && aiTime > endTs.toDate().getTime()) return;
    }
    aiSuggestionsCount++;
    if (d.status === 'auto_sent') aiAutoSentCount++;
  });

  // Leads created from WhatsApp
  let leadsCreated = 0;
  try {
    const leadsSnap = await db.collection('leads').where('source', '==', 'whatsapp').get();
    leadsSnap.docs.forEach(doc => {
      const d = doc.data();
      const leadCreated = d.createdAt;
      if (leadCreated) {
        const leadTime = leadCreated.toDate ? leadCreated.toDate().getTime() : new Date(leadCreated).getTime();
        if (startTs && leadTime < startTs.toDate().getTime()) return;
        if (endTs && leadTime > endTs.toDate().getTime()) return;
      }
      leadsCreated++;
    });
  } catch {
    // leads collection may not exist yet
    leadsCreated = 0;
  }

  return {
    totalConversations,
    activeConversations,
    resolvedConversations,
    totalMessages,
    inboundMessages,
    outboundMessages,
    avgResponseTimeSeconds,
    aiSuggestionsCount,
    aiAutoSentCount,
    leadsCreated,
    moderatorStats,
    dailyMessages,
  };
}

// ====== CRM Client Details ======

export async function getClientForConversation(conversationId: string, conversationsCollection = 'whatsapp_conversations'): Promise<{
  conversation: Record<string, unknown>;
  client: Record<string, unknown> | null;
  lead: Record<string, unknown> | null;
} | null> {
  const db = getDb();

  const convDoc = await db.collection(conversationsCollection).doc(conversationId).get();
  if (!convDoc.exists) return null;

  const convData = convDoc.data() as Record<string, unknown>;
  let client: Record<string, unknown> | null = null;
  let lead: Record<string, unknown> | null = null;

  // Get linked client
  if (convData.clientId) {
    const clientDoc = await db.collection('clients').doc(convData.clientId as string).get();
    if (clientDoc.exists) {
      client = { id: clientDoc.id, ...clientDoc.data() };
    }
  }

  // Try to find client by phone if not linked
  if (!client && convData.clientPhone) {
    const clientId = await findClientByPhone(convData.clientPhone as string);
    if (clientId) {
      const clientDoc = await db.collection('clients').doc(clientId).get();
      if (clientDoc.exists) {
        client = { id: clientDoc.id, ...clientDoc.data() };
        // Auto-link
        await linkToClient(conversationId, clientId);
      }
    }
  }

  // Get linked lead
  if (convData.leadId) {
    const leadDoc = await db.collection('leads').doc(convData.leadId as string).get();
    if (leadDoc.exists) {
      lead = { id: leadDoc.id, ...leadDoc.data() };
    }
  }

  return { conversation: { id: convDoc.id, ...convData }, client, lead };
}

// ====== Quick Replies ======

export async function getQuickReplies() {
  const db = getDb();
  const doc = await db.doc('whatsapp_settings/quick_replies').get();
  const data = doc.data();
  return data?.replies || [];
}

export async function saveQuickReplies(replies: Array<{ id: string; title: string; text: string; category: string; shortcut: string }>) {
  const db = getDb();
  await db.doc('whatsapp_settings/quick_replies').set({ replies }, { merge: true });
}

// ====== Internal Notes ======

export async function getConversationNotes(conversationId: string, conversationsCollection = 'whatsapp_conversations') {
  const db = getDb();
  const snapshot = await db
    .collection(`${conversationsCollection}/${conversationId}/notes`)
    .orderBy('createdAt', 'desc')
    .limit(50)
    .get();
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
}

export async function addConversationNote(conversationId: string, text: string, createdBy: string, createdByName: string, conversationsCollection = 'whatsapp_conversations') {
  const db = getDb();
  const ref = await db.collection(`${conversationsCollection}/${conversationId}/notes`).add({
    text,
    createdBy,
    createdByName,
    createdAt: Timestamp.now(),
    isPinned: false,
  });
  return ref.id;
}

export async function deleteConversationNote(conversationId: string, noteId: string, conversationsCollection = 'whatsapp_conversations') {
  const db = getDb();
  await db.doc(`${conversationsCollection}/${conversationId}/notes/${noteId}`).delete();
}

// ====== Customer Feedback System ======

/**
 * Send feedback request to client via WhatsApp interactive buttons.
 * Falls back to text message if interactive fails (outside 24h window).
 * Returns true if sent successfully.
 */
export async function sendFeedbackRequest(conversationId: string): Promise<{ sent: boolean; method: 'interactive' | 'text' | 'none'; reason?: string }> {
  const db = getDb();
  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
  const convSnap = await convRef.get();
  if (!convSnap.exists) return { sent: false, method: 'none', reason: 'conversation_not_found' };

  const conv = convSnap.data()!;

  // Prevent duplicate feedback requests
  if (conv.feedbackSent) return { sent: false, method: 'none', reason: 'already_sent' };

  const clientPhone = conv.clientPhone;
  if (!clientPhone) return { sent: false, method: 'none' };

  const clientName = conv.clientName || 'عميلنا الكريم';
  const { sendInteractiveButtons, sendTextMessage } = await import('@/lib/whatsapp-api');

  const feedbackBody =
    `مرحباً ${clientName} 👋\n\n` +
    `تم الانتهاء من خدمتك بنجاح ✅\n` +
    `هذه رسالة تلقائية من نظام CVeeez.\n\n` +
    `نقدّر لو تقيّم تجربتك معنا — تقييمك يُعرض على الإدارة لتحسين جودة الخدمة وضمان رضاكم. 🙏`;

  const buttons = [
    { id: 'feedback_excellent', title: '⭐ ممتاز' },
    { id: 'feedback_good', title: '👍 جيد' },
    { id: 'feedback_poor', title: '👎 ضعيف' },
  ];

  // Mark feedbackSent immediately to prevent duplicates
  await convRef.update({ feedbackSent: true, updatedAt: Timestamp.now() });

  try {
    // Plan A: Interactive buttons (works within 24h service window)
    const waMessageId = await sendInteractiveButtons(stripPlus(clientPhone), feedbackBody, buttons);
    await saveOutboundMessage({
      to: clientPhone,
      type: 'interactive',
      content: { text: feedbackBody, buttonReplyId: 'feedback_request', buttonReplyTitle: 'طلب تقييم' },
      waMessageId,
      sentBy: 'feedback-system',
    });
    return { sent: true, method: 'interactive' };
  } catch (interactiveError) {
    console.warn('Interactive feedback failed (likely outside 24h window), falling back to text:', interactiveError);
    try {
      // Plan B: Plain text message (also requires 24h window, but simpler)
      const textMsg =
        `مرحباً ${clientName} 👋\n\n` +
        `تم الانتهاء من خدمتك بنجاح ✅\n` +
        `هذه رسالة تلقائية من نظام CVeeez.\n\n` +
        `نقدّر لو تقيّم تجربتك معنا:\n` +
        `⭐ ممتاز\n` +
        `👍 جيد\n` +
        `👎 ضعيف\n\n` +
        `(رد بكلمة واحدة: ممتاز / جيد / ضعيف)\n\n` +
        `تقييمك يُعرض على الإدارة لتحسين جودة الخدمة 🙏`;
      const waMessageId = await sendTextMessage(stripPlus(clientPhone), textMsg);
      await saveOutboundMessage({
        to: clientPhone,
        type: 'text',
        content: { text: textMsg },
        waMessageId,
        sentBy: 'feedback-system',
      });
      return { sent: true, method: 'text' };
    } catch (textError) {
      console.error('Text feedback also failed:', textError);
      // Revert feedbackSent flag so it can be retried
      await convRef.update({ feedbackSent: false });
      return { sent: false, method: 'none' };
    }
  }
}

/**
 * Save feedback rating from client reply.
 * Also updates the linked task's clientFeedback if found.
 */
export async function saveFeedbackRating(
  conversationId: string,
  rating: number,
  ratingLabel: string
): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();

  // Save to whatsapp_conversations
  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
  await convRef.update({
    feedbackRating: rating,
    feedbackLabel: ratingLabel,
    feedbackAt: now,
    updatedAt: now,
  });

  // Also save to whatsapp_feedback collection for analytics
  const convSnap = await convRef.get();
  const conv = convSnap.data();
  await db.collection('whatsapp_feedback').add({
    conversationId,
    clientId: conv?.clientId || null,
    clientName: conv?.clientName || '',
    clientPhone: conv?.clientPhone || '',
    assignedModerator: conv?.assignedModerator || null,
    assignedModeratorName: conv?.assignedModeratorName || null,
    rating,
    ratingLabel,
    createdAt: now,
  });

  // Try to update linked task's clientFeedback
  if (conv?.clientPhone) {
    const rawDigits = conv.clientPhone.replace(/[^0-9]/g, '');
    // Generate phone variations for Firestore `in` query
    const phoneVariations = new Set<string>();
    phoneVariations.add(rawDigits);                    // e.g. "201234567890"
    phoneVariations.add(`+${rawDigits}`);              // e.g. "+201234567890"
    if (rawDigits.startsWith('0')) {
      phoneVariations.add(rawDigits.substring(1));     // strip leading 0
    }
    // Try with/without country code (assuming 2-3 digit country code)
    if (rawDigits.length > 10) {
      const local = rawDigits.substring(rawDigits.length - 10);
      phoneVariations.add(local);
      phoneVariations.add(`0${local}`);
    }
    const variations = Array.from(phoneVariations).slice(0, 10); // Firestore `in` limit

    // Query by clientPhone field directly
    let matched = false;
    for (const field of ['clientPhone', 'clientWhatsapp'] as const) {
      if (matched) break;
      const tasksSnap = await db.collection('tasks')
        .where('status', '==', 'done')
        .where(field, 'in', variations)
        .orderBy('updatedAt', 'desc')
        .limit(1)
        .get();

      if (!tasksSnap.empty) {
        const taskDoc = tasksSnap.docs[0];
        const taskData = taskDoc.data();
        if (!taskData.clientFeedback?.rating) {
          await taskDoc.ref.update({
            clientFeedback: {
              rating,
              comment: ratingLabel,
              createdAt: now,
            },
            updatedAt: now,
          });
        }
        matched = true;
      }
    }
  }
}
