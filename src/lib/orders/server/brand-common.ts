import { can } from '@/lib/access/capabilities';
import type { Operator } from '@/lib/api-auth';
import { getBrandRegistry } from '../../brands/server';
import { ApiError, assertBrand, brandUser } from './common';
export async function brandAccess(brand: string, op: Operator, write: boolean | string = false, loadUser: typeof brandUser = brandUser) {
  if (!(await getBrandRegistry()).some(b => b.id === brand)) throw new ApiError('براند غير صحيح');
  if (write && (typeof write === 'string' ? !can(op.access ?? op, write) : op.role !== 'admin')) throw new ApiError('للمدير فقط', 403);
  assertBrand(await loadUser(op), brand);
}
