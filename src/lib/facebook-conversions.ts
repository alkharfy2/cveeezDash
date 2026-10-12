import crypto from 'crypto';
import { safeNormalizePhone } from './phone';

const FACEBOOK_GRAPH_URL = 'https://graph.facebook.com';
const FACEBOOK_API_VERSION = 'v25.0';

// ═══ Utilities ═══

export function hashData(value: string): string {
  const cleaned = value.toLowerCase().trim();
  return crypto.createHash('sha256').update(cleaned).digest('hex');
}

export function hashPhone(phone: string): string {
  // Normalize to the country-code form Facebook expects (Egyptian
  // 01xxxxxxxxx → 201xxxxxxxxx, also handles +20…, 0020…) BEFORE hashing.
  // Without this the SHA-256 won't match Facebook's normalized number and
  // Event Match Quality collapses. Reuses the single source of truth in phone.ts
  // (per CLAUDE.md: never duplicate helpers). Meta wants digits only — drop the "+".
  const e164 = safeNormalizePhone(phone);
  const digits = e164 ? e164.replace(/^\+/, '') : phone.replace(/\D/g, '');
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
    content_ids?: string[];
    content_type?: string;
  };
  actionSource: string;
  messagingChannel?: string;
  ctwaClid?: string;
  whatsappBusinessAccountId?: string;
  /** Events Manager «Test events» code: the event shows up there only and never counts in stats or ads. */
  testEventCode?: string;
}

/** A brand's own pixel + token (brands/meta-events.ts). Absent → the global META_PIXEL_ID / CAPI_ACCESS_TOKEN. */
export interface MetaTarget { pixelId: string; token: string }
/** Where and under which name an event goes — resolved per brand by routeBrandEvent. */
export interface MetaRoute { target?: MetaTarget | null; eventName?: string }

export interface ConversionResult {
  success: boolean;
  eventsReceived?: number;
  messages?: string[];
}

export async function sendConversionEvent(params: ConversionEventParams, target?: MetaTarget | null): Promise<ConversionResult> {
  const META_PIXEL_ID = target?.pixelId || process.env.META_PIXEL_ID;
  const CAPI_ACCESS_TOKEN = target?.token || process.env.CAPI_ACCESS_TOKEN;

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

  // All events (web + CTWA business_messaging) post to the CAPI pixel. Verified:
  // the CAPI_ACCESS_TOKEN is a dataset-scoped token that can ONLY post to
  // META_PIXEL_ID, and that pixel ACCEPTS business_messaging events. The old
  // WHATSAPP_DATASET_ID pointed at a generic "New CRM" dataset the token had no
  // permission on → "(#100) object does not exist / does not support this
  // operation". A truly separate WhatsApp dataset would need its own WABA-linked
  // dataset AND its own token (not the case here), so we always use the pixel.
  const endpointId = META_PIXEL_ID;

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
          ...(params.testEventCode ? { test_event_code: params.testEventCode } : {}),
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
  phone: string;        // Raw phone (will be hashed)
  value?: number;
  currency?: string;
  ctwaClid?: string;
  email?: string;       // Raw email (will be hashed)
  firstName?: string;   // Raw first name (will be hashed)
  lastName?: string;    // Raw last name (will be hashed)
  externalId?: string;  // Raw external ID (will be hashed)
  birthYear?: number;   // Birth year (will be hashed)
  eventId?: string;     // Deterministic id (e.g. sale doc id) so the manual
                        // register-sale + "completed" paths dedupe to ONE purchase.
  eventTime?: number;   // Unix seconds of the ACTUAL purchase (else now)
  contentName?: string; // Package name → richer signal
  contentIds?: string[];// Package id(s)
}

export async function sendPurchaseEvent(params: PurchaseEventParams, route: MetaRoute = {}): Promise<ConversionResult> {
  // Guard: never emit a Purchase without a real, positive value. value=0 is
  // exactly what Meta flags as "missing/invalid price" and it poisons ROAS +
  // value-based optimization. Sanitize to a clean 2-decimal number.
  const numericValue = Number(params.value);
  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    console.warn('Facebook CAPI: Purchase skipped — missing/invalid value:', params.value);
    return { success: false, messages: ['Purchase skipped: missing or invalid value'] };
  }
  const value = Math.round(numericValue * 100) / 100;

  const WABA_ID = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;

  // CTWA-attributed sale → use action_source business_messaging (posted to the
  // CAPI pixel) when we have the ad click id + WABA. No separate dataset needed.
  const useWhatsAppCapi = params.ctwaClid && WABA_ID;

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

  const customData: NonNullable<ConversionEventParams['customData']> = {
    value,
    currency: (params.currency || 'EGP').toUpperCase(),
  };
  if (params.contentName) customData.content_name = params.contentName;
  if (params.contentIds && params.contentIds.length) {
    customData.content_ids = params.contentIds;
    customData.content_type = 'product';
  }

  const eventTime = params.eventTime && params.eventTime > 0 ? params.eventTime : Math.floor(Date.now() / 1000);
  const eventId = params.eventId || generateEventId();
  const baseEvent = { eventName: route.eventName || 'Purchase', eventTime, eventId, userData, customData };

  // CTWA-attributed sales try the WhatsApp business_messaging dataset first (keeps
  // the ad → conversion attribution). But if WHATSAPP_DATASET_ID points at a
  // dataset the CAPI token can't post events to (e.g. a generic "New CRM" dataset
  // → Graph "(object) does not exist / missing permissions / does not support this
  // operation"), DON'T lose the sale: fall back to a standard Purchase on the
  // pixel. Same event_id ⇒ Meta dedupes, so no double-count even if both land.
  if (useWhatsAppCapi) {
    const bm = await sendConversionEvent({
      ...baseEvent,
      actionSource: 'business_messaging',
      messagingChannel: 'whatsapp',
      ctwaClid: params.ctwaClid,
      whatsappBusinessAccountId: WABA_ID,
    }, route.target);
    if (bm.success) return bm;
    console.warn('Facebook CAPI: business_messaging dataset failed, falling back to pixel:', bm.messages);
  }

  return sendConversionEvent({ ...baseEvent, actionSource: 'other' }, route.target);
}

interface LeadEventParams {
  phone: string;
  externalId?: string;
}

export async function sendLeadEvent(params: LeadEventParams, route: MetaRoute = {}): Promise<ConversionResult> {
  const userData: { phone?: string; country?: string; externalId?: string } = {
    phone: hashPhone(params.phone),
    country: hashData('eg'),
  };
  if (params.externalId) userData.externalId = hashData(params.externalId);

  return sendConversionEvent({
    eventName: route.eventName || 'Lead',
    eventTime: Math.floor(Date.now() / 1000),
    eventId: generateEventId(),
    userData,
    actionSource: 'other',
  }, route.target);
}
