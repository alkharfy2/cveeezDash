// WhatsApp Cloud API Service — Sales Channel (PromptMaster)
// Separate from the main Cveeez WhatsApp API to avoid any interference

import { fetchMetaWithRetry } from './meta-retry';
import { withCloudApiRecipient } from './whatsapp/identity';

const getApiBase = () =>
  `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v22.0'}`;
const getSalesPhoneNumberId = () => process.env.SALES_WHATSAPP_PHONE_NUMBER_ID!;
const getSalesAccessToken = () => process.env.SALES_WHATSAPP_ACCESS_TOKEN!;

async function callSalesWhatsAppApi(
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
      Authorization: `Bearer ${getSalesAccessToken()}`,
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

  const result = await fetchMetaWithRetry(() => fetch(url, options), 'Sales WhatsApp API');

  if (!result.ok) {
    throw new Error(`فشل في التواصل مع WhatsApp API (Sales): ${result.errMsg} (code: ${result.errCode})`);
  }

  return result.data;
}

// ====== إرسال رسائل ======

export async function salesSendTextMessage(to: string, text: string, replyToMessageId?: string): Promise<string> {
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
  const data = await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', payload);
  return data.messages?.[0]?.id || '';
}

export async function salesSendTemplateMessage(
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

  const data = await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template,
  });
  return data.messages?.[0]?.id || '';
}

export async function salesSendImageMessage(
  to: string,
  imageUrl: string,
  caption?: string
): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const image: Record<string, any> = { link: imageUrl };
  if (caption) image.caption = caption;

  const data = await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'image',
    image,
  });
  return data.messages?.[0]?.id || '';
}

export async function salesSendInteractiveButtons(
  to: string,
  bodyText: string,
  buttons: Array<{ id: string; title: string }>
): Promise<string> {
  const data = await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: bodyText },
      action: {
        buttons: buttons.map(b => ({
          type: 'reply',
          reply: { id: b.id, title: b.title },
        })),
      },
    },
  });
  return data.messages?.[0]?.id || '';
}

export async function salesSendCtaUrlButton(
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

  const data = await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive,
  });
  return data.messages?.[0]?.id || '';
}

export async function salesSendDocumentMessage(
  to: string,
  documentUrl: string,
  filename: string,
  caption?: string
): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const document: Record<string, any> = { link: documentUrl, filename };
  if (caption) document.caption = caption;

  const data = await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'document',
    document,
  });
  return data.messages?.[0]?.id || '';
}

// Upload media to the SALES WhatsApp number → returns a media id (parity with the official
// uploadMedia). Used by the MCP send_media tool for video/audio, which WhatsApp will not fetch
// by URL. Mirrors the inlined uploadSalesMedia in /api/whatsapp/upload-send-sales.
export async function salesUploadMedia(
  fileBuffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<string> {
  const result = await fetchMetaWithRetry(() => {
    // FormData bodies can't be replayed across attempts — rebuild per request.
    const formData = new FormData();
    formData.append('messaging_product', 'whatsapp');
    formData.append('type', mimeType);
    formData.append('file', new Blob([new Uint8Array(fileBuffer)], { type: mimeType }), fileName);
    return fetch(`${getApiBase()}/${getSalesPhoneNumberId()}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${getSalesAccessToken()}` },
      body: formData,
    });
  }, 'Sales WhatsApp media upload');

  if (!result.ok) {
    throw new Error(`فشل رفع الملف: ${result.errMsg}`);
  }
  return result.data.id;
}

// Send a previously-uploaded media id on the SALES number (parity with the official
// sendMediaByIdMessage). filename is only meaningful for documents.
export async function salesSendMediaById(
  to: string,
  mediaType: 'image' | 'document' | 'audio' | 'video',
  mediaId: string,
  options?: { caption?: string; filename?: string }
): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mediaObj: Record<string, any> = { id: mediaId };
  if (options?.caption) mediaObj.caption = options.caption;
  if (options?.filename && mediaType === 'document') mediaObj.filename = options.filename;

  const data = await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: mediaType,
    [mediaType]: mediaObj,
  });
  return data.messages?.[0]?.id || '';
}

export async function salesSendTypingIndicator(messageId: string): Promise<void> {
  await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    status: 'read',
    message_id: messageId,
    typing_indicator: { type: 'text' },
  });
}

export async function salesSendInteractiveList(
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
  const data = await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      header: { type: 'text', text: header },
      body: { text: body },
      footer: { text: footer },
      action: { button: buttonText, sections },
    },
  });
  return data.messages?.[0]?.id || '';
}

// Inbound media on the SALES number (parity with getMediaUrl + downloadMedia). The media id
// and its download URL only resolve with this number's token — the official one gets 401.
export async function salesGetMediaUrl(mediaId: string): Promise<string> {
  const data = await callSalesWhatsAppApi(mediaId, 'GET');
  return data.url;
}

export async function salesDownloadMedia(mediaUrl: string): Promise<Buffer> {
  const { downloadMedia } = await import('./whatsapp-api');
  return downloadMedia(mediaUrl, getSalesAccessToken());
}

export async function salesMarkMessageAsRead(messageId: string): Promise<void> {
  await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    status: 'read',
    message_id: messageId,
  });
}

export async function salesSendReaction(
  to: string,
  messageId: string,
  emoji: string
): Promise<string> {
  const data = await callSalesWhatsAppApi(`${getSalesPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'reaction',
    reaction: { message_id: messageId, emoji },
  });
  return data.messages?.[0]?.id || '';
}

export async function getSalesMessageTemplates(): Promise<Array<{
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  components: any[];
  quality_score?: { score: string } | null;
}>> {
  const waba = process.env.SALES_WHATSAPP_BUSINESS_ACCOUNT_ID;
  if (!waba) throw new Error('SALES_WHATSAPP_BUSINESS_ACCOUNT_ID غير معرّف');

  const data = await callSalesWhatsAppApi(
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
