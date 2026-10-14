import { brandForChannel, FALLBACK_BRANDS } from '../brands/registry';
// Per-brand access control for the WhatsApp inbox (official + gateway).
//
// A "brand" is the unifying unit across the per-channel collections:
//   cveeez brand    = whatsapp_conversations (official Meta) + Cveeez-page messenger_conversations + gateway (brandId 'cveeez')
//   promptmaster    = sales_whatsapp_conversations (official) + gateway (brandId 'promptmaster')
//   makkah-store    = gateway (brandId) + its own Facebook page's messenger_conversations (brandId)
//   wazaef / …
//
// Each moderator has an optional allowedBrands[] on their user doc. Empty/missing = ALL brands
// (backward-compatible default). Managers/admin always see every brand. A moderator keeps seeing
// the conversations they already own even in a brand taken away from them — see
// canAccessConversationBrand.

// Roles that are never brand-scoped — they supervise everything.
const MANAGER_ROLES = new Set(['admin', 'team_leader', 'moderator_manager']);

/** The brand a conversation belongs to, from its channel (+ gateway brandId). */
export function conversationBrand(channel: string | undefined | null, brandId?: string | null, brands = FALLBACK_BRANDS): string {
  return brandForChannel(channel || 'cveeez', brandId, brands);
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

type OwnedConversation = { assignedModerator?: string | null; ownerModerator?: string | null; ownerLocked?: boolean } | null | undefined;

/** Is this the viewer's own customer — the current assignee, or the buyer-lock owner. */
export function ownsConversation(uid: string | null | undefined, c: OwnedConversation): boolean {
  if (!uid || !c) return false;
  return c.assignedModerator === uid || (c.ownerLocked === true && c.ownerModerator === uid);
}

/**
 * Brand gate for ONE conversation (view, reply, chat tools).
 *
 * قرار المالك (14 أكتوبر 2026): لما براند يتشال من مودريتور، **التوزيع الجاي بس** هو اللي
 * بيتقفل. العملاء اللي معاه فعلاً (ومنهم المشترين المقفولين عليه) بيفضلوا ظاهرين له ويكمل
 * معاهم عادي. التوزيع نفسه لسه على `canAccessBrand` (البراندات المسموحة بس).
 */
export function canAccessConversationBrand(user: (BrandUser & { uid?: string }) | null | undefined, brand: string, c: OwnedConversation): boolean {
  return canAccessBrand(user, brand) || ownsConversation(user?.uid, c);
}

// ── «مساعد» في براند (أكتوبر 2026) ─────────────────────────────────────────────
// `assistantBrands: { [brandId]: N }` على مستند المستخدم = المودريتور ده **مساعد** في البراند ده:
// بياخد عميل جديد واحد كل N دورات (الدورة = كل أساسي متاح ياخد عميل). اللي مش في الخريطة
// أساسي. المساعد لازم يكون مسموح له بالبراند أصلاً (`allowedBrands` فاضية = الكل، أو فيها البراند).
export const ASSISTANT_RATIO_MIN = 2;
export const ASSISTANT_RATIO_MAX = 30;
export const ASSISTANT_RATIO_DEFAULT = 4;

/** N for an assistant in `brand` («1 كل N»), or null when the user is a primary there. */
export function assistantRatio(user: { assistantBrands?: Record<string, number> | null } | null | undefined, brand: string): number | null {
  const n = user?.assistantBrands?.[brand];
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.min(ASSISTANT_RATIO_MAX, Math.max(ASSISTANT_RATIO_MIN, Math.round(n)));
}
