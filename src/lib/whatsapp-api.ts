// WhatsApp Cloud API Service — Server-side only
// Handles sending messages and media operations via Meta Graph API

import { fetchMetaWithRetry } from './meta-retry';
import { withCloudApiRecipient } from './whatsapp/identity';

const getApiBase = () =>
  `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v22.0'}`;
const getPhoneNumberId = () => process.env.WHATSAPP_PHONE_NUMBER_ID!;
const getAccessToken = () => process.env.WHATSAPP_ACCESS_TOKEN!;

async function callWhatsAppApi(
  endpoint: string,
  method: 'GET' | 'POST' = 'POST',
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body?: Record<string, any>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const url = `${getApiBase()}/${endpoint}`;
  const options: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${getAccessToken()}`,
      'Content-Type': 'application/json',
    },
  };

  if (body && method === 'POST') {
    // A business-scoped user ID goes in `recipient`, a phone in `to` — never both
    // (Meta: phone wins when both are present). Every send helper in this file
    // passes `to`, so this one spot is what lets them all address a customer who
    // has no phone number for us. See src/lib/whatsapp/identity.ts.
    options.body = JSON.stringify(withCloudApiRecipient(body));
  }

  const result = await fetchMetaWithRetry(() => fetch(url, options), 'WhatsApp API');

  if (!result.ok) {
    throw new Error(`فشل في التواصل مع WhatsApp API: ${result.errMsg} (code: ${result.errCode})`);
  }

  return result.data;
}

// ====== إرسال رسائل ======

export async function sendTextMessage(to: string, text: string, replyToMessageId?: string): Promise<string> {
  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { body: text },
  };
  if (replyToMessageId) {
    payload.context = { message_id: replyToMessageId };
  }
  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', payload);
  return data.messages?.[0]?.id || '';
}

export async function sendTemplateMessage(
  to: string,
  templateName: string,
  languageCode: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  components?: any[]
): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const template: Record<string, any> = {
    name: templateName,
    language: { code: languageCode },
  };
  if (components?.length) {
    template.components = components;
  }

  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template,
  });
  return data.messages?.[0]?.id || '';
}

export async function sendImageMessage(
  to: string,
  imageUrl: string,
  caption?: string
): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const image: Record<string, any> = { link: imageUrl };
  if (caption) image.caption = caption;

  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'image',
    image,
  });
  return data.messages?.[0]?.id || '';
}

export async function sendDocumentMessage(
  to: string,
  documentUrl: string,
  filename: string,
  caption?: string
): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const document: Record<string, any> = { link: documentUrl, filename };
  if (caption) document.caption = caption;

  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'document',
    document,
  });
  return data.messages?.[0]?.id || '';
}

export async function sendInteractiveButtons(
  to: string,
  bodyText: string,
  buttons: Array<{ id: string; title: string }>,
  // Optional per Meta's reply-button spec. Added for the funnel engine, whose
  // steps carry a header/footer and whose settings-page preview renders them —
  // without this the preview showed a header the client would never see.
  // Omitted (not blanked) when empty: an included-but-empty header is rejected.
  header?: string,
  footer?: string,
): Promise<string> {
  const interactive: Record<string, unknown> = {
    type: 'button',
    body: { text: bodyText },
    action: {
      buttons: buttons.map(b => ({
        type: 'reply',
        reply: { id: b.id, title: b.title },
      })),
    },
  };
  if (header?.trim()) interactive.header = { type: 'text', text: header };
  if (footer?.trim()) interactive.footer = { text: footer };

  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive,
  });
  return data.messages?.[0]?.id || '';
}

// ====== Reactions ======

export async function sendReaction(
  to: string,
  messageId: string,
  emoji: string
): Promise<string> {
  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'reaction',
    reaction: { message_id: messageId, emoji },
  });
  return data.messages?.[0]?.id || '';
}

// ====== Typing Indicator ======

export async function sendTypingIndicator(messageId: string): Promise<void> {
  if (!messageId) return;
  try {
    await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
      typing_indicator: { type: 'text' },
    });
  } catch (err) {
    // Non-fatal: typing is just a UX hint and should never block replies.
    console.warn('[typing-indicator] failed:', err instanceof Error ? err.message : err);
  }
}

// ====== Interactive List ======

export async function sendInteractiveList(
  to: string,
  header: string,
  body: string,
  footer: string,
  buttonText: string,
  sections: Array<{
    title: string;
    rows: Array<{ id: string; title: string; description?: string }>;
  }>
): Promise<string> {
  // header/footer are OPTIONAL to Meta, but an INCLUDED one must be non-empty —
  // sending `{ type: 'text', text: '' }` is rejected outright. The list-template
  // UI has always required a header so this never surfaced; the funnel engine
  // allows headerless steps, so omit the keys instead of sending blanks.
  const interactive: Record<string, unknown> = {
    type: 'list',
    body: { text: body },
    action: { button: buttonText, sections },
  };
  if (header?.trim()) interactive.header = { type: 'text', text: header };
  if (footer?.trim()) interactive.footer = { text: footer };

  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive,
  });
  return data.messages?.[0]?.id || '';
}

// ====== CTA URL Button ======

export async function sendCtaUrlButton(
  to: string,
  bodyText: string,
  buttonText: string,
  url: string,
  headerText?: string,
  footerText?: string
): Promise<string> {
  const interactive: Record<string, unknown> = {
    type: 'cta_url',
    body: { text: bodyText },
    action: {
      name: 'cta_url',
      parameters: { display_text: buttonText, url },
    },
  };
  if (headerText) interactive.header = { type: 'text', text: headerText };
  if (footerText) interactive.footer = { text: footerText };

  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive,
  });
  return data.messages?.[0]?.id || '';
}

// ====== Media ======

export async function getMediaUrl(mediaId: string): Promise<string> {
  const data = await callWhatsAppApi(mediaId, 'GET');
  return data.url;
}

export async function uploadMedia(
  fileBuffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<string> {
  const url = `${getApiBase()}/${getPhoneNumberId()}/media`;

  const result = await fetchMetaWithRetry(() => {
    // FormData bodies can't be replayed across attempts — rebuild per request.
    const formData = new FormData();
    formData.append('messaging_product', 'whatsapp');
    formData.append('type', mimeType);
    formData.append('file', new Blob([new Uint8Array(fileBuffer)], { type: mimeType }), fileName);
    return fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${getAccessToken()}`,
      },
      body: formData,
    });
  }, 'WhatsApp media upload');

  if (!result.ok) {
    throw new Error(`فشل رفع الملف: ${result.errMsg}`);
  }
  return result.data.id;
}

export async function sendMediaByIdMessage(
  to: string,
  mediaType: 'image' | 'document' | 'audio' | 'video',
  mediaId: string,
  options?: { caption?: string; filename?: string }
): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mediaPayload: Record<string, any> = { id: mediaId };
  if (options?.caption) mediaPayload.caption = options.caption;
  if (options?.filename && mediaType === 'document') mediaPayload.filename = options.filename;

  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: mediaType,
    [mediaType]: mediaPayload,
  });
  return data.messages?.[0]?.id || '';
}

// `accessToken`: the PromptMaster number lives on its own Meta app, so its media URLs only
// open with ITS token (whatsapp-sales-api.ts → salesDownloadMedia). Default = this line's.
export async function downloadMedia(mediaUrl: string, accessToken?: string): Promise<Buffer> {
  // Binary download — small inline retry for transient network/5xx failures.
  let lastErr = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(mediaUrl, {
        headers: { Authorization: `Bearer ${accessToken || getAccessToken()}` },
      });
      if (response.ok) {
        const arrayBuffer = await response.arrayBuffer();
        return Buffer.from(arrayBuffer);
      }
      lastErr = `${response.status} ${response.statusText}`;
      if (response.status < 500) break;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    if (attempt === 1) await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error(`فشل تحميل الملف: ${lastErr}`);
}

// ====== Templates ======

export interface WhatsAppTemplate {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  components: any[];
  quality_score?: { score: string };
}

export async function getMessageTemplates(): Promise<WhatsAppTemplate[]> {
  const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  if (!waba) throw new Error('WHATSAPP_BUSINESS_ACCOUNT_ID غير معرّف');

  const data = await callWhatsAppApi(
    `${waba}/message_templates?fields=id,name,language,status,category,components,quality_score&limit=100`,
    'GET'
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data.data || []).map((t: any) => ({
    id: t.id,
    name: t.name,
    language: t.language,
    status: t.status,
    category: t.category,
    components: t.components || [],
    quality_score: t.quality_score || null,
  }));
}

// ====== Utility ======

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getBusinessProfile(): Promise<any> {
  return callWhatsAppApi(
    `${getPhoneNumberId()}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites,vertical`,
    'GET'
  );
}
