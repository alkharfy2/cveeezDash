// Facebook Messenger Send API — server-side only.
// Mirrors the WhatsApp Cloud API helper (src/lib/whatsapp-api.ts) but targets the
// Page messaging endpoint. Identity here is a Page-Scoped ID (PSID), NOT a phone
// number. Shares the same Meta app + the transient-error retry wrapper.

import { fetchMetaWithRetry } from './meta-retry';

const getApiBase = () =>
  `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v22.0'}`;
const getPageId = () => (process.env.MESSENGER_PAGE_ID || '').trim();
const getPageToken = () => (process.env.MESSENGER_PAGE_ACCESS_TOKEN || '').trim();

// Messenger attachment types (image/video/audio/file). We map our internal
// document type onto 'file' at the call site.
export type MessengerAttachmentType = 'image' | 'video' | 'audio' | 'file';

async function callMessengerSend(body: Record<string, unknown>): Promise<string> {
  const url = `${getApiBase()}/${getPageId()}/messages`;
  const result = await fetchMetaWithRetry(
    () =>
      fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${getPageToken()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    'Messenger Send API'
  );

  if (!result.ok) {
    throw new Error(`فشل في التواصل مع Messenger API: ${result.errMsg} (code: ${result.errCode})`);
  }

  return result.data?.message_id || '';
}

// RESPONSE = the standard 24h window. Pass tag='HUMAN_AGENT' to use the 7-day
// human-agent window for conversations that fell outside 24h.
function buildMessaging(tag?: string): Record<string, unknown> {
  return tag ? { messaging_type: 'MESSAGE_TAG', tag } : { messaging_type: 'RESPONSE' };
}

export async function sendMessengerText(psid: string, text: string, tag?: string): Promise<string> {
  return callMessengerSend({ recipient: { id: psid }, ...buildMessaging(tag), message: { text } });
}

export async function sendMessengerImage(psid: string, imageUrl: string, tag?: string): Promise<string> {
  return sendMessengerAttachment(psid, imageUrl, 'image', tag);
}

export async function sendMessengerAttachment(
  psid: string,
  url: string,
  type: MessengerAttachmentType,
  tag?: string
): Promise<string> {
  return callMessengerSend({
    recipient: { id: psid },
    ...buildMessaging(tag),
    message: { attachment: { type, payload: { url, is_reusable: true } } },
  });
}

// Messenger blocks free-form sends outside 24h of the customer's last message
// (errors #551 / #10). For human-moderator replies, retry once as a Human Agent
// — Meta allows this up to 7 days after the last customer message.
export function isOutsideWindowError(msg: string): boolean {
  return /\(code:\s*551\)|\(code:\s*10\)|isn't available|outside .*window/i.test(msg);
}

export async function sendMessengerTextSmart(psid: string, text: string): Promise<string> {
  try {
    return await sendMessengerText(psid, text);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (isOutsideWindowError(m)) return sendMessengerText(psid, text, 'HUMAN_AGENT');
    throw e;
  }
}

export async function sendMessengerAttachmentSmart(
  psid: string,
  url: string,
  type: MessengerAttachmentType
): Promise<string> {
  try {
    return await sendMessengerAttachment(psid, url, type);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (isOutsideWindowError(m)) return sendMessengerAttachment(psid, url, type, 'HUMAN_AGENT');
    throw e;
  }
}

// Best-effort typing indicator (sender_action). Mirrors WhatsApp's typing UX.
export async function sendMessengerTypingOn(psid: string): Promise<void> {
  const url = `${getApiBase()}/${getPageId()}/messages`;
  await fetchMetaWithRetry(
    () =>
      fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${getPageToken()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ recipient: { id: psid }, sender_action: 'typing_on' }),
      }),
    'Messenger Typing'
  );
}

export interface MessengerProfile {
  name?: string;
  profilePic?: string;
}

// Resolve the customer's display name + avatar from the Graph API. Called once
// per new conversation (first inbound), so the extra Graph call stays near-zero.
export async function getMessengerProfile(psid: string): Promise<MessengerProfile> {
  try {
    const url = `${getApiBase()}/${psid}?fields=name,profile_pic`;
    const result = await fetchMetaWithRetry(
      () => fetch(url, { headers: { Authorization: `Bearer ${getPageToken()}` } }),
      'Messenger Profile API'
    );
    if (!result.ok) return {};
    return {
      name: result.data?.name || undefined,
      profilePic: result.data?.profile_pic || undefined,
    };
  } catch {
    return {};
  }
}
