import { Timestamp } from 'firebase/firestore';
import type { WhatsAppMessage, WhatsAppConversation } from './whatsapp';

// Unofficial WhatsApp gateway (WAHA) — multi-brand transport layered on top of the
// shared WhatsApp inbox schema. See WHATSAPP_GATEWAY_PLAN.md.
//
// Design rules baked in here (from the adversarial review §0.5):
//  - gateway docs live in their OWN collections (gateway_*), never whatsapp_*.
//  - every doc is tagged transport:'gateway' + brandId + channelNumberId.
//  - conversation id = `${sessionName}__${normalizedCustomerPhone}` (see gateway/normalize.ts).

export type GatewayTransport = 'gateway';
export type GatewayEngine = 'WEBJS' | 'NOWEB' | 'GOWS';
export type GatewaySessionStatus =
  | 'STARTING'
  | 'SCAN_QR_CODE'
  | 'WORKING'
  | 'STOPPED'
  | 'FAILED';

// A brand a gateway number can belong to. Data-driven (B1): seeds in gateway/brands.ts,
// owner can add more at runtime → Firestore `gateway_brands`. aiEnabled only for
// cveeez + promptmaster (B2).
export interface GatewayBrand {
  id: string;
  label: string;
  color: string;
  bubbleClass: string;
  badgeClass: string;
  aiEnabled: boolean;
  officialChannel: 'cveeez' | 'promptmaster' | null;
  isSeed?: boolean;
  createdBy?: string;
  createdAt?: Timestamp;
}

// One WAHA session = one connected WhatsApp number. Stored in `gateway_sessions`.
export interface GatewaySession {
  name: string; // WAHA session id (our internal slug)
  brandId: string;
  label: string;
  engine: GatewayEngine;
  status: GatewaySessionStatus;
  jid?: string | null; // WAHA me.id, e.g. "201001234567@c.us"
  phone?: string | null; // normalized display number
  workerId?: string; // for horizontal sharding
  lastSeenAt?: Timestamp;
  createdBy?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

// Additive transport/brand fields layered onto the shared message schema.
export interface GatewayMessageFields {
  transport: GatewayTransport;
  brandId: string;
  channelNumberId: string; // = WAHA session name (which of our numbers)
  channelNumberDisplay?: string;
  providerMessageId: string; // WAHA payload.id
  dedupKey: string; // `waha:${session}:${payload.id}`
  raw?: Record<string, unknown>; // polymorphic escape hatch (payload._data)
}

export interface GatewayConversationFields {
  transport: GatewayTransport;
  brandId: string;
  channelNumberId: string;
  channelNumberDisplay?: string;
}

export type GatewayMessage = WhatsAppMessage & GatewayMessageFields;
export type GatewayConversation = WhatsAppConversation & GatewayConversationFields;

// Co-pilot AI suggestion for a gateway conversation. Stored in `gateway_ai_suggestions`.
// NEVER auto-sent (D1) — the moderator reviews + sends.
export interface GatewayAiSuggestion {
  id: string; // conversationId
  conversationId: string;
  brandId: string;
  channelNumberId: string;
  suggestion: string;
  intent?: string;
  confidence?: number;
  aiProvider?: string;
  createdAt: Timestamp;
}
