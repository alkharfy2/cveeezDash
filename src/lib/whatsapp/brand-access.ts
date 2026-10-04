// Per-brand access control for the WhatsApp inbox (official + gateway).
//
// A "brand" is the unifying unit across the per-channel collections:
//   cveeez brand    = whatsapp_conversations (official Meta) + Cveeez-page messenger_conversations + gateway (brandId 'cveeez')
//   promptmaster    = sales_whatsapp_conversations (official) + gateway (brandId 'promptmaster')
//   makkah-store    = gateway (brandId) + its own Facebook page's messenger_conversations (brandId)
//   wazaef / …
//
// Each moderator has an optional allowedBrands[] on their user doc. Empty/missing = ALL brands
// (backward-compatible default). Managers/admin always see every brand.

// Roles that are never brand-scoped — they supervise everything.
const MANAGER_ROLES = new Set(['admin', 'team_leader', 'moderator_manager']);

/** The brand a conversation belongs to, from its channel (+ gateway brandId). */
export function conversationBrand(channel: string | undefined | null, brandId?: string | null): string {
  if (channel === 'gateway') return brandId || 'unknown';
  if (channel === 'promptmaster') return 'promptmaster';
  // Messenger is multi-page: each page's conversations carry its brandId
  // (src/lib/messenger/pages.ts). Docs from before that have none → the Cveeez page.
  if (channel === 'messenger') return brandId || 'cveeez';
  // cveeez official rolls up to the cveeez brand.
  return 'cveeez';
}

type BrandUser = { role?: string; allowedBrands?: string[] } | null | undefined;

/** Can this user see/handle the given brand? Managers → always; a moderator with no allowedBrands → all. */
export function canAccessBrand(user: BrandUser, brand: string): boolean {
  if (!user) return false;
  if (MANAGER_ROLES.has(user.role || '')) return true;
  const allowed = user.allowedBrands;
  if (!Array.isArray(allowed) || allowed.length === 0) return true; // default = every brand
  return allowed.includes(brand);
}

/** True only for a moderator explicitly restricted to a subset of brands (managers are never scoped). */
export function isBrandScoped(user: BrandUser): boolean {
  if (!user || MANAGER_ROLES.has(user.role || '')) return false;
  return Array.isArray(user.allowedBrands) && user.allowedBrands.length > 0;
}
