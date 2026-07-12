// Canonical phone normalization + id helpers for the WAHA gateway.
//
// Phase-0-verified rules (see WHATSAPP_GATEWAY_PHASE0_FINDINGS.md):
//  - @lid is NOT a phone. On WEBJS the inbound `from` is OFTEN `<n>@lid`; the real
//    number is resolved via `GET /api/{session}/lids/{lid}` → `{pn}` (see gateway/waha-client.ts),
//    with a persistent cache. This normalizer therefore REJECTS @lid (returns null) so a raw
//    lid can never be persisted as a customer phone (adversarial fix §0.5/ب-9 + Phase-0 review H2).
//  - ONE normalizer applied to BOTH the resolved `from` and the conversation id, so the same
//    customer arriving as "+20..", "20..", "20..@c.us" never splits into 2 threads (§0.5/ب-5).

/**
 * Strip a real WhatsApp phone JID to a canonical digits-only E.164-without-plus form.
 * Handles: "+201001234567", "201001234567", "201001234567@c.us", "201001234567@s.whatsapp.net".
 * REJECTS (returns null): `@lid` (must be resolved first), group `@g.us`, `@newsletter`,
 * `@broadcast`, and anything that isn't 10–15 digits. Callers must quarantine + alert on null,
 * never silently drop.
 */
export function normalizePhoneForConversationId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = String(raw);
  // @lid / group / newsletter / broadcast are NOT phones — reject up-front.
  if (isLidJid(s) || s.includes('@g.us') || s.includes('@newsletter') || s.includes('@broadcast')) {
    return null;
  }
  const beforeAt = s.split('@')[0].trim();
  const digits = beforeAt.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

/** True if the JID is a "linked id" (@lid) — NOT a real phone; must be resolved via the lids API. */
export function isLidJid(raw: string | null | undefined): boolean {
  return typeof raw === 'string' && raw.includes('@lid');
}

/** True for JIDs that must NOT become a 1:1 customer conversation (groups/status/newsletter). */
export function isNonCustomerJid(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return true;
  return (
    raw.includes('@g.us') ||
    raw.includes('@newsletter') ||
    raw.includes('@broadcast') ||
    raw === 'status@broadcast'
  );
}

/** Gateway conversation doc id: namespaced per session so the same customer on two of
 *  our numbers does not collide (§7.3). Takes the RESOLVED normalized phone. */
export function buildGatewayConversationId(sessionName: string, normalizedPhone: string): string {
  return `${sessionName}__${normalizedPhone}`;
}

/** Idempotency key / message doc id (§8.3). Includes the source number so the same human
 *  texting two of our numbers is not collapsed. Write with docRef.create() (atomic). */
export function gatewayDedupKey(sessionName: string, providerMessageId: string): string {
  return `waha:${sessionName}:${providerMessageId}`;
}

/** WAHA chatId for sends: digits only + @c.us, no '+' / no leading '00'.
 *  Phase 0 verified: send with @c.us; WAHA resolves it to the contact's @lid internally. */
export function toWahaChatId(normalizedPhone: string): string {
  return `${normalizedPhone}@c.us`;
}
