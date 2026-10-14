import { can } from '@/lib/access/capabilities';
import type { Operator } from '@/lib/api-auth';
import { getBrandRegistry } from '../../brands/server';
import { ApiError, assertBrandVia, brandUser, type ViaConversation } from './common';
/** `via` = the chat a sale is registered from (read-only access only — never for writes). */
export async function brandAccess(brand: string, op: Operator, write: boolean | string = false, loadUser: typeof brandUser = brandUser, via?: ViaConversation) {
  if (!(await getBrandRegistry()).some(b => b.id === brand)) throw new ApiError('براند غير صحيح');
  if (write && (typeof write === 'string' ? !can(op.access ?? op, write) : op.role !== 'admin')) throw new ApiError('للمدير فقط', 403);
  await assertBrandVia(await loadUser(op), brand, op.uid, write ? undefined : via);
}
