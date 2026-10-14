import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { type Transaction, type DocumentReference, Timestamp } from 'firebase-admin/firestore';
import { brandFormSchema, nextFormVersion, type BrandForm } from '../forms';
import { ApiError, serialize, type ViaConversation } from './common';
import { brandAccess } from './brand-common';
export async function getBrandForm(brand: string, op: Operator, version?: number, via?: ViaConversation) {
  await brandAccess(brand, op, false, undefined, via);
  const ref = getAdminDb().collection('brand_forms').doc(brand);
  return serialize((await (version ? ref.collection('versions').doc(String(version)) : ref).get()).data() || null);
}
export async function saveBrandForm(brand: string, raw: unknown, op: Operator) {
  await brandAccess(brand, op, true);
  const input = brandFormSchema.parse(raw);
  const ref = getAdminDb().collection('brand_forms').doc(brand);
  return getAdminDb().runTransaction(tx => writeFormVersion(tx, ref, input, op.uid, Timestamp.now()));
}
export async function writeFormVersion(tx: Transaction, ref: DocumentReference, input: BrandForm, uid: string, at: Timestamp) {
  const current = (await tx.get(ref)).data() as BrandForm | undefined;
  if (current && input.version !== current.version) throw new ApiError('الفورم تغير، أعد تحميل الصفحة', 409);
  const version = nextFormVersion(current);
  if (current) tx.set(ref.collection('versions').doc(String(current.version)), current);
  tx.set(ref, { ...input, version, updatedAt: at, updatedBy: uid });
  return { version };
}
