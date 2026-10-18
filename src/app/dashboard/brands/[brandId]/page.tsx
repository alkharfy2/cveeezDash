'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { StatCard, Section, DataTable, MoneyText, fmtNumber } from '@/components/ds';
import { EmptyState as GridEmptyState, StateViews } from '@/components/ds';
import { Inbox as GridInbox } from 'lucide-react';
import { resolveRegistryBrand, brandTracksStock } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { BrandSetupChecklist } from '@/components/brands/brand-setup-checklist';
import type { aggregateDashboard, aggregateServiceMix } from '@/lib/orders/dashboard';
import { optionsText } from '@/lib/orders/attributes';
import { AdsPerformanceSection } from '@/components/brands/ads-performance-section';
type Metrics = ReturnType<typeof aggregateDashboard>;
type Mix = ReturnType<typeof aggregateServiceMix>;
type Dashboard = { current: Metrics; previous: Metrics; lowStock: { id: string; itemId: string; itemName?: string; options?: { label: string; value: string }[]; unit?: string; color?: string; size?: string; qty: number }[]; services?: { current: Mix; previous: Mix; incomplete: boolean } | null };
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
  return <div className="space-y-5">
    <Link className="inline-block text-sm text-primary underline" href="/dashboard/kpi/statement">كشف المستحقات</Link>
    {user?.role === 'admin' && <BrandSetupChecklist brandId={brandId} />}
    {user?.role === 'admin' && <AdsPerformanceSection brandId={brandId} />}
    <StateViews error={error} />
    <StateViews loading={!data && !error} />
    {data && <>
      {data.services && <Section title="الخدمات الأكثر مبيعاً هذا الشهر (المهام)">
        <p className="mb-2 text-sm text-text-muted">كل باقة اتباعت بخدماتها ولغتها، من غير الملغي. المدفوع = المحصّل لحد دلوقتي بتاريخ إنشاء المهمة. «الشهر اللي فات» شهر كامل.{data.services.incomplete && ' الشهرين فيهم أكتر من 3000 مهمة، فالأرقام دي جزئية.'}</p>
        <DataTable loading={false} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد مهام هذا الشهر" description="الباقات المتباعة تظهر هنا." />} data={data.services.current} rowKey={r => r.id} columns={[
          { header: 'الباقة', cell: r => r.name },
          { header: 'العدد', cell: r => fmtNumber(r.count) },
          { header: 'الشهر اللي فات', cell: r => fmtNumber(data.services!.previous.find(p => p.id === r.id)?.count ?? 0) },
          { header: 'المدفوع', cell: r => <MoneyText amount={r.paid} /> },
          { header: 'متوسط المدفوع', cell: r => <MoneyText amount={Math.round(r.paid / r.count)} /> },
        ]} />
      </Section>}
      {(['current','previous'] as const).map((period,n) => <Section key={period} title={(data.services ? 'طلبات الفورم الجديد — ' : '') + (n === 0 ? 'هذا الشهر' : 'الشهر الماضي')}><div className="grid gap-3 sm:grid-cols-4">
        <StatCard label="الطلبات" value={data[period].orders} /><StatCard label="التحصيل المؤكد بتاريخ التأكيد" value={data[period].collected} />
        <StatCard label="المرتجعات" value={data[period].returns} /><StatCard label="الديبوزت المطلوب" value={data[period].deposits} />
      </div></Section>)}
      <Section title={data.services ? 'مبيعات الموظفين من طلبات الفورم هذا الشهر' : 'مبيعات الموظفين هذا الشهر'}><DataTable loading={false} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} data={data.current.moderators} rowKey={r => r.uid} columns={[
        { header: 'الموظف', cell: r => r.name }, { header: 'الطلبات', cell: r => r.orders }, { header: 'قيمة المبيعات', cell: r => <MoneyText amount={r.value} /> }, { header: 'المحصّل المؤكد لطلبات الشهر', cell: r => <MoneyText amount={r.collected} /> }
      ]} /></Section>
      <Section title="الأصناف الأكثر مبيعاً"><DataTable loading={false} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} data={data.current.items} rowKey={r => r.id} columns={[
        { header: 'الصنف', cell: r => r.name }, { header: 'الكمية', cell: r => r.qty }, { header: 'القيمة', cell: r => <MoneyText amount={r.value} /> }
      ]} /></Section>
      {brandTracksStock(resolveRegistryBrand(brandId, registry)) && <Section title="المخزون المنخفض"><DataTable loading={false} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} data={data.lowStock} rowKey={r => r.id} columns={[
        { header: 'الصنف', cell: r => r.itemName || r.itemId }, { header: 'المواصفات', cell: r => optionsText(r.options) || [r.color, r.size].filter(Boolean).join(' / ') || '—' }, { header: 'الكمية', cell: r => r.unit ? r.qty + ' ' + r.unit : r.qty }
      ]} /></Section>}
    </>}
  </div>;
}
