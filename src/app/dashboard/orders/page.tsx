'use client';
import Link from 'next/link';
import { PageHeader, FilterBar, DataTable, StatusBadge, fmtMoney, fmtNumber, fmtDate, EmptyState } from '@/components/ds';
import { StateViews } from '@/components/ds';
import { Inbox } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { can } from '@/lib/access/capabilities';
import { Unauthorized } from '@/components/ds/unauthorized';
import { useUser } from '@/firebase';
import { resolveRegistryBrand } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { OrderFormDialog } from '@/components/orders/order-form-dialog';
import { OrderDetailSheet, statusLabels } from '@/components/orders/order-detail-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { groupOrdersByStatus } from './kanban-grouper';
type Row = {
  deposit?: number;
  items?: { name: string; qty: number }[];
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
  const [view, setView] = useState<'kanban' | 'table'>();
  const effectiveView = view ?? (brand && resolveRegistryBrand(brand, registry).kind === 'product' ? 'kanban' : 'table');
  const groups = useMemo(() => groupOrdersByStatus(rows), [rows]);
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
  return <main data-ds-redesign dir="rtl" className="min-w-0 p-4 md:p-6 space-y-5 text-text tabular-nums">
    <PageHeader title="الطلبات" actions={can(user, 'orders.create') && <Button onClick={() => setOpen(true)}>طلب جديد</Button>} />
    <div className="flex flex-wrap gap-3">{brands.map(b => <Link key={b} href={'/dashboard/brands/' + b}>لوحة {resolveRegistryBrand(b, registry).label}</Link>)}</div>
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
    <div className="flex gap-1 rounded-xl border border-border bg-surface p-1 w-fit" role="group" aria-label="طريقة عرض الطلبات">
      {(['kanban', 'table'] as const).map(mode => <Button key={mode} variant={effectiveView === mode ? 'default' : 'outline'} aria-pressed={effectiveView === mode} onClick={() => setView(mode)}>{mode === 'kanban' ? 'لوحة الطلبات' : 'جدول'}</Button>)}
    </div>
    <StateViews error={error} />
    {effectiveView === 'kanban' && <div aria-busy={busy}>
      {busy && <p role="status">جاري التحميل…</p>}
      <div className="flex max-w-full overflow-x-auto snap-x snap-mandatory gap-4 pb-4 items-start [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {Object.entries(groups).map(([label, orders], index) => <section key={label} className="w-[85vw] sm:w-80 shrink-0 snap-center flex flex-col max-h-[70vh]">
          <header className={'flex justify-between items-center border-t-4 pt-3 mb-3 ' + ['border-slate-300', 'border-blue-400', 'border-orange-400', 'border-green-400', 'border-yellow-400', 'border-red-400'][index % 6]}><h2 className="font-bold">{statusLabels[label] ?? label}</h2><span className="rounded-full bg-slate-100 dark:bg-slate-800 px-3 text-xs font-bold">{fmtNumber(orders.length)}</span></header>
          <div className="overflow-y-auto space-y-3 pb-4">
            {orders.map(row => <button key={row.id} onClick={() => setSelected(row.id)} className="w-full text-start rounded-xl border border-border bg-surface p-4 shadow-sm hover:border-primary focus-visible:ring-2 focus-visible:ring-primary">
              <div className="flex justify-between gap-2"><strong>{row.customer.name}</strong><bdi className="text-xs text-text-muted break-all">#{row.id}</bdi></div>
              <p className="text-sm text-text-muted"><bdi>{row.customer.phone}</bdi></p>
              <p className="my-3 text-sm text-text-muted">{row.items?.map(item => item.name + ' ×' + fmtNumber(item.qty)).join('، ') || 'تفاصيل الطلب'}</p>
              <div className="flex flex-wrap justify-between items-center gap-2 border-t border-border pt-3">
                <span className="flex items-center gap-2"><span title={row.closerName} className="rounded-full bg-primary/10 text-primary p-2 text-xs font-bold">{row.closerName?.split(' ').filter(Boolean).slice(0, 2).map(n => n[0]).join('') || '—'}</span><bdi className="text-xs text-text-muted">{fmtDate(row.createdAt)}</bdi></span>
                {row.deposit != null && row.deposit > 0 && <span className="rounded bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400 px-2 text-xs">عربون {fmtMoney(row.deposit)}</span>}
                <bdi className="font-bold">{fmtMoney(row.total)}</bdi>
              </div>
            </button>)}
            {!orders.length && <p className="p-4 text-sm text-text-muted">لا توجد طلبات</p>}
          </div>
        </section>)}
      </div>
    </div>}
    {effectiveView === 'table' && <DataTable loading={busy} rowKey={row => row.id} data={rows} mobileCardFallback={row => <button onClick={() => setSelected(row.id)} className="w-full rounded-2xl border border-border bg-surface p-4 text-start shadow-sm">
      <div className="flex justify-between gap-2"><strong>{row.customer.name}</strong><StatusBadge label={statusLabels[row.status] ?? row.status} variant={row.status === 'cancelled' ? 'danger' : row.status === 'delivered' ? 'success' : 'info'} /></div>
      <p><bdi>{row.customer.phone}</bdi></p><p className="text-sm text-text-muted">{resolveRegistryBrand(row.brandId, registry).label} · {row.closerName} · {fmtDate(row.createdAt)}</p>
      <div className="mt-3 flex flex-wrap justify-between gap-2"><bdi>الإجمالي: {fmtMoney(row.total)}</bdi><bdi>المحصّل: {fmtMoney(row.collected)}</bdi></div>
    </button>} emptyState={<EmptyState icon={Inbox} title="لا توجد طلبات" description="الطلبات المطابقة للفلاتر تظهر هنا." />} columns={[
      { header: 'العميل', cell: row => <>{row.customer.name}<p><bdi>{row.customer.phone}</bdi></p></> },
      { header: 'البراند', cell: row => resolveRegistryBrand(row.brandId, registry).label },
      { header: 'الحالة', cell: row => <StatusBadge label={statusLabels[row.status]} variant={row.status === 'cancelled' ? 'danger' : row.status === 'delivered' ? 'success' : 'info'} /> },
      { header: 'الإجمالي', cell: row => <bdi>{fmtMoney(row.total)}</bdi> },
      { header: 'المحصّل', cell: row => <bdi>{fmtMoney(row.collected)}</bdi> },
      { header: 'القافل', cell: row => row.closerName },
      { header: 'التاريخ', cell: row => fmtDate(row.createdAt) },
      { header: '', cell: row => <Button variant="outline" onClick={() => setSelected(row.id)}>تفاصيل</Button> },
    ]} />}
    {cursor && <Button disabled={busy} onClick={() => load(cursor)}>
      المزيد
    </Button>}
    <OrderFormDialog open={open} onOpenChange={setOpen} onSaved={() => void load()} />
    <OrderDetailSheet id={selected} onClose={() => setSelected(null)} onChanged={() => void load()} />
  </main>;
}
