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
  status?: 'active' | 'stopped';
  logo?: string;
  archivedAt?: string | Timestamp;
  archiveReason?: string;
  kind?: 'service' | 'product';
  channels?: { type: 'official' | 'gateway' | 'messenger'; id: string }[];
  features?: Record<string, boolean>;
  whoReplies?: 'all' | string[];
  defaultDepositPercent?: number;
  serviceLines?: string[];
  id: string;
  label: string;
  color: string;
  bubbleClass: string;
  badgeClass: string;
  aiEnabled: boolean;
  /**
   * Let the AI SEND on this brand's gateway numbers, not just draft (2026-08-04).
   * Separate from `aiEnabled` on purpose: drafting is harmless, sending is what can get a
   * moderator's PERSONAL WhatsApp banned. Absent = off, so brands created before this feature
   * never start auto-sending on their own. See gateway-autosend.ts for the full guard list.
   */
  autoSendEnabled?: boolean;
  /** The brand counts stock (orders take from inventory). Absent = `kind === 'product'`. See `brandTracksStock`. */
  hasInventory?: boolean;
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

// Persistent @lid → phone-number cache. Stored in `gateway_lid_map/{lid}` so we resolve
// each lid ONCE (Vercel in-memory cache is cold almost every invocation). Phase-0 review H1.
export interface GatewayLidMapping {
  id: string; // the raw lid, e.g. "42030633893910@lid"
  lid: string;
  pn: string; // resolved "<phone>@c.us"
  phone: string; // normalized digits-only
  session: string;
  cachedAt: Timestamp;
}

// ---- WAHA wire shapes (Phase 0 verified; timestamp in SECONDS, top-level `type`) ----
// A message that couldn't be resolved (unknown @lid, bad jid) → `gateway_quarantine`.
export interface GatewayQuarantinedMessage {
  id: string; // dedupKey (so it can be re-keyed once resolved, without consuming the real id)
  session: string;
  reason: 'unresolved_lid' | 'unnormalizable_from' | 'other';
  rawFrom: string;
  providerMessageId: string;
  payload: Record<string, unknown>;
  createdAt: Timestamp;
}

// WAHA webhook envelope (every event). `payload` is the message object for `message`.
export interface WahaWebhookEnvelope<TPayload = unknown> {
  id: string; // envelope ULID (NOT the message id)
  timestamp: number; // envelope time (ms)
  event: 'message' | 'message.any' | 'message.ack' | 'session.status' | string;
  session: string; // which of OUR numbers
  metadata?: Record<string, string> & { brandId?: string; label?: string };
  me?: { id?: string; pushName?: string } | null;
  payload: TPayload;
  engine?: string;
  environment?: Record<string, unknown>;
}

// WAHA `message` payload (the message object). timestamp is SECONDS. `type` is TOP-LEVEL
// (use it, not `_data.Type`). `from` may be `<n>@lid` (resolve via lids API) or `<phone>@c.us`.
export interface WahaMessagePayload {
  id: string; // "false_<jid>_<HEX>" (inbound) / "true_<jid>_<HEX>" (outbound)
  timestamp: number; // SECONDS
  from: string;
  to: string;
  body?: string; // text OR caption (NOT the filename)
  type?: string; // chat | image | document | ptt | audio | video | sticker | location | ...
  fromMe?: boolean;
  hasMedia?: boolean;
  media?: { url?: string | null; filename?: string | null; mimetype?: string | null } | null;
  ack?: number;
  ackName?: string;
  isStatus?: boolean;
  hasQuotedMsg?: boolean;
  replyTo?: unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _data?: Record<string, any>;
}
