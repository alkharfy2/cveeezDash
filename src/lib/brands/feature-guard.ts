import { NextResponse } from 'next/server';
import { getAdminDb } from '../firebase-admin';
import { getBrandRegistry } from './server';
import { resolveRegistryBrand, resolveChatFeatures } from './registry';
import { ownsConversation } from '../whatsapp/brand-access';
import type { Operator } from '../api-auth';

/**
 * The conversation the feature is used on: its data when the route already read it, or where to
 * read it. Only consulted when the brand itself is closed to the caller — a moderator keeps
 * working their own customers in a brand taken away from them (owner decision Oct-2026).
 */
export type GuardConversation = { data: Record<string, unknown> | undefined } | { collection: string; id: string };

export async function brandFeatureGuard(id: string, feature: string, transport: string, op: Operator, conversation?: GuardConversation) {
  const user = (await getAdminDb().collection('users').doc(op.uid).get()).data();
  const brand = resolveRegistryBrand(id, await getBrandRegistry());
  const allowed = (owns: boolean) => resolveChatFeatures(brand, transport, { ...user, role: op.role, uid: op.uid }, owns)[feature];
  if (allowed(false)) return null;
  if (conversation) {
    const conv = 'data' in conversation
      ? conversation.data
      : conversation.id && !conversation.id.includes('/')
        ? (await getAdminDb().collection(conversation.collection).doc(conversation.id).get()).data()
        : undefined;
    if (ownsConversation(op.uid, conv) && allowed(true)) return null;
  }
  return NextResponse.json({ error: 'الميزة مغلقة أو ليس لديك صلاحية للبراند' }, { status: 403 });
}
