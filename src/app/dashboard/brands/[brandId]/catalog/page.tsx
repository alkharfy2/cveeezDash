'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { brandTracksStock, resolveRegistryBrand } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { Section } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { UnifiedCatalog } from '@/components/orders/unified-catalog';
import { InventoryPanel } from '@/components/orders/inventory-panel';

export default function BrandCatalogPage() {
  const { brandId } = useParams<{ brandId: string }>(); const { user } = useUser();
  const brand = resolveRegistryBrand(brandId, useBrandRegistry());
  if (!can(user, 'catalog.manage')) return <Unauthorized />;
  return <div className="space-y-5">
    <Section title="الكتالوج"><UnifiedCatalog key={brandId} brand={brandId} /></Section>
    {brandTracksStock(brand) ? <Section title="المخزون"><InventoryPanel key={brandId} brand={brandId} /></Section> : <p className="text-sm text-text-muted">{brand.kind === 'product' ? <>البراند ده مش بيعدّ مخزون — تقدر تشغّله من <Link className="text-primary underline" href={'/dashboard/brands/' + encodeURIComponent(brandId) + '/settings'}>الأساسيات</Link></> : 'براند خدمات — مفيش مخزون'}</p>}
    <Section title="أسئلة الطلب"><Link className="text-primary underline" href={'/dashboard/brands/forms?brand=' + encodeURIComponent(brandId)}>افتح أسئلة الطلب</Link></Section>
  </div>;
}
