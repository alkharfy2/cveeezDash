'use client';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { useUser } from '@/firebase';
import { BRAND_FORMS } from '@/lib/orders/brand-forms';
import { OrderFormDialog } from '@/components/orders/order-form-dialog';
import { OrderDetailSheet, statusLabels } from '@/components/orders/order-detail-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
type Row = {
  id: string;
  brandId: keyof typeof BRAND_FORMS;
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
      apiFetch('/api/orders/staff').then(r => r.json()).then(d => setBrands(d.brands || [])).catch(e => setError(e.message));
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
  return <main dir="rtl" className="p-6 space-y-5">
    <div className="flex justify-between">
      <h1 className="text-2xl font-bold">
        الطلبات
      </h1>
      <Button onClick={() => setOpen(true)}>
        طلب جديد
      </Button>
    </div>
    <div className="flex flex-wrap gap-4">
      <label>
        البراند
        <select className="block border p-2 rounded" value={brand} onChange={e => setBrand(e.target.value)}>
          <option value="">
            الكل
          </option>
          {brands.map(b => <option key={b} value={b}>
            {BRAND_FORMS[b as keyof typeof BRAND_FORMS].label}
          </option>)}
        </select>
      </label>
      <label>
        الحالة
        <select className="block border p-2 rounded" value={status} onChange={e => setStatus(e.target.value)}>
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
    </div>
    {error && <p role="alert" className="text-destructive">
      {error}
    </p>}
    {busy && <p>
      جاري التحميل...
    </p>}
    <div className="overflow-x-auto">
      <table className="w-full text-right">
        <thead>
          <tr>
            {[
              'العميل', 'البراند', 'الحالة', 'الإجمالي', 'المحصّل', 'القافل', 'التاريخ', ''
            ].map((h, n) => <th className="p-2" key={n}>
              {h}
            </th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => <tr className="border-b" key={row.id}>
            <td className="p-2">
              {row.customer.name}
              <p>
                {row.customer.phone}
              </p>
            </td>
            <td>
              {BRAND_FORMS[row.brandId].label}
            </td>
            <td>
              {statusLabels[row.status]}
            </td>
            <td>
              {row.total}
            </td>
            <td>
              {row.collected}
            </td>
            <td>
              {row.closerName}
            </td>
            <td>
              {new Date(row.createdAt).toLocaleDateString('ar-EG')}
            </td>
            <td>
              <Button variant="outline" onClick={() => setSelected(row.id)}>
                تفاصيل
              </Button>
            </td>
          </tr>)}
        </tbody>
      </table>
    </div>
    {!busy && !rows.length && <p>
      لا توجد طلبات
    </p>}
    {cursor && <Button disabled={busy} onClick={() => load(cursor)}>
      المزيد
    </Button>}
    <OrderFormDialog open={open} onOpenChange={setOpen} onSaved={() => void load()} />
    <OrderDetailSheet id={selected} onClose={() => setSelected(null)} onChanged={() => void load()} />
  </main>;
}
