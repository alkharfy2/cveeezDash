import { NextResponse } from 'next/server';
import { getAdminDb } from '../firebase-admin';
import { getBrandRegistry } from './server';
import { resolveRegistryBrand, resolveChatFeatures } from './registry';
import type { Operator } from '../api-auth';
export async function brandFeatureGuard(id: string, feature: string, transport: string, op: Operator) {
  const user = (await getAdminDb().collection('users').doc(op.uid).get()).data();
  const brand = resolveRegistryBrand(id, await getBrandRegistry());
  if (!resolveChatFeatures(brand, transport, { ...user, role: op.role, uid: op.uid })[feature]) {
    return NextResponse.json({ error: 'الميزة مغلقة أو ليس لديك صلاحية للبراند' }, { status: 403 });
  }
  return null;
}
