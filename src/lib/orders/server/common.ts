import { orderCycleBounds } from '../logic';
import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { canAccessBrand, conversationBrand, ownsConversation } from '@/lib/whatsapp/brand-access';
import { getChannelById } from '@/lib/channel-config';
import { getBrandRegistry } from '@/lib/brands/server';
import type { Operator } from '@/lib/api-auth';
export class ApiError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}
export function apiError(e: unknown) {
  if (e instanceof ZodError) {
    return NextResponse.json({
      error: 'تحقق من الحقول: ' + e.issues.map(i => /[\u0600-\u06ff]/.test(i.message) ? i.message : 'أكمل البيانات المطلوبة بشكل صحيح').join('، ')
    }, {
      status: 400
    });
  }
  if (e instanceof ApiError) {
    return NextResponse.json({
      error: e.message
    }, {
      status: e.status
    });
  }
  if (e instanceof SyntaxError) {
    return NextResponse.json({
      error: 'طلب غير صحيح'
    }, {
      status: 400
    });
  }
  console.error('[phase7]', e);
  return NextResponse.json({
    error: 'تعذر حفظ أو تحميل البيانات'
  }, {
    status: 500
  });
}
export async function brandUser(op: Operator) {
  const user = (await getAdminDb().collection('users').doc(op.uid).get()).data() || {};
  return {
    ...user,
    role: op.role
  };
}
export function assertBrand(user: Parameters<typeof canAccessBrand>[0], brand: string) {
  if (!canAccessBrand(user, brand)) {
    throw new ApiError('ليس لديك صلاحية لهذا البراند', 403);
  }
}
/** The chat a sale is registered from («تسجيل بيع» inside a conversation). */
export interface ViaConversation { channel: string; id: string }
/** `?conversation=<channel>:<id>` → ViaConversation. */
export function parseVia(param: string | null | undefined): ViaConversation | undefined {
  const i = (param || '').indexOf(':');
  if (i <= 0) return undefined;
  const channel = param!.slice(0, i), id = param!.slice(i + 1);
  return id && !id.includes('/') && id.length <= 1500 ? { channel, id } : undefined;
}
/**
 * assertBrand + the owner exception (قرار المالك، أكتوبر 2026): لما براند يتشال من مودريتور،
 * بيفضل يبيع لعملائه اللي معاه فعلاً — بشرط إن الطلب جاي من **محادثته هو** في **نفس** البراند.
 */
export async function assertBrandVia(user: Parameters<typeof canAccessBrand>[0], brand: string, uid: string, via?: ViaConversation) {
  if (canAccessBrand(user, brand)) return;
  if (via) {
    const collection = getChannelById(via.channel)?.conversationsCollection;
    const conv = collection ? (await getAdminDb().collection(collection).doc(via.id).get()).data() : undefined;
    if (conv && ownsConversation(uid, conv) && conversationBrand(via.channel, conv.brandId, await getBrandRegistry()) === brand) return;
  }
  throw new ApiError('ليس لديك صلاحية لهذا البراند', 403);
}
export function validId(id: string) {
  if (typeof id !== 'string' || !id || id.includes('/') || id.length > 1500) {
    throw new ApiError('معرف غير صحيح');
  }
  return id;
}
export function cycleFilterBounds(cycle: string | null) {
  if (!cycle) {
    return null;
  }
  try {
    return orderCycleBounds(cycle);
  }
  catch {
    throw new ApiError('الدورة يجب أن تكون YYYY-MM ومن 2026-10 أو بعدها');
  }
}
// Page cursors keep the full Timestamp (seconds + nanoseconds): a millisecond ISO string would
// skip documents created in the same millisecond as the page boundary.
export function encodeCursor(at: Timestamp, id: string): string {
  return Buffer.from(JSON.stringify([at.seconds, at.nanoseconds, id])).toString('base64url');
}
export function decodeCursor(cursor: string): { at: Timestamp; id: string } {
  try {
    const [seconds, nanoseconds, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    return { at: new Timestamp(seconds, nanoseconds), id: validId(id) };
  }
  catch {
    throw new ApiError('مؤشر صفحة غير صحيح');
  }
}
export function serialize(value: unknown): any {
  if (value && typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function') {
    return value.toDate().toISOString();
  }
  if (Array.isArray(value)) {
    return value.map(serialize);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [
      k, serialize(v)
    ]));
  }
  return value;
}
export function clean<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}
