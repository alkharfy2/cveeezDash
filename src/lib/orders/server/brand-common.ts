import type { Operator } from '@/lib/api-auth';
import { BRAND_FORMS } from '../brand-forms';
import { ApiError, assertBrand, brandUser } from './common';
export async function brandAccess(brand: string, op: Operator, write = false, loadUser: typeof brandUser = brandUser) {
  if (!Object.prototype.hasOwnProperty.call(BRAND_FORMS, brand)) throw new ApiError('براند غير صحيح');
  if (write && op.role !== 'admin') throw new ApiError('للمدير فقط', 403);
  assertBrand(await loadUser(op), brand);
}
