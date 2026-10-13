'use client';
import Link from 'next/link';
import { RefundPanel } from '@/components/payroll/refund-panel';
import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, FileText, ImageOff, MessageCircle, Plus } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { MoneyText, StatusBadge } from '@/components/ds';
import { FilePreviewModal } from '@/components/tasks/FilePreviewModal';
import { can } from '@/lib/access/capabilities';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { resolveRegistryBrand } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { methods, methodLabels, transitions, canChangeStatus, type Kind } from '@/lib/orders/logic';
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
const eventLabels: Record<string, string> = {
  created: 'اتعمل الطلب',
  status: 'تغيير الحالة',
  payment: 'دفعة جديدة',
  'verify-payment': 'تأكيد دفعة',
  'approve-cross-sell': 'اعتماد البيع المتبادل'
};
const statusVariant = (s: string) => [
  'cancelled', 'returned', 'refunded'
].includes(s) ? 'danger' as const : [
  'delivered', 'active'
].includes(s) ? 'success' as const : s === 'ordered' ? 'warning' as const : 'info' as const;
const dateTime = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' });
const fmtAt = (value?: string) => {
  const d = new Date(value ?? '');
  return Number.isNaN(d.getTime()) ? '—' : dateTime.format(d);
};
const isPdf = (url: string) => /\.pdf(?:[?#]|$)/i.test(url);
type Closure = {
  by?: string;
  at?: string;
  reason?: string;
};
type Detail = {
  id: string;
  brandId: string;
  kind: Kind;
  status: string;
  createdBy: string;
  createdAt?: string;
  closerUid: string;
  closerName: string;
  subtotal?: number;
  shippingFee?: number;
  discount?: number;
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
    whatsapp?: string;
    governorate?: string;
    city?: string;
    address?: string;
    landmark?: string;
  };
  items?: {
    name: string;
    options?: { label: string; value: string }[];
    unit?: string;
    color?: string;
    size?: string;
    qty: number;
    unitPrice: number;
    imageUrl?: string;
  }[];
  service?: {
    packageName?: string;
    email: string;
    startDate?: string;
    subscriptionImageUrl?: string;
  };
  conversation?: {
    id: string;
    channel: string;
  };
  assistUids?: string[];
  notes?: string;
  customAnswers?: Record<string, string>;
  cancelled?: Closure;
  returned?: Closure;
  refunded?: Closure;
  names?: Record<string, string>;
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
    verifiedBy?: string;
    receiptUrl?: string;
    note?: string;
  }[];
};
type Attachment = {
  url: string;
  name: string;
  type: 'image' | 'pdf';
};
function Block({ title, action, children }: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return <section className="space-y-3 rounded-xl border border-border bg-surface p-4 text-text">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">{title}</h3>
      {action}
    </div>
    {children}
  </section>;
}
function Field({ label, children, wide }: {
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return <div className={cn('min-w-0', wide && 'sm:col-span-2')}>
    <dt className="text-xs text-text-muted">{label}</dt>
    <dd className="mt-0.5 break-words font-medium">{children}</dd>
  </div>;
}
function Thumb({ url, label, onOpen, className }: {
  url: string;
  label: string;
  onOpen: () => void;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  return <button
    type="button"
    title={label}
    aria-label={'عرض ' + label}
    onClick={() => broken ? window.open(url, '_blank', 'noopener') : onOpen()}
    className={cn('group relative min-h-0 shrink-0 overflow-hidden rounded-lg border border-border bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary', className)}>
    {isPdf(url) || broken ? <span className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-text-muted">
      {broken ? <ImageOff className="h-6 w-6" aria-hidden="true" /> : <FileText className="h-6 w-6" aria-hidden="true" />}
      <span className="text-xs">{broken ? 'فتح الملف' : 'PDF'}</span>
    </span> : <img src={url} alt={label} loading="lazy" onError={() => setBroken(true)} className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105" />}
  </button>;
}
function NoImage({ label, className }: {
  label: string;
  className?: string;
}) {
  return <span className={cn('flex shrink-0 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border text-text-muted', className)}>
    <ImageOff className="h-5 w-5" aria-hidden="true" />
    <span className="text-[11px]">{label}</span>
  </span>;
}
function CopyButton({ text, label }: {
  text: string;
  label: string;
}) {
  const [done, setDone] = useState(false);
  return <Button
    type="button"
    variant="ghost"
    size="sm"
    className="h-8 min-h-0 gap-1 px-2 text-xs"
    onClick={() => {
      void navigator.clipboard?.writeText(text).then(() => {
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }).catch(() => undefined);
    }}>
    {done ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
    {done ? 'اتنسخ' : label}
  </Button>;
}
export function OrderDetailSheet({ id, onClose, onChanged }: {
  id: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { user } = useUser();
  const registry = useBrandRegistry();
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
  const [preview, setPreview] = useState<number | null>(null);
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
    setPreview(null);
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
  const nameOf = (uid?: string) => !uid ? '—' : order?.names?.[uid] || (uid === order?.closerUid ? order.closerName : uid.slice(0, 6) + '…');
  // Every image on the order in one gallery, so the preview's arrows walk model photos and receipts together.
  const attachments: Attachment[] = !order ? [] : [
    ...(order.items || []).flatMap(i => i.imageUrl ? [{ url: i.imageUrl, name: 'صورة الموديل — ' + i.name }] : []),
    ...(order.service?.subscriptionImageUrl ? [{ url: order.service.subscriptionImageUrl, name: 'صورة الاشتراك' }] : []),
    ...order.payments.flatMap(p => p.receiptUrl ? [{ url: p.receiptUrl, name: 'إيصال دفعة ' + p.amount + ' ج' }] : [])
  ].map(a => ({ ...a, type: isPdf(a.url) ? 'pdf' as const : 'image' as const }));
  const open = (url: string) => setPreview(Math.max(0, attachments.findIndex(a => a.url === url)));
  const c = order?.customer;
  const shippingText = !c ? '' : [
    c.name,
    c.phone,
    c.whatsapp && c.whatsapp !== c.phone ? 'واتساب: ' + c.whatsapp : '',
    [c.governorate, c.city].filter(Boolean).join(' - '),
    c.address,
    c.landmark ? 'أقرب معلم: ' + c.landmark : ''
  ].filter(Boolean).join('\n');
  // Custom form answers are appended last in the snapshot (answersSnapshot), one per non-empty answer.
  const extraCount = Object.values(order?.customAnswers || {}).filter(v => v !== undefined && v !== '').length;
  const extras = order && extraCount ? order.answersSnapshot.slice(-Math.min(extraCount, order.answersSnapshot.length)) : [];
  const closure = order?.status === 'cancelled' ? order.cancelled : order?.status === 'returned' ? order.returned : order?.status === 'refunded' ? order.refunded : undefined;
  const remaining = order ? Math.max(0, order.total - order.collected) : 0;
  const paidPct = order && order.total > 0 ? Math.min(100, Math.round(order.collected / order.total * 100)) : 0;
  const refundPanel = order && <RefundPanel targetId={order.id} targetType="order" verified={order.collectedVerified} status={refundStatus} onRecorded={() => { setRefundStatus(undefined); void load(order.id).then(setOrder).catch(e => setError(e.message)); onChanged(); }} />;
  const nextStatuses = !order ? [] : (transitions[order.kind][order.status] || []).filter(to => canChangeStatus(order.kind, order.status, to, {
    admin: can(user, 'orders.manageStatus'),
    creator: user?.uid === order.createdBy,
    closer: user?.uid === order.closerUid
  }));
  return <Sheet open={!!id} onOpenChange={v => {
    if (!v && !busy && !uploads) {
      onClose();
    }
  }}>
    <SheetContent dir="rtl" className="w-full overflow-y-auto sm:max-w-2xl">
      <SheetHeader className="space-y-1 pr-16 text-start sm:text-start">
        <p className="text-xs text-text-muted">تفاصيل الطلب</p>
        <div className="flex flex-wrap items-center gap-2">
          <SheetTitle className="text-xl">
            {order?.customer.name || 'الطلب'}
          </SheetTitle>
          {order && <StatusBadge label={statusLabels[order.status] ?? order.status} variant={statusVariant(order.status)} />}
        </div>
        <SheetDescription className="flex flex-wrap gap-x-2 gap-y-1">
          {order ? <>
            <span>{resolveRegistryBrand(order.brandId, registry).label}</span>
            <span aria-hidden="true">·</span>
            <bdi>#{order.id}</bdi>
            {order.createdAt && <>
              <span aria-hidden="true">·</span>
              <span>{fmtAt(order.createdAt)}</span>
            </>}
          </> : 'جاري التحميل...'}
        </SheetDescription>
      </SheetHeader>
      {error && <p role="alert" className="mt-3 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
        {error}
      </p>}
      {!order ? !error && <p role="status" className="py-10 text-center text-text-muted">
        جاري التحميل...
      </p> : <div className="space-y-4 py-4">
        {closure?.reason && <p className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm">
          <strong>سبب {statusLabels[order.status]}:</strong> {closure.reason}
        </p>}
        <div className="keep-grid-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ['الإجمالي', order.total, ''],
            ['العربون', order.deposit, ''],
            ['المحصّل', order.collected, 'text-success'],
            ['المتبقي', remaining, remaining > 0 ? 'text-danger' : 'text-success']
          ].map(([label, value, tone]) => <div key={label as string} className="rounded-xl border border-border bg-surface p-3">
            <p className="text-xs text-text-muted">{label}</p>
            <p className={cn('mt-1 text-lg font-bold', tone as string)}><MoneyText amount={value as number} /></p>
          </div>)}
        </div>
        <div className="space-y-1.5">
          <div className="h-2 overflow-hidden rounded-full bg-surface-muted" role="progressbar" aria-valuenow={paidPct} aria-valuemin={0} aria-valuemax={100} aria-label="نسبة المدفوع">
            <div className="h-full rounded-full bg-success transition-all" style={{ width: paidPct + '%' }} />
          </div>
          <p className="flex flex-wrap justify-between gap-2 text-xs text-text-muted">
            <span>اتدفع <bdi>{paidPct}%</bdi> من الإجمالي</span>
            <span>
              المؤكد: <MoneyText amount={order.collectedVerified} />
              {order.collected > order.collectedVerified && <span className="text-warning"> · مستني تأكيد: <MoneyText amount={Math.round((order.collected - order.collectedVerified) * 100) / 100} /></span>}
            </span>
          </p>
        </div>
        {!!order.items?.length && <Block title={'الأصناف (' + order.items.length + ')'}>
          <ul className="space-y-3">
            {order.items.map((item, n) => <li key={n} className="flex gap-3 rounded-lg border border-border p-3">
              {item.imageUrl ? <Thumb url={item.imageUrl} label={'صورة الموديل — ' + item.name} onOpen={() => open(item.imageUrl!)} className="h-24 w-24 sm:h-32 sm:w-32" /> : <NoImage label="بدون صورة" className="h-24 w-24 sm:h-32 sm:w-32" />}
              <div className="min-w-0 flex-1 space-y-2">
                <p className="font-semibold leading-snug">{item.name}</p>
                {(() => {
                  const specs = [...(item.options || []), ...(item.color ? [{ label: 'اللون', value: item.color }] : []), ...(item.size ? [{ label: 'المقاس', value: item.size }] : [])];
                  return !!specs.length && <div className="flex flex-wrap gap-1.5 text-xs">
                    {specs.map(o => <span key={o.label} className="rounded-full bg-surface-muted px-2.5 py-1">{o.label}: <strong>{o.value}</strong></span>)}
                  </div>;
                })()}
                <p className="text-sm text-text-muted">
                  <bdi>{item.qty}{item.unit ? ' ' + item.unit : ''}</bdi> × <MoneyText amount={item.unitPrice} /> = <strong className="text-text"><MoneyText amount={Math.round(item.qty * item.unitPrice * 100) / 100} /></strong>
                </p>
              </div>
            </li>)}
          </ul>
          <dl className="space-y-1.5 border-t border-border pt-3 text-sm">
            <div className="flex justify-between gap-2"><dt className="text-text-muted">المجموع</dt><dd><MoneyText amount={order.subtotal ?? order.total} /></dd></div>
            <div className="flex justify-between gap-2"><dt className="text-text-muted">الشحن</dt><dd><MoneyText amount={order.shippingFee ?? 0} /></dd></div>
            {!!order.discount && <div className="flex justify-between gap-2"><dt className="text-text-muted">الخصم</dt><dd className="text-danger">− <MoneyText amount={order.discount} /></dd></div>}
            <div className="flex justify-between gap-2 border-t border-border pt-1.5 font-bold"><dt>الإجمالي</dt><dd><MoneyText amount={order.total} /></dd></div>
          </dl>
        </Block>}
        {order.service && <Block title="الخدمة">
          <div className="flex gap-3">
            {order.service.subscriptionImageUrl && <Thumb url={order.service.subscriptionImageUrl} label="صورة الاشتراك" onOpen={() => open(order.service!.subscriptionImageUrl!)} className="h-24 w-24 sm:h-32 sm:w-32" />}
            <dl className="grid min-w-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
              {order.service.packageName && <Field label="الباقة">{order.service.packageName}</Field>}
              <Field label="البريد"><bdi dir="ltr">{order.service.email}</bdi></Field>
              {order.service.startDate && <Field label="بدء الاشتراك"><bdi>{order.service.startDate}</bdi></Field>}
              <Field label="السعر"><MoneyText amount={order.subtotal ?? order.total} /></Field>
            </dl>
          </div>
        </Block>}
        <Block title="العميل والتوصيل" action={<CopyButton text={shippingText} label="نسخ بيانات الشحن" />}>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="الاسم">{order.customer.name}</Field>
            <Field label="الهاتف"><bdi dir="ltr">{order.customer.phone}</bdi></Field>
            {order.customer.whatsapp && order.customer.whatsapp !== order.customer.phone && <Field label="واتساب"><bdi dir="ltr">{order.customer.whatsapp}</bdi></Field>}
            {order.customer.governorate && <Field label="المحافظة">{order.customer.governorate}</Field>}
            {order.customer.city && <Field label="المدينة">{order.customer.city}</Field>}
            {order.customer.address && <Field label="العنوان" wide>{order.customer.address}</Field>}
            {order.customer.landmark && <Field label="أقرب معلم" wide>{order.customer.landmark}</Field>}
          </dl>
          {order.conversation && <Link
            href={'/dashboard/whatsapp?channel=' + encodeURIComponent(order.conversation.channel) + '&conversation=' + encodeURIComponent(order.conversation.id)}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
            <MessageCircle className="h-4 w-4" aria-hidden="true" />
            فتح المحادثة
          </Link>}
        </Block>
        {order.notes && <section className="rounded-xl border border-warning/40 bg-warning/10 p-4">
          <h3 className="mb-1 font-bold">ملاحظات</h3>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{order.notes}</p>
        </section>}
        {!!extras.length && <Block title="بيانات إضافية">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {extras.map((a, n) => <Field key={n} label={a.label}>{a.value}</Field>)}
          </dl>
        </Block>}
        <Block title="فريق البيع">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="القافل">{order.closerName || nameOf(order.closerUid)}</Field>
            {!!order.assistUids?.length && <Field label="المساعدون">{order.assistUids.map(nameOf).join('، ')}</Field>}
            <Field label="بيع متبادل">
              {order.crossSell ? 'نعم' : order.crossSellManual?.requested && !order.crossSellManual.approvedBy ? 'مستني اعتماد' : 'لا'}
            </Field>
          </dl>
          {can(user, 'orders.approve') && order.crossSellManual?.requested && !order.crossSellManual.approvedBy && <Button disabled={busy} onClick={() => change({
            action: 'approve-cross-sell'
          })}>
            اعتماد البيع المتبادل
          </Button>}
        </Block>
        <Block title={'الدفعات (' + order.payments.length + ')'}>
          {order.payments.length ? <ul className="space-y-3">
            {order.payments.map(p => <li key={p.id} className="flex gap-3 rounded-lg border border-border p-3">
              {p.receiptUrl ? <Thumb url={p.receiptUrl} label={'إيصال دفعة ' + p.amount + ' ج'} onOpen={() => open(p.receiptUrl!)} className="h-32 w-24 sm:h-36 sm:w-28" /> : <NoImage label="بدون إيصال" className="h-32 w-24 sm:h-36 sm:w-28" />}
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-lg"><MoneyText amount={p.amount} /></strong>
                  <StatusBadge label={p.verified ? 'مؤكدة' : 'مستنية تأكيد'} variant={p.verified ? 'success' : 'warning'} />
                </div>
                <p className="text-sm">{methodLabels[p.method as typeof methods[number]] ?? p.method} · {fmtAt(p.at)}</p>
                <p className="text-xs text-text-muted">
                  سجّلها {nameOf(p.by)}
                  {p.verified && p.verifiedBy && p.verifiedBy !== p.by && <> · أكدها {nameOf(p.verifiedBy)}</>}
                </p>
                {p.note && <p className="whitespace-pre-wrap break-words text-sm">{p.note}</p>}
                {!p.verified && can(user, 'payments.verify') && <Button size="sm" disabled={busy} onClick={() => change({
                  action: 'verify-payment',
                  paymentId: p.id
                })}>
                  تأكيد الدفعة
                </Button>}
              </div>
            </li>)}
          </ul> : <p className="text-sm text-text-muted">لسه مفيش دفعات.</p>}
          {(can(user, 'orders.manageStatus') || user?.uid === order.closerUid) && remaining > 0 && <details className="group rounded-lg border border-dashed border-border p-3">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-primary [&::-webkit-details-marker]:hidden">
              <Plus className="h-4 w-4 transition-transform group-open:rotate-45" aria-hidden="true" />
              تسجيل دفعة جديدة
            </summary>
            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-sm">
                  المبلغ (المتبقي <MoneyText amount={remaining} />)
                  <Input type="number" min={0} value={amount} onChange={e => setAmount(Number(e.target.value))} />
                </label>
                <label className="space-y-1 text-sm">
                  طريقة الدفع
                  <select className="block h-10 w-full rounded-md border border-border bg-surface px-2 text-text" value={method} onChange={e => setMethod(e.target.value as typeof method)}>
                    {methods.map(m => <option key={m} value={m}>
                      {methodLabels[m]}
                    </option>)}
                  </select>
                </label>
              </div>
              <UploadField
                label="صورة الإيصال"
                value={receiptUrl}
                onChange={setReceipt}
                onBusy={v => setUploads(n => n + (v ? 1 : -1))}
                onError={setError} />
              <Textarea aria-label="ملاحظة الدفع" placeholder="ملاحظة (اختياري)" rows={2} value={note} onChange={e => setNote(e.target.value)} />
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
            </div>
          </details>}
        </Block>
        <Block title="الحالة" action={<StatusBadge label={statusLabels[order.status] ?? order.status} variant={statusVariant(order.status)} />}>
          {nextStatuses.length ? <>
            <div className="flex flex-wrap gap-2">
              {nextStatuses.map(to => {
                const needsReason = [
                  'cancelled', 'returned', 'refunded'
                ].includes(to);
                return <Button
                  key={to}
                  variant={needsReason ? 'outline' : 'default'}
                  className={needsReason ? 'border-danger/40 text-danger hover:bg-danger/10 hover:text-danger' : undefined}
                  disabled={busy || (needsReason && !reason.trim())}
                  onClick={() => {
                    if (to === 'returned' || to === 'refunded') setRefundStatus(to);
                    else void change({ action: 'status', to, reason });
                  }}>
                  {needsReason ? statusLabels[to] : 'نقل إلى «' + statusLabels[to] + '»'}
                </Button>;
              })}
            </div>
            {nextStatuses.some(to => [
              'cancelled', 'returned', 'refunded'
            ].includes(to)) && <Textarea
              aria-label="سبب تغيير الحالة"
              placeholder="سبب الإلغاء / المرتجع / الاسترداد (مطلوب لزراير الأحمر)"
              rows={2}
              value={reason}
              onChange={e => setReason(e.target.value)} />}
          </> : <p className="text-sm text-text-muted">مفيش تغيير حالة متاح ليك على الطلب ده.</p>}
          {/* Same gate as RefundPanel's own; collapsed unless a returned/refunded button opened the refund flow. */}
          {user?.role === 'admin' && can(user, 'kpi.refund') && (refundStatus ? refundPanel : <details className="group rounded-lg border border-dashed border-border p-3">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-text-muted [&::-webkit-details-marker]:hidden">
              <Plus className="h-4 w-4 transition-transform group-open:rotate-45" aria-hidden="true" />
              الاستردادات
            </summary>
            <div className="mt-3">{refundPanel}</div>
          </details>)}
        </Block>
        {order.service && (user?.role === 'admin' || user?.uid === order.createdBy) && <Block title="بيانات الدخول">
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
          {secret && <div dir="ltr" className="break-all rounded-lg border border-border p-3 font-mono text-sm">
            <p>
              {secret.email}
            </p>
            <p>
              {secret.password}
            </p>
          </div>}
        </Block>}
        <Block title="سجل الأحداث">
          <ol className="space-y-4 border-s-2 border-border ps-4">
            {order.events.map(e => <li key={e.id} className="relative">
              <span aria-hidden="true" className="absolute -start-[23px] top-1.5 h-3 w-3 rounded-full border-2 border-surface bg-primary" />
              <p className="text-sm font-medium">
                {eventLabels[e.type] ?? e.type}
                {e.type === 'status' && <> : {statusLabels[e.from] || e.from} ← {statusLabels[e.to] || e.to}</>}
                {e.amount !== undefined && <> · <MoneyText amount={e.amount} /></>}
              </p>
              <p className="text-xs text-text-muted">{fmtAt(e.at)} · {nameOf(e.by)}</p>
              {e.reason && <p className="mt-1 text-sm">{e.reason}</p>}
            </li>)}
          </ol>
        </Block>
      </div>}
      <FilePreviewModal
        isOpen={preview !== null && !!attachments.length}
        onClose={() => setPreview(null)}
        files={attachments}
        initialIndex={preview ?? 0} />
    </SheetContent>
  </Sheet>;
}
