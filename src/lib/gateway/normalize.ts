// Canonical phone normalization + id helpers for the WAHA gateway.
//
// Adversarial-review fixes baked in:
//  - §0.5/ب-5: ONE normalizer applied to BOTH `from` and the conversation id, so the
//    same customer arriving as "+20..", "20..", "20..@c.us" never splits into 2 threads.
//  - §0.5/ب-9: @lid must be detected and resolved/quarantined, never persisted as a phone.

/**
 * Strip a WhatsApp JID/phone to a canonical digits-only E.164-without-plus form.
 * Handles: "+201001234567", "201001234567", "201001234567@c.us",
 *          "201001234567@s.whatsapp.net". Returns null if it can't be normalized
 * to 10–15 digits (caller should quarantine + alert, not silently drop).
 */
export function normalizePhoneForConversationId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const beforeAt = String(raw).split('@')[0].trim();
  const digits = beforeAt.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

/** True if the JID is a "linked id" (@lid) — NOT a real phone; must be resolved/quarantined. */
export function isLidJid(raw: string | null | undefined): boolean {
  return typeof raw === 'string' && raw.includes('@lid');
}

/** Gateway conversation doc id: namespaced per session so the same customer on two of
 *  our numbers does not collide (§7.3). */
export function buildGatewayConversationId(sessionName: string, normalizedPhone: string): string {
  return `${sessionName}__${normalizedPhone}`;
}

/** Idempotency key / message doc id (§8.3). Includes the source number so the same human
 *  texting two of our numbers is not collapsed. Write with docRef.create() (atomic). */
export function gatewayDedupKey(sessionName: string, providerMessageId: string): string {
  return `waha:${sessionName}:${providerMessageId}`;
}

/** WAHA chatId for sends: digits only + @c.us, no '+' / no leading '00'. */
export function toWahaChatId(normalizedPhone: string): string {
  return `${normalizedPhone}@c.us`;
}
