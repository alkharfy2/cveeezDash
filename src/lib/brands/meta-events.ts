import type { DocumentData, Firestore } from 'firebase-admin/firestore';
import { normalizeBrandAds, type AdEventKey } from './ads-config';
import type { MetaRoute } from '../facebook-conversions';

/**
 * Where one brand's Meta event goes (owner decision Oct-11 2026: each brand reports to its own pixel with its own
 * token, set from /dashboard/brands/<id>/ads).
 *   - The event is switched off for the brand → not sent.
 *   - The brand has a pixel AND a token saved → that pixel, under the event name chosen on the settings page.
 *   - Not set up yet → exactly where it went before these settings existed, so nothing breaks while the owner fills
 *     them in: cveeez → the global pixel for everything; any other brand → the global pixel for Purchase only (its
 *     sales always went there), nothing else.
 */
export type BrandEventRoute =
  | ({ send: true; via: 'brand' | 'global' } & Required<Pick<MetaRoute, 'eventName'>> & Pick<MetaRoute, 'target'>)
  | { send: false; reason: 'event_off' | 'no_credentials' };

export async function routeBrandEvent(db: Firestore, brandId: string, key: AdEventKey): Promise<BrandEventRoute> {
  const id = brandId || 'cveeez';
  const [brand, secret] = await Promise.all([db.collection('gateway_brands').doc(id).get(), db.collection('brand_secrets').doc(id).get()]);
  const ads = normalizeBrandAds(brand.data()?.ads);
  const event = ads.events[key];
  if (!event.send) return { send: false, reason: 'event_off' };
  const token = secret.data()?.metaAccessToken;
  if (typeof token === 'string' && token && ads.meta.pixelId) return { send: true, via: 'brand', eventName: event.name, target: { pixelId: ads.meta.pixelId, token } };
  if (id === 'cveeez' || key === 'purchase') return { send: true, via: 'global', eventName: event.name, target: null };
  return { send: false, reason: 'no_credentials' };
}

/** «بيفكر» = عميل مهم → the brand's qualified-lead event. Resolves true when Meta accepted it. */
export async function sendBrandQualifiedLead(db: Firestore, brandId: string, conversation: DocumentData): Promise<boolean> {
  if (!conversation.clientPhone) return false;
  const route = await routeBrandEvent(db, brandId, 'qualifiedLead');
  if (!route.send) return false;
  const { sendLeadEvent } = await import('../facebook-conversions');
  const result = await sendLeadEvent({ phone: String(conversation.clientPhone), externalId: conversation.clientId ? String(conversation.clientId) : undefined }, route);
  return result.success;
}
