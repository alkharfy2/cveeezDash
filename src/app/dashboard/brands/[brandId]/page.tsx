'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, StatCard, Section, DataTable, MoneyText } from '@/components/ds';
import { EmptyState as GridEmptyState, StateViews } from '@/components/ds';
import { Inbox as GridInbox } from 'lucide-react';
import { resolveRegistryBrand, activeBrands } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import type { OrderBrand } from '@/lib/orders/brand-forms';
import type { aggregateDashboard } from '@/lib/orders/dashboard';
type Metrics = ReturnType<typeof aggregateDashboard>;
type Dashboard = { current: Metrics; previous: Metrics; lowStock: { id: string; itemId: string; color: string; size: string; qty: number }[] };
export default function BrandPage() {
  const registry = useBrandRegistry();
  const { brandId } = useParams<{ brandId: string }>();
  const { user } = useUser();
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!user) return;
    let active = true;
    setData(null); setError('');
    apiFetch('/api/brands/' + encodeURIComponent(brandId) + '/dashboard').then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error); if (active) setData(d); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [brandId, user?.uid]);
  return <main dir="rtl" className="p-6 space-y-5 text-text">
    <PageHeader title={'لوحة ' + (resolveRegistryBrand(brandId as OrderBrand, registry)?.label || brandId)} actions={<Link href="/dashboard/kpi/statement">كشف المستحقات</Link>} />
    <StateViews error={error} />
    <StateViews loading={!data && !error} />
    {data && <>
      {(['current','previous'] as const).map((period,n) => <Section key={period} title={n === 0 ? 'هذا الشهر' : 'الشهر الماضي'}><div className="grid gap-3 sm:grid-cols-4">
        <StatCard label="الطلبات" value={data[period].orders} /><StatCard label="التحصيل المؤكد بتاريخ التأكيد" value={data[period].collected} />
        <StatCard label="المرتجعات" value={data[period].returns} /><StatCard label="الديبوزت المطلوب" value={data[period].deposits} />
      </div></Section>)}
      <Section title="مبيعات الموظفين هذا الشهر"><DataTable loading={false} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} data={data.current.moderators} rowKey={r => r.uid} columns={[
        { header: 'الموظف', cell: r => r.name }, { header: 'الطلبات', cell: r => r.orders }, { header: 'قيمة المبيعات', cell: r => <MoneyText amount={r.value} /> }, { header: 'المحصّل المؤكد لطلبات الشهر', cell: r => <MoneyText amount={r.collected} /> }
      ]} /></Section>
      <Section title="الأصناف الأكثر مبيعاً"><DataTable loading={false} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} data={data.current.items} rowKey={r => r.id} columns={[
        { header: 'الصنف', cell: r => r.name }, { header: 'الكمية', cell: r => r.qty }, { header: 'القيمة', cell: r => <MoneyText amount={r.value} /> }
      ]} /></Section>
      <Section title="المخزون المنخفض"><DataTable loading={false} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} data={data.lowStock} rowKey={r => r.id} columns={[
        { header: 'الصنف', cell: r => r.itemId }, { header: 'اللون', cell: r => r.color }, { header: 'المقاس', cell: r => r.size }, { header: 'الكمية', cell: r => r.qty }
      ]} /></Section>
    </>}
  </main>;
}
