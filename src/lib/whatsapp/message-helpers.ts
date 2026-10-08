import type { WhatsAppMessageType } from '../types';
import type { MessageContent } from './db';

export function getMessagePreview(type: WhatsAppMessageType, content: MessageContent): string {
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
    case 'unsupported': return '⚠️ رسالة غير مدعومة';
    default: return '⚠️ رسالة غير مدعومة';
  }
}

export function mimeToExtension(mime: string): string {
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
export function stripUndefined(obj: MessageContent): MessageContent {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as MessageContent;
}

const FRIENDLY_UNSUPPORTED_NOTICE =
  '⚠️ رسالة من نوع غير مدعوم — قد تكون View Once أو استطلاع رأي أو ميزة جديدة. اطلب من العميل إعادة إرسالها كنص أو صورة عادية.';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseMessageContent(msg: any): { type: WhatsAppMessageType; content: MessageContent } {
  const rawType = (msg.type || 'unknown') as string;
  // Normalize Cloud-API "unsupported" payloads (errors[].code === 131051)
  const type = (rawType === 'unsupported' ? 'unsupported' : rawType) as WhatsAppMessageType;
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
      content.buttonReplyDescription = msg.interactive?.list_reply?.description;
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
      content.text = msg.button?.text || '';
      content.buttonReplyTitle = msg.button?.text || '';
      content.buttonReplyId = msg.button?.payload || '';
      break;
    case 'unsupported':
      content.text = FRIENDLY_UNSUPPORTED_NOTICE;
      break;
    default:
      // Future-proof: any unknown WhatsApp type shows a friendly notice
      // instead of dumping raw JSON to the chat UI.
      content.text = FRIENDLY_UNSUPPORTED_NOTICE;
  }

  if (msg.context?.id) {
    content.replyToMessageId = msg.context.id;
  }

  return { type, content: stripUndefined(content) };
}
