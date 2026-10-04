// Facebook Messenger Send API — server-side only.
// Mirrors the WhatsApp Cloud API helper (src/lib/whatsapp-api.ts) but targets the
// Page messaging endpoint. Identity here is a Page-Scoped ID (PSID), NOT a phone
// number. Shares the same Meta app + the transient-error retry wrapper.
//
// Multi-page: every call takes an optional `pageId` (the conversation's page, see
// src/lib/messenger/pages.ts). Omitted = the primary (Cveeez) page, so a PSID is
// always sent from the page that scoped it — a PSID from one page is unknown to another.

import { fetchMetaWithRetry } from './meta-retry';
import { findMessengerPage, getMessengerPageToken } from './messenger/pages';

const getApiBase = () =>
  `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v22.0'}`;

// Messenger attachment types (image/video/audio/file). We map our internal
// document type onto 'file' at the call site.
export type MessengerAttachmentType = 'image' | 'video' | 'audio' | 'file';

async function resolvePage(pageId?: string | null): Promise<{ pageId: string; token: string }> {
  const page = await findMessengerPage(pageId);
  if (!page) throw new Error(`صفحة ماسنجر غير مربوطة بالداشبورد (${pageId})`);
  const token = await getMessengerPageToken(page);
  if (!token) throw new Error(`مفيش توكن لصفحة ماسنجر ${page.name || page.pageId} — راجع ربط الصفحة بالـSystem User`);
  return { pageId: page.pageId, token };
}

async function callMessengerSend(body: Record<string, unknown>, pageId?: string | null): Promise<string> {
  const page = await resolvePage(pageId);
  const url = `${getApiBase()}/${page.pageId}/messages`;
  const result = await fetchMetaWithRetry(
    () =>
      fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${page.token}`,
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

export async function sendMessengerText(psid: string, text: string, tag?: string, pageId?: string | null): Promise<string> {
  return callMessengerSend({ recipient: { id: psid }, ...buildMessaging(tag), message: { text } }, pageId);
}

export async function sendMessengerAttachment(
  psid: string,
  url: string,
  type: MessengerAttachmentType,
  tag?: string,
  pageId?: string | null
): Promise<string> {
  return callMessengerSend(
    {
      recipient: { id: psid },
      ...buildMessaging(tag),
      message: { attachment: { type, payload: { url, is_reusable: true } } },
    },
    pageId
  );
}

// Messenger blocks free-form sends outside 24h of the customer's last message
// (errors #551 / #10). For human-moderator replies, retry once as a Human Agent
// — Meta allows this up to 7 days after the last customer message.
export function isOutsideWindowError(msg: string): boolean {
  return /\(code:\s*551\)|\(code:\s*10\)|isn't available|outside .*window/i.test(msg);
}

export async function sendMessengerTextSmart(psid: string, text: string, pageId?: string | null): Promise<string> {
  try {
    return await sendMessengerText(psid, text, undefined, pageId);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (isOutsideWindowError(m)) return sendMessengerText(psid, text, 'HUMAN_AGENT', pageId);
    throw e;
  }
}

export async function sendMessengerAttachmentSmart(
  psid: string,
  url: string,
  type: MessengerAttachmentType,
  pageId?: string | null
): Promise<string> {
  try {
    return await sendMessengerAttachment(psid, url, type, undefined, pageId);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (isOutsideWindowError(m)) return sendMessengerAttachment(psid, url, type, 'HUMAN_AGENT', pageId);
    throw e;
  }
}

// Best-effort typing indicator (sender_action). Mirrors WhatsApp's typing UX.
export async function sendMessengerTypingOn(psid: string, pageId?: string | null): Promise<void> {
  const page = await resolvePage(pageId);
  const url = `${getApiBase()}/${page.pageId}/messages`;
  await fetchMetaWithRetry(
    () =>
      fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${page.token}`,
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
export async function getMessengerProfile(psid: string, pageId?: string | null): Promise<MessengerProfile> {
  try {
    const page = await resolvePage(pageId);
    const url = `${getApiBase()}/${psid}?fields=name,profile_pic`;
    const result = await fetchMetaWithRetry(
      () => fetch(url, { headers: { Authorization: `Bearer ${page.token}` } }),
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
