'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, DataTable, StatusBadge, EmptyState, StateViews } from '@/components/ds';
import { Inbox } from 'lucide-react';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import type { Brand } from '@/lib/brands/registry';

type Channel = { type: string; id: string; label: string };
export default function BrandsPage() {
  const { user } = useUser();
  const [brands, setBrands] = useState<Brand[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    if (user?.role !== 'admin') return;
    let active = true;
    apiFetch('/api/brands').then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error); if (active) { setBrands(d.brands); setChannels(d.channels); } }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user?.uid, user?.role]);
  const base = (b: Brand) => '/dashboard/brands/' + encodeURIComponent(b.id);
  const name = (b: Brand) => <Link className="inline-flex items-center gap-2 break-words text-primary" href={base(b)}><span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: b.color }} />{b.label}</Link>;
  const status = (b: Brand) => <StatusBadge label={b.status === 'stopped' ? 'موقوف' : 'نشط'} variant={b.status === 'stopped' ? 'warning' : 'success'} />;
  const channelLabels = (b: Brand) => b.channels.map(c => channels.find(n => n.type === c.type && n.id === c.id)?.label || c.id).join('، ') || 'مفيش قنوات';
  const settings = (b: Brand) => <Link className="text-primary underline" href={base(b) + '/settings'}>الإعدادات</Link>;
  if (user?.role !== 'admin') return <Unauthorized />;
  return <main dir="rtl" className="space-y-5 p-4 text-start text-text sm:p-6">
    <PageHeader title="البراندات" actions={<Button asChild><Link href="/dashboard/brands/new">إضافة براند</Link></Button>} />
    <StateViews error={error} />
    <DataTable loading={loading} emptyState={<EmptyState icon={Inbox} title="مفيش براندات" description="ضيف براند وابدأ إعداده." />} data={brands} rowKey={b => b.id} columns={[
      { header: 'البراند', cell: name }, { header: 'النوع', cell: b => b.kind === 'product' ? 'منتج' : 'خدمة' },
      { header: 'الحالة', cell: status }, { header: 'القنوات', cell: channelLabels }, { header: 'إجراءات', cell: settings },
    ]} mobileCardFallback={b => <div className="space-y-3 rounded-xl border border-border bg-surface p-4"><div className="flex flex-wrap items-center justify-between gap-2">{name(b)}{status(b)}</div><p className="text-sm">{b.kind === 'product' ? 'منتج' : 'خدمة'}</p><p className="break-words text-sm text-text-muted">{channelLabels(b)}</p>{settings(b)}</div>} />
  </main>;
}
