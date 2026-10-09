'use client';
import Link from 'next/link';
import { PageHeader, FilterBar, DataTable, StatusBadge, MoneyText, EmptyState } from '@/components/ds';
import { EmptyState as GridEmptyState, StateViews } from '@/components/ds';
import { Inbox as GridInbox } from 'lucide-react';
import { Inbox } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { can } from '@/lib/access/capabilities';
import { Unauthorized } from '@/components/ds/unauthorized';
import { useUser } from '@/firebase';
import { resolveRegistryBrand, activeBrands } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import type { OrderBrand } from '@/lib/orders/brand-forms';
import { OrderFormDialog } from '@/components/orders/order-form-dialog';
import { OrderDetailSheet, statusLabels } from '@/components/orders/order-detail-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
type Row = {
  id: string;
  brandId: string;
  status: string;
  customer: {
    name: string;
    phone: string;
  };
  total: number;
  collected: number;
  closerName: string;
  createdAt: string;
};
export default function OrdersPage() {
  const registry = useBrandRegistry();
  const { user } = useUser();
  const [rows, setRows] = useState<Row[]>([]);
  const [brand, setBrand] = useState('');
  const [status, setStatus] = useState('');
  const [cycle, setCycle] = useState('');
  const [mine, setMine] = useState(false);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [brands, setBrands] = useState<string[]>([]);
  useEffect(() => {
    if (user) {
      apiFetch('/api/orders/staff').then(r => r.json()).then(d => setBrands(d.historyBrands || d.brands || [])).catch(e => setError(e.message));
    }
  }, [
    user?.uid
  ]);
  const load = useCallback(async (next?: string) => {
    setBusy(true);
    setError('');
    try {
      const params = new URLSearchParams({
        brand,
        status,
        cycle,
        mine: mine ? '1' : '0'
      });
      if (next) {
        params.set('cursor', next);
      }
      const r = await apiFetch('/api/orders?' + params);
      const data = await r.json();
      if (!r.ok) {
        throw new Error(data.error);
      }
      setRows(list => next ? [
        ...list, ...data.orders
      ] : data.orders);
      setCursor(data.nextCursor);
    }
    catch (e) {
      setError((e as Error).message);
    }
    finally {
      setBusy(false);
    }
  }, [
    brand, status, cycle, mine
  ]);
  useEffect(() => {
    if (user) {
      void load();
    }
  }, [
    load, user?.uid
  ]);
  if (!can(user, 'orders.view')) return <Unauthorized />;
  return <main dir="rtl" className="p-6 space-y-5 text-text tabular-nums">
    <PageHeader title="الطلبات" actions={can(user, 'orders.create') && <Button onClick={() => setOpen(true)}>طلب جديد</Button>} />
    <div className="flex gap-3">{brands.map(b => <Link key={b} href={'/dashboard/brands/' + b}>لوحة {resolveRegistryBrand(b, registry).label}</Link>)}</div>
    <FilterBar>
      <label>
        البراند
        <select className="block rounded border border-border bg-surface p-2 text-text" value={brand} onChange={e => setBrand(e.target.value)}>
          <option value="">
            الكل
          </option>
          {brands.map(b => <option key={b} value={b}>
            {resolveRegistryBrand(b, registry).label}
          </option>)}
        </select>
      </label>
      <label>
        الحالة
        <select className="block rounded border border-border bg-surface p-2 text-text" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">
            الكل
          </option>
          {Object.entries(statusLabels).map(([s, label]) => <option key={s} value={s}>
            {label}
          </option>)}
        </select>
      </label>
      <label>
        الدورة
        <Input type="month" value={cycle} onChange={e => setCycle(e.target.value)} />
      </label>
      <label className="flex gap-2 items-center">
        <input type="checkbox" checked={mine} onChange={e => setMine(e.target.checked)} />
        طلباتي (قافل أو مساعد)
      </label>
    </FilterBar>
    <StateViews error={error} />
    <DataTable loading={busy} rowKey={row => row.id} data={rows} emptyState={<EmptyState icon={Inbox} title="لا توجد طلبات" description="الطلبات المطابقة للفلاتر تظهر هنا." />} columns={[
      { header: 'العميل', cell: row => <>{row.customer.name}<p><bdi>{row.customer.phone}</bdi></p></> },
      { header: 'البراند', cell: row => resolveRegistryBrand(row.brandId, registry).label },
      { header: 'الحالة', cell: row => <StatusBadge label={statusLabels[row.status]} variant={row.status === 'cancelled' ? 'danger' : row.status === 'completed' ? 'success' : 'info'} /> },
      { header: 'الإجمالي', cell: row => <MoneyText amount={row.total} /> },
      { header: 'المحصّل', cell: row => <MoneyText amount={row.collected} /> },
      { header: 'القافل', cell: row => row.closerName },
      { header: 'التاريخ', cell: row => new Date(row.createdAt).toLocaleDateString('ar-EG-u-nu-latn') },
      { header: '', cell: row => <Button variant="outline" onClick={() => setSelected(row.id)}>تفاصيل</Button> },
    ]} />
    {cursor && <Button disabled={busy} onClick={() => load(cursor)}>
      المزيد
    </Button>}
    <OrderFormDialog open={open} onOpenChange={setOpen} onSaved={() => void load()} />
    <OrderDetailSheet id={selected} onClose={() => setSelected(null)} onChanged={() => void load()} />
  </main>;
}
