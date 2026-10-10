'use client';
import { useEffect, useState } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { useBrandRegistryState } from '@/lib/brands/use-brand-registry';
import { UnifiedCatalog } from '@/components/orders/unified-catalog';
import { PageHeader, FilterBar } from '@/components/ds';

export default function CatalogPage() {
  const { user, loading } = useUser();
  const router = useRouter();
  const { brands } = useBrandRegistryState();
  const [scope, setScope] = useState(() => typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('brand') || '');
  useEffect(() => {
    // Preserve this route's existing admin-only client audience.
    if (!loading && (!user || user.role !== 'admin')) router.push('/dashboard');
  }, [user, loading, router]);
  useEffect(() => { if (!scope && brands.length) setScope(brands[0].id); }, [brands, scope]);
  if (loading || user?.role !== 'admin') return null;
  return <main dir="rtl" className="p-6 space-y-5 text-text">
    <PageHeader title="الكتالوج الموحّد" />
    <FilterBar><label>البراند<select className="block border border-border bg-surface p-2" value={scope} onChange={e => setScope(e.target.value)}>{brands.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label></FilterBar>
    {scope && <UnifiedCatalog key={scope} brand={scope} />}
  </main>;
}
