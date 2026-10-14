import { getChannelById } from '../channel-config';
import { canAccessConversationBrand, conversationBrand } from '../whatsapp/brand-access';
import { canKeepOpen, canSeeConversation, type OwnableConversation } from '../whatsapp/ownership';
export interface Viewer { uid: string; role: string; allowedBrands?: string[]; access?: object }
export interface AccessDb { collection(name: string): { doc(id: string): { get(): Promise<{ exists: boolean; id: string; data(): any }> } } }
// keepOpen = the rule the inbox applies to the conversation already open on screen (coverage past 24h stays
// open); list-style visibility (other conversations of the customer) uses canSeeConversation.
export function isVisible(conv: any, op: Viewer, channel: string, keepOpen = false) {
  const viewer = { uid: op.uid, role: op.role };
  const c = { ...conv, channel } as OwnableConversation;
  return canAccessConversationBrand({ uid: op.uid, role: op.role, allowedBrands: op.allowedBrands ?? (op.access as { allowedBrands?: string[] } | undefined)?.allowedBrands }, conversationBrand(channel, conv.brandId), conv) && (keepOpen ? canKeepOpen(c, viewer) : canSeeConversation(c, viewer));
}
export async function loadVisibleConversation(db: AccessDb, op: Viewer, id: string, channel: string) {
  const collection = getChannelById(channel)?.conversationsCollection;
  if (!collection) return { status: 404 as const };
  const snap = await db.collection(collection).doc(id).get();
  if (!snap.exists) return { status: 404 as const };
  const conv = { ...snap.data(), id: snap.id, channel };
  if (!isVisible(conv, op, channel, true)) return { status: 403 as const };
  return { conv, collection };
}
