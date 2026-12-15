import type { DocumentData } from 'firebase-admin/firestore';
import { can } from '@/lib/access/capabilities';
import type { Operator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { canSeeConversation } from '@/lib/whatsapp/ownership';
import { canAccessConversationBrand } from '@/lib/whatsapp/brand-access';
import { GatewayActionError } from '@/lib/sanad/gateway/actions';

export async function sanadConversationAccess(op: Operator, conversationId: unknown) {
  if (!can(op.access ?? op, 'inbox.view')) throw new GatewayActionError('forbidden', 403);
  if (typeof conversationId !== 'string' || !conversationId || conversationId.includes('/') || conversationId.length > 512) {
    throw new GatewayActionError('invalid_conversation_id', 400);
  }
  const db = getAdminDb();
  const snap = await db.collection('gateway_conversations').doc(conversationId).get();
  if (!snap.exists) throw new GatewayActionError('conversation_not_found', 404);
  const userSnap = await db.collection('users').doc(op.uid).get();
  const allowedBrands = userSnap.data()?.allowedBrands as string[] | undefined;
  const authorize = (conv: DocumentData) => {
    if (!canSeeConversation({ ...conv, channel: 'gateway' }, op)) throw new GatewayActionError('forbidden', 403);
    if (!canAccessConversationBrand({ uid: op.uid, role: op.role, allowedBrands }, conv.brandId || 'unknown', conv)) {
      throw new GatewayActionError('forbidden_brand', 403);
    }
  };
  authorize(snap.data()!);
  return { db, conversationId, conversation: snap.data()!, authorize };
}
