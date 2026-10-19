import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { getBrandRegistry } from '../../brands/server';
import { brandAttributesSchema, defaultBrandAttributes, type BrandAttributes } from '../attributes';
import { ApiError } from './common';
import { brandAccess } from './brand-common';
import { invalidateBrandAiContext } from '@/lib/brands/brand-ai-cache';
const ref = (brand: string) => getAdminDb().collection('brand_attributes').doc(brand);
/** Internal read (callers check brand access). A brand that never saved one gets the colour/size default. */
export async function loadBrandAttributes(brand: string): Promise<BrandAttributes> {
  const data = (await ref(brand).get()).data();
  if (!data) return defaultBrandAttributes();
  const parsed = brandAttributesSchema.safeParse(data);
  if (!parsed.success) {
    // Fail loudly: silently falling back to colour/size would mis-key stock for a brand with its own template.
    console.error('[brand_attributes] invalid template', brand, parsed.error.issues);
    throw new ApiError('قالب خصائص البراند تالف، راجع صفحة الكتالوج', 500);
  }
  return parsed.data;
}
export async function saveBrandAttributes(brand: string, raw: unknown, op: Operator) {
  await brandAccess(brand, op, 'catalog.manage');
  if ((await getBrandRegistry()).find(b => b.id === brand)?.kind !== 'product') throw new ApiError('الخصائص لبراندات المنتجات بس');
  const input = brandAttributesSchema.parse(raw);
  const db = getAdminDb();
  const result = await db.runTransaction(async tx => {
    const stored = (await tx.get(ref(brand))).data();
    const current = stored ? brandAttributesSchema.parse(stored) : defaultBrandAttributes();
    if (input.version !== current.version) throw new ApiError('الخصائص اتغيرت من مكان تاني، أعد تحميل الصفحة', 409);
    // Stock document ids and stored item values are keyed by property id and read by role.
    for (const old of current.attributes) {
      const next = input.attributes.find(a => a.id === old.id);
      if (!next) throw new ApiError(`«${old.label}» تتأرشف مش تتمسح`);
      if (next.role !== old.role) throw new ApiError(`مينفعش تغيّر دور «${old.label}» بعد ما اتعملت`);
    }
    for (const unit of current.units.filter(u => !input.units.some(n => n.id === u.id))) {
      const used = await tx.get(db.collection('brand_catalog').doc(brand).collection('items').where('unit', '==', unit.id).limit(1));
      if (!used.empty) throw new ApiError(`الوحدة «${unit.label}» مستخدمة في أصناف`);
    }
    const version = current.version + 1;
    // merge keeps the expiry cron's lastExpiryAlertYmd; every template field is a scalar or a whole array.
    tx.set(ref(brand), { ...input, version, updatedAt: Timestamp.now(), updatedBy: op.uid }, { merge: true });
    return { version };
  });
  invalidateBrandAiContext(brand);
  return result;
}
