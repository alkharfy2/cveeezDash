import crypto from 'crypto';

const FACEBOOK_GRAPH_URL = 'https://graph.facebook.com';
const FACEBOOK_API_VERSION = 'v25.0';

// ═══ Utilities ═══

export function hashData(value: string): string {
  const cleaned = value.toLowerCase().trim();
  return crypto.createHash('sha256').update(cleaned).digest('hex');
}

export function hashPhone(phone: string): string {
  // Remove all non-digit characters, ensure it starts with country code
  const digits = phone.replace(/\D/g, '');
  return crypto.createHash('sha256').update(digits).digest('hex');
}

export function generateEventId(): string {
  return crypto.randomUUID();
}

// ═══ Core API ═══

interface ConversionEventParams {
  eventName: string;
  eventTime: number;
  eventId: string;
  userData: {
    phone?: string;   // Pre-hashed
    email?: string;   // Pre-hashed
    country?: string; // Pre-hashed
  };
  customData?: {
    value?: number;
    currency?: string;
    content_name?: string;
  };
  actionSource: string;
  messagingChannel?: string;
  ctwaClid?: string;
  whatsappBusinessAccountId?: string;
}

interface ConversionResult {
  success: boolean;
  eventsReceived?: number;
  messages?: string[];
}

export async function sendConversionEvent(params: ConversionEventParams): Promise<ConversionResult> {
  const META_PIXEL_ID = process.env.META_PIXEL_ID;
  const CAPI_ACCESS_TOKEN = process.env.CAPI_ACCESS_TOKEN;

  if (!META_PIXEL_ID || !CAPI_ACCESS_TOKEN) {
    console.error('Facebook CAPI: META_PIXEL_ID or CAPI_ACCESS_TOKEN not configured');
    return { success: false, messages: ['Missing CAPI credentials'] };
  }

  // Build user_data based on action_source
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const userData: Record<string, any> = {};

  if (params.actionSource === 'business_messaging' && params.ctwaClid && params.whatsappBusinessAccountId) {
    // WhatsApp-specific CAPI uses ctwa_clid instead of phone hash
    userData.whatsapp_business_account_id = params.whatsappBusinessAccountId;
    userData.ctwa_clid = params.ctwaClid;
  } else {
    // Standard CAPI uses hashed phone/email/name/external_id
    if (params.userData.phone) userData.ph = [params.userData.phone];
    if (params.userData.email) userData.em = [params.userData.email];
    if (params.userData.country) userData.country = [params.userData.country];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ud = params.userData as any;
    if (ud.firstName) userData.fn = [ud.firstName];
    if (ud.lastName) userData.ln = [ud.lastName];
    if (ud.externalId) userData.external_id = [ud.externalId];
    if (ud.birthYear) userData.db = [ud.birthYear];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const eventData: Record<string, any> = {
    event_name: params.eventName,
    event_time: params.eventTime,
    event_id: params.eventId,
    action_source: params.actionSource,
    user_data: userData,
  };

  if (params.customData) {
    eventData.custom_data = params.customData;
  }

  if (params.messagingChannel) {
    eventData.messaging_channel = params.messagingChannel;
  }

  // Determine endpoint: Dataset for WhatsApp CAPI, Pixel for standard
  const WHATSAPP_DATASET_ID = process.env.WHATSAPP_DATASET_ID;
  const useDataset = params.actionSource === 'business_messaging' && WHATSAPP_DATASET_ID;
  const endpointId = useDataset ? WHATSAPP_DATASET_ID : META_PIXEL_ID;

  try {
    const response = await fetch(
      `${FACEBOOK_GRAPH_URL}/${FACEBOOK_API_VERSION}/${endpointId}/events`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${CAPI_ACCESS_TOKEN}`,
        },
        body: JSON.stringify({
          data: [eventData],
        }),
      }
    );

    const result = await response.json();

    if (!response.ok || result.error) {
      console.error('Facebook CAPI error:', result.error || result);
      return {
        success: false,
        messages: [result.error?.message || `HTTP ${response.status}`],
      };
    }

    return {
      success: true,
      eventsReceived: result.events_received ?? 1,
      messages: result.messages,
    };
  } catch (error) {
    console.error('Facebook CAPI request failed:', error);
    return {
      success: false,
      messages: [error instanceof Error ? error.message : 'Network error'],
    };
  }
}

// ═══ Convenience Wrappers ═══

interface PurchaseEventParams {
  phone: string;       // Raw phone (will be hashed)
  value?: number;
  currency?: string;
  ctwaClid?: string;
  email?: string;      // Raw email (will be hashed)
  firstName?: string;  // Raw first name (will be hashed)
  lastName?: string;   // Raw last name (will be hashed)
  externalId?: string; // Raw external ID (will be hashed)
  birthYear?: number;  // Birth year (will be hashed)
}

export async function sendPurchaseEvent(params: PurchaseEventParams): Promise<ConversionResult> {
  const WABA_ID = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  const hasDataset = !!process.env.WHATSAPP_DATASET_ID;

  // Use business_messaging only if we have ctwa_clid + WABA + Dataset
  const useWhatsAppCapi = params.ctwaClid && WABA_ID && hasDataset;

  // Build enriched user data
  const userData: { phone?: string; email?: string; country?: string; firstName?: string; lastName?: string; externalId?: string; birthYear?: string } = {
    phone: hashPhone(params.phone),
    country: hashData('eg'),
  };
  if (params.email) userData.email = hashData(params.email);
  if (params.firstName) userData.firstName = hashData(params.firstName);
  if (params.lastName) userData.lastName = hashData(params.lastName);
  if (params.externalId) userData.externalId = hashData(params.externalId);
  if (params.birthYear) userData.birthYear = hashData(String(params.birthYear));

  return sendConversionEvent({
    eventName: 'Purchase',
    eventTime: Math.floor(Date.now() / 1000),
    eventId: generateEventId(),
    userData,
    customData: {
      value: params.value ?? 0,
      currency: params.currency || 'EGP',
    },
    actionSource: useWhatsAppCapi ? 'business_messaging' : 'other',
    messagingChannel: useWhatsAppCapi ? 'whatsapp' : undefined,
    ctwaClid: params.ctwaClid,
    whatsappBusinessAccountId: useWhatsAppCapi ? WABA_ID : undefined,
  });
}

interface LeadEventParams {
  phone: string;
  externalId?: string;
}

export async function sendLeadEvent(params: LeadEventParams): Promise<ConversionResult> {
  const userData: { phone?: string; country?: string; externalId?: string } = {
    phone: hashPhone(params.phone),
    country: hashData('eg'),
  };
  if (params.externalId) userData.externalId = hashData(params.externalId);

  return sendConversionEvent({
    eventName: 'Lead',
    eventTime: Math.floor(Date.now() / 1000),
    eventId: generateEventId(),
    userData,
    actionSource: 'other',
  });
}
