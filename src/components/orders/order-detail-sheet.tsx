'use client';
import { RefundPanel } from '@/components/payroll/refund-panel';
import { useEffect, useState } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { can } from '@/lib/access/capabilities';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { methods, transitions, canChangeStatus, type Kind } from '@/lib/orders/logic';
import { UploadField } from './order-form-dialog';
export const statusLabels: Record<string, string> = {
  ordered: 'اتطلب',
  confirmed: 'اتأكد',
  shipped: 'اتشحن',
  delivered: 'اتوصل',
  returned: 'مرتجع',
  cancelled: 'ملغي',
  active: 'نشط',
  refunded: 'مسترد'
};
type Detail = {
  id: string;
  kind: Kind;
  status: string;
  createdBy: string;
  closerUid: string;
  closerName: string;
  total: number;
  deposit: number;
  collected: number;
  collectedVerified: number;
  crossSell: boolean;
  crossSellManual?: {
    requested: boolean;
    approvedBy?: string;
  };
  customer: {
    name: string;
    phone: string;
  };
  service?: {
    email: string;
  };
  answersSnapshot: {
    label: string;
    value: string;
  }[];
  events: {
    id: string;
    type: string;
    from: string;
    to: string;
    by: string;
    at: string;
    reason?: string;
    amount?: number;
  }[];
  payments: {
    id: string;
    verified: boolean;
    amount: number;
    method: string;
    at: string;
    by: string;
    receiptUrl?: string;
    note?: string;
  }[];
};
export function OrderDetailSheet({ id, onClose, onChanged }: {
  id: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { user } = useUser();
  const [order, setOrder] = useState<Detail>();
  const [refundStatus, setRefundStatus] = useState<'returned' | 'refunded'>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState(0);
  const [method, setMethod] = useState<typeof methods[number]>('cash');
  const [receiptUrl, setReceipt] = useState<string>();
  const [note, setNote] = useState('');
  const [uploads, setUploads] = useState(0);
  const [secret, setSecret] = useState<{
    email: string;
    password: string;
  }>();
  async function load(target: string) {
    const r = await apiFetch('/api/orders/' + encodeURIComponent(target));
    const data = await r.json();
    if (!r.ok) {
      throw new Error(data.error);
    }
    return data as Detail;
  }
  useEffect(() => {
    setOrder(undefined);
    setRefundStatus(undefined);
    setSecret(undefined);
    setError('');
    setReason('');
    setAmount(0);
    setReceipt(undefined);
    setNote('');
    let current = true;
    if (id) {
      load(id).then(o => {
        if (current) {
          setOrder(o);
        }
      }).catch(e => {
        if (current) {
          setError(e.message);
        }
      });
    }
    return () => {
      current = false;
    };
  }, [
    id
  ]);
  async function change(action: Record<string, unknown>) {
    if (!id) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await apiFetch('/api/orders/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(action)
      });
      const data = await r.json();
      if (!r.ok) {
        throw new Error(data.error);
      }
      setOrder(await load(id));
      setAmount(0);
      setReceipt(undefined);
      setReason('');
      setNote('');
      onChanged();
    }
    catch (e) {
      setError((e as Error).message);
    }
    finally {
      setBusy(false);
    }
  }
  return <Sheet open={!!id} onOpenChange={v => {
    if (!v && !busy && !uploads) {
      onClose();
    }
  }}>
    <SheetContent dir="rtl" className="overflow-y-auto sm:max-w-xl">
      <SheetHeader>
        <SheetTitle>
          تفاصيل الطلب
        </SheetTitle>
      </SheetHeader>
      {error && <p role="alert" className="text-destructive">
        {error}
      </p>}
      {!order ? <p>
        جاري التحميل...
      </p> : <div className="space-y-5 py-4">
        <p>
          {order.customer.name}
          —
          {order.customer.phone}
        </p>
        <p>
          {statusLabels[order.status]}
          — القافل:
          {order.closerName}
        </p>
        <p>
          الإجمالي:
          {order.total}
          ج | الديبوزت:
          {order.deposit}
          ج | المحصّل:
          {order.collected}
          ج | المؤكد:
          {order.collectedVerified}
          ج
        </p>
        <p>
          بيع متبادل:
          {order.crossSell ? 'نعم' : 'لا'}
        </p>
        <dl>
          {order.answersSnapshot.map((a, n) => <div className="flex gap-2" key={n}>
            <dt className="font-semibold">
              {a.label}
              :
            </dt>
            <dd className="break-all">
              {a.value}
            </dd>
          </div>)}
        </dl>
        <div>
          <h3 className="font-bold">
            الحالة
          </h3>
          <Textarea
            aria-label="سبب تغيير الحالة"
            placeholder="سبب الإلغاء / المرتجع / الاسترداد"
            value={reason}
            onChange={e => setReason(e.target.value)} />
          <div className="flex flex-wrap gap-2 mt-2">
            {(transitions[order.kind][order.status] || []).filter(to => canChangeStatus(order.kind, order.status, to, {
              admin: can(user, 'orders.manageStatus'),
              creator: user?.uid === order.createdBy,
              closer: user?.uid === order.closerUid
            })).map(to => <Button
              key={to}
              disabled={busy || ([
                'cancelled', 'returned', 'refunded'
              ].includes(to) && !reason.trim())}
              onClick={() => {
                if (to === 'returned' || to === 'refunded') setRefundStatus(to);
                else void change({ action: 'status', to, reason });
              }}>
              {statusLabels[to]}
            </Button>)}
          </div>
        </div>
        <RefundPanel targetId={order.id} targetType="order" verified={order.collectedVerified} status={refundStatus} onRecorded={() => { setRefundStatus(undefined); void load(order.id).then(setOrder).catch(e => setError(e.message)); onChanged(); }} />
        {can(user, 'orders.approve') && order.crossSellManual?.requested && !order.crossSellManual.approvedBy && <Button disabled={busy} onClick={() => change({
          action: 'approve-cross-sell'
        })}>
          اعتماد البيع المتبادل
        </Button>}
        <div>
          <h3 className="font-bold">
            الدفعات
          </h3>
          {order.payments.map((p, n) => <div key={n} className="border rounded p-2 my-2">
            <p>
              {p.amount}
              ج —
              {p.method}
              —
              {new Date(p.at).toLocaleString('ar-EG-u-nu-latn')}
            </p>
            <p>
              سجلها:
              {p.by}
              {p.note}
            </p>
            {!p.verified && <p>
              مستني تأكيد
            </p>}
            {!p.verified && can(user, 'payments.verify') && <Button disabled={busy} onClick={() => change({
              action: 'verify-payment',
              paymentId: p.id
            })}>
              تأكيد
            </Button>}
            {p.receiptUrl && <a className="underline" href={p.receiptUrl} target="_blank" rel="noreferrer">
              الإيصال
            </a>}
          </div>)}
          {(can(user, 'orders.manageStatus') || user?.uid === order.closerUid) && <div className="space-y-2">
            <label>
              دفعة جديدة
              <Input type="number" value={amount} onChange={e => setAmount(Number(e.target.value))} />
            </label>
            <label>
              طريقة الدفع
              <select className="block border rounded p-2" value={method} onChange={e => setMethod(e.target.value as typeof method)}>
                {methods.map(m => <option key={m}>
                  {m}
                </option>)}
              </select>
            </label>
            <UploadField
              label="إيصال"
              value={receiptUrl}
              onChange={setReceipt}
              onBusy={v => setUploads(n => n + (v ? 1 : -1))}
              onError={setError} />
            <Textarea aria-label="ملاحظة الدفع" value={note} onChange={e => setNote(e.target.value)} />
            <Button
              disabled={busy || uploads > 0 || amount <= 0}
              onClick={() => change({
                action: 'payment',
                amount,
                method,
                receiptUrl,
                note
              })}>
              سجّل الدفع
            </Button>
          </div>}
        </div>
        {order.service && (can(user, 'orders.manageStatus') || user?.uid === order.createdBy) && <div>
          <Button
            disabled={busy}
            variant="outline"
            onClick={async () => {
              if (secret) {
                setSecret(undefined);
                return;
              }
              setBusy(true);
              setError('');
              try {
                const r = await apiFetch('/api/orders/' + id + '/credentials', {
                  cache: 'no-store'
                });
                const data = await r.json();
                if (!r.ok) {
                  throw new Error(data.error);
                }
                setSecret(data);
              }
              catch (e) {
                setError((e as Error).message);
              }
              finally {
                setBusy(false);
              }
            }}>
            {secret ? 'إخفاء بيانات الدخول' : 'عرض بيانات الدخول (يُسجّل في التدقيق)'}
          </Button>
          {secret && <div dir="ltr" className="break-all border p-3">
            <p>
              {secret.email}
            </p>
            <p>
              {secret.password}
            </p>
          </div>}
        </div>}
        <div>
          <h3 className="font-bold">
            سجل الأحداث
          </h3>
          <ol>
            {order.events.map(e => <li key={e.id} className="border-s-2 ps-3 py-2">
              <p>
                {e.type}
                —
                {statusLabels[e.from] || e.from}
                ←
                {statusLabels[e.to] || e.to}
              </p>
              <p>
                {new Date(e.at).toLocaleString('ar-EG-u-nu-latn')}
                —
                {e.by}
              </p>
              {e.reason && <p>
                {e.reason}
              </p>}
              {e.amount !== undefined && <p>
                {e.amount}
                ج
              </p>}
            </li>)}
          </ol>
        </div>
      </div>}
    </SheetContent>
  </Sheet>;
}
