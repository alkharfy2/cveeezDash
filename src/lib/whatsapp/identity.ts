/**
 * Customer identity on the OFFICIAL WhatsApp lines (Cloud API).
 *
 * Since Meta's username rollout (2026) a customer may reach us WITHOUT a phone
 * number: the webhook then carries a business-scoped user ID (BSUID) in
 * `messages[].from_user_id` / `contacts[].user_id` and omits `from` / `wa_id`.
 * Meta accepts a BSUID as the recipient of every message type except
 * authentication templates — sent as `recipient` instead of `to`.
 * (developers.facebook.com/docs/whatsapp/business-scoped-user-ids)
 *
 * This mirrors what the gateway already does for `@lid` addresses
 * (`gatewaySendAddress` in src/lib/gateway/normalize.ts): the conversation is
 * keyed by the identifier we DO have, `clientPhone` stays null, `phonePending`
 * flags it, and every send path asks ONE helper for the address.
 *
 * Client-safe: no Firebase, no Node-only imports — the inbox components use it.
 */

/** `EG.1631911825207478`, `US.ENT.118157…` — country code, optional `.ENT`, id. */
const BSUID_RE = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/;
/** International phone, digits only (what the send routes always accepted). */
const PHONE_RE = /^\d{10,15}$/;

/**
 * Deliberately NOT a type guard: as one, the false branch of `if (isBsuid(phone))`
 * narrows a `string` to `never` and the phone helpers stop compiling.
 */
export function isBsuid(id: unknown): boolean {
  return typeof id === 'string' && BSUID_RE.test(id);
}

/** A value the Cloud API can be asked to deliver to: a phone or a BSUID. */
export function isValidRecipient(to: unknown): to is string {
  return typeof to === 'string' && (PHONE_RE.test(to) || BSUID_RE.test(to));
}

export interface OfficialAddressable {
  id?: string;
  clientPhone?: string | null;
  clientUserId?: string | null;
}

/**
 * Where to send for this conversation. Phone first (it keeps working even after
 * the customer hides it behind a username), then the BSUID. '' when neither is
 * known — callers treat that as "cannot send", never as a phone.
 */
export function officialSendAddress(conv: OfficialAddressable | null | undefined): string {
  if (!conv) return '';
  const phone = (conv.clientPhone || '').replace(/\D/g, '');
  if (phone) return phone;
  if (conv.clientUserId && isBsuid(conv.clientUserId)) return conv.clientUserId;
  if (conv.id && isBsuid(conv.id)) return conv.id;
  return '';
}

export interface InboundIdentity {
  /** Phone digits without `+`, or null when Meta withheld it. */
  phone: string | null;
  /** Business-scoped user ID, or null on payloads that predate the rollout. */
  userId: string | null;
  /** WhatsApp username (without `@`), when the customer has one. */
  username: string | null;
  profileName: string;
  /** What we can address a reply to right now: the phone, else the BSUID. */
  address: string;
}

/** Read the sender identity out of a Cloud API webhook `value` (messages[0]). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function resolveInboundIdentity(value: any): InboundIdentity {
  const msg = value?.messages?.[0] || {};
  const contact = value?.contacts?.[0] || {};
  const rawPhone = String(contact.wa_id || msg.from || '').replace(/\D/g, '');
  const phone = rawPhone || null;
  const rawUser = contact.user_id || msg.from_user_id;
  const userId = typeof rawUser === 'string' && isBsuid(rawUser) ? rawUser : null;
  const username = typeof contact.profile?.username === 'string' && contact.profile.username
    ? String(contact.profile.username).replace(/^@/, '')
    : null;
  return {
    phone,
    userId,
    username,
    profileName: String(contact.profile?.name || ''),
    address: phone || userId || '',
  };
}

/**
 * Shape a Cloud API `/messages` body for its recipient: a BSUID goes in
 * `recipient`, a phone stays in `to` — never both (Meta: phone wins when both
 * are present). Every send helper passes `to`; the two API callers run their
 * body through this so no helper needs to know about BSUIDs.
 */
export function withCloudApiRecipient<T extends Record<string, unknown>>(body: T): T {
  if (!isBsuid(body.to)) return body;
  const shaped: Record<string, unknown> = { ...body, recipient: body.to };
  delete shaped.to;
  return shaped as T;
}
