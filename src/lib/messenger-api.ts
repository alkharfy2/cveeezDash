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

// Meta reports three different refusals with the same #10, so each must be told apart BEFORE the
// 24h-window check (which used to swallow every #10 and blame the window):
//
// 1. App Review gate — until pages_messaging is approved, the app may only message people with a
//    role on the app (admins/developers/testers). Every real customer hits this on both pages.
export function isAppReviewGateError(msg: string): boolean {
  return /not admins, developers or testers of the app|pages_messaging permission is reviewed/i.test(msg);
}

// 2. Another app owns the conversation (Handover / Conversation Routing) — on مكة ستور that is
//    Meta's own AI agent («Your AI agent will respond»), which holds new threads.
//    Deliberately NOT auto-taken with take_thread_control: for a real customer the App Review gate
//    still blocks our reply, so taking the thread would only silence Meta's agent and leave the
//    customer with nobody answering.
export function isThreadControlledError(msg: string): boolean {
  return /another app is controlling this thread/i.test(msg);
}

// 3. Messenger blocks free-form sends outside 24h of the customer's last message
//    (errors #551 / #10). For human-moderator replies, retry once as a Human Agent
//    — Meta allows this up to 7 days after the last customer message.
export function isOutsideWindowError(msg: string): boolean {
  if (isAppReviewGateError(msg) || isThreadControlledError(msg)) return false;
  return /\(code:\s*551\)|\(code:\s*10\)|isn't available|outside .*window/i.test(msg);
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// One send + the Human-Agent retry for the 24h window. The retry keeps the FIRST error when it
// fails for lack of approval: the app has no HUMAN_AGENT approval (messaging_feature_review is
// empty), and that retry's "without prior approval" used to replace — and hide — the real reason.
async function sendWithRecovery(send: (tag?: string) => Promise<string>): Promise<string> {
  try {
    return await send();
  } catch (e) {
    if (!isOutsideWindowError(errText(e))) throw e;
    try {
      return await send('HUMAN_AGENT');
    } catch (e2) {
      if (/without prior approval/i.test(errText(e2))) throw e;
      throw e2;
    }
  }
}

export async function sendMessengerTextSmart(psid: string, text: string, pageId?: string | null): Promise<string> {
  return sendWithRecovery((tag) => sendMessengerText(psid, text, tag, pageId));
}

export async function sendMessengerAttachmentSmart(
  psid: string,
  url: string,
  type: MessengerAttachmentType,
  pageId?: string | null
): Promise<string> {
  return sendWithRecovery((tag) => sendMessengerAttachment(psid, url, type, tag, pageId));
}

/** Arabic, actionable explanation for the Meta errors a moderator can actually hit. */
export function friendlyMessengerError(message: string): { error: string; code: string; status: number } | null {
  // Free SendPulse plan: replies go through the «dash reply» flow (src/lib/messenger/sendpulse.ts).
  if (/SENDPULSE_REPLY_FLOW_MISSING/.test(message)) {
    return {
      error: "SendPulse المجاني مش بيسمح بالإرسال المباشر. لازم يتعمل في SendPulse للصفحة دي flow اسمه «dash reply» فيه رسالة واحدة مكتوب فيها {{$['dash_reply']}}.",
      code: 'messenger_sendpulse_flow_missing',
      status: 409,
    };
  }
  if (isAppReviewGateError(message)) {
    return {
      error: 'Meta لسه مش سامحة للداشبورد يرد على عملاء ماسنجر (التطبيق مستني موافقة pages_messaging). رد على العميل ده من Meta Business Suite — الرد هيظهر هنا في المحادثة خلال دقايق.',
      code: 'messenger_app_review_pending',
      status: 403,
    };
  }
  if (isThreadControlledError(message)) {
    return {
      error: 'الشات ده ماسكه دلوقتي الـAI agent بتاع Meta (أو تطبيق تاني على الصفحة). رد على العميل من Meta Business Suite، أو اقفل الـAI agent للصفحة دي.',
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
    if (result.ok && result.data?.name) {
      return { name: result.data.name, profilePic: result.data?.profile_pic || undefined };
    }
    // Standard Access refuses the profile of anyone without a role on the app (#100), which is
    // every real customer — yet the page's own conversation list (what the poll reads) names
    // them. Without this a webhook-first conversation stayed nameless for good: the poll skips
    // messages the webhook already saved, so it never rewrote the name.
    const conv = await fetch(
      `${getApiBase()}/${page.pageId}/conversations?platform=messenger&user_id=${encodeURIComponent(psid)}&fields=participants`,
      { headers: { Authorization: `Bearer ${page.token}` } }
    ).then((r) => r.json()).catch(() => null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const who = (conv?.data?.[0]?.participants?.data || []).find((p: any) => p.id === psid);
    return who?.name ? { name: String(who.name) } : {};
  } catch {
    return {};
  }
}
