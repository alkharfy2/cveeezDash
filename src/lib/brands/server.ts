import { getAdminDb } from '../firebase-admin';
import { createRegistryCache } from './registry';
const cache = createRegistryCache(async () => (await getAdminDb().collection('gateway_brands').limit(500).get()).docs.map(d => ({ id: d.id, data: d.data() })));
export const getBrandRegistry = () => cache.get();
export const invalidateBrandRegistry = () => cache.invalidate();
export async function requireActiveBrand(id: string) {
  const brand = (await getBrandRegistry()).find(b => b.id === id);
  if (!brand || brand.status === 'stopped') throw new Error('البراند غير موجود أو موقوف');
  return brand;
}
