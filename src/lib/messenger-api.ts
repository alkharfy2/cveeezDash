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

// Another app owns the conversation (Handover / Conversation Routing) — on مكة ستور that is
// Meta's own AI agent («Your AI agent will respond»), which grabs new threads. Meta reports it
// as #10, the same code as the 24h-window error, so it must be told apart BEFORE that check.
export function isThreadControlledError(msg: string): boolean {
  return /another app is controlling this thread/i.test(msg);
}

// Messenger blocks free-form sends outside 24h of the customer's last message
// (errors #551 / #10). For human-moderator replies, retry once as a Human Agent
// — Meta allows this up to 7 days after the last customer message.
export function isOutsideWindowError(msg: string): boolean {
  if (isThreadControlledError(msg)) return false;
  return /\(code:\s*551\)|\(code:\s*10\)|isn't available|outside .*window/i.test(msg);
}

// Ask Meta to hand the thread to our app. Works when our app is the page's default routing
// app; otherwise Meta refuses and the caller surfaces the original error.
async function takeThreadControl(psid: string, pageId?: string | null): Promise<boolean> {
  try {
    const page = await resolvePage(pageId);
    const res = await fetch(`${getApiBase()}/${page.pageId}/take_thread_control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${page.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id: psid }, metadata: 'dashboard moderator reply' }),
    });
    const json = await res.json().catch(() => ({}));
    if (json?.success) return true;
    console.warn('[messenger] take_thread_control refused:', json?.error?.message || res.status);
  } catch (e) {
    console.warn('[messenger] take_thread_control failed:', e);
  }
  return false;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// One send with the two recoveries a moderator reply can need. Each recovery keeps the FIRST
// error when it fails: the app has no HUMAN_AGENT approval (messaging_feature_review is empty),
// and that retry's "without prior approval" used to replace — and hide — the real reason
// (Oct-2026: a thread held by Meta's AI agent showed up as a HUMAN_AGENT error).
async function sendWithRecovery(
  psid: string,
  pageId: string | null | undefined,
  send: (tag?: string) => Promise<string>
): Promise<string> {
  try {
    return await send();
  } catch (e) {
    const m = errText(e);
    if (isThreadControlledError(m)) {
      if (await takeThreadControl(psid, pageId)) return send();
      throw e;
    }
    if (isOutsideWindowError(m)) {
      try {
        return await send('HUMAN_AGENT');
      } catch (e2) {
        if (/without prior approval/i.test(errText(e2))) throw e;
        throw e2;
      }
    }
    throw e;
  }
}

export async function sendMessengerTextSmart(psid: string, text: string, pageId?: string | null): Promise<string> {
  return sendWithRecovery(psid, pageId, (tag) => sendMessengerText(psid, text, tag, pageId));
}

export async function sendMessengerAttachmentSmart(
  psid: string,
  url: string,
  type: MessengerAttachmentType,
  pageId?: string | null
): Promise<string> {
  return sendWithRecovery(psid, pageId, (tag) => sendMessengerAttachment(psid, url, type, tag, pageId));
}

/** Arabic, actionable explanation for the Meta errors a moderator can actually hit. */
export function friendlyMessengerError(message: string): { error: string; code: string; status: number } | null {
  if (isThreadControlledError(message)) {
    return {
      error: 'الشات ده ماسكه دلوقتي تطبيق تاني على الصفحة (غالبًا الـAI agent بتاع Meta) والداشبورد مقدرش ياخده منه. اقفل الـAI agent للصفحة دي من Meta Business Suite، أو رد على العميل من هناك.',
      code: 'messenger_thread_controlled',
      status: 409,
    };
  }
  if (isOutsideWindowError(message)) {
    return {
      error: 'العميل خارج نافذة الرد المسموح بيها على ماسنجر (آخر رسالة منه بقالها أكتر من المسموح). محتاج العميل يبعتلك رسالة جديدة الأول عشان تقدر ترد.',
      code: 'messenger_outside_window',
      status: 422,
    };
  }
  return null;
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
