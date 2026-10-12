'use client';
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch } from '@/lib/api-client';
import { uploadFile } from '@/lib/storage-service';
import { resolveRegistryBrand, activeBrands } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import type { OrderBrand } from '@/lib/orders/brand-forms';
import { validateCatalogSelection, type CatalogItem } from '@/lib/orders/catalog';
import { validateCustomAnswers, type BrandForm } from '@/lib/orders/forms';
import { methods, methodLabels, createOrderSchema, totals, answersSnapshot, type OrderInput } from '@/lib/orders/logic';
export function UploadField({ label, value, onChange, onBusy, onError }: {
  label: string;
  value?: string;
  onChange: (url: string) => void;
  onBusy: (busy: boolean) => void;
  onError: (error: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return <label className="block space-y-1">
    {label}
    <Input
      type="file"
      accept="image/*,application/pdf"
      disabled={busy}
      onChange={async (e) => {
        const file = e.target.files?.[0];
        if (!file) {
          return;
        }
        setBusy(true);
        onBusy(true);
        try {
          const result = await uploadFile(file, 'order-' + crypto.randomUUID(), 'receipts');
          if (result.error) {
            onError(result.error);
          }
          else
            onChange(result.url);
        }
        finally {
          setBusy(false);
          onBusy(false);
        }
      }} />
    {busy && <span>
      جاري الرفع...
    </span>}
    {value && <a href={value} target="_blank" rel="noreferrer" className="block w-fit">
      {/\.pdf(?:[?#]|$)/i.test(value) ? <span className="text-primary underline">عرض المرفق (PDF)</span> : <img src={value} alt={label} className="h-20 w-20 rounded-lg border border-border object-cover" />}
    </a>}
  </label>;
}
const emptyItem = () => ({
  catalogItemId: undefined as string | undefined,
  name: '',
  color: '',
  size: '',
  qty: 1,
  unitPrice: 0,
  imageUrl: undefined as string | undefined
});
export function OrderFormDialog({ open, onOpenChange, brandId, conversation, customer, onSaved }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  brandId?: OrderBrand;
  conversation?: OrderInput['conversation'];
  customer?: {
    name: string;
    phone: string;
  };
  onSaved?: () => void;
}) {
  const registry = useBrandRegistry();
  const [brand, setBrand] = useState<OrderBrand>(brandId || 'promptmaster');
  const [brands, setBrands] = useState<OrderBrand[]>([]);
  const [staff, setStaff] = useState<{
    uid: string;
    name: string;
  }[]>([]);
  const [details, setDetails] = useState({
    name: '',
    phone: '',
    whatsapp: '',
    governorate: '',
    city: '',
    address: '',
    landmark: ''
  });
  const [items, setItems] = useState([
    emptyItem()
  ]);
  const [service, setService] = useState({
    packageName: '',
    email: '',
    startDate: '',
    subscriptionImageUrl: undefined as string | undefined
  });
  const [password, setPassword] = useState('');
  const [price, setPrice] = useState(0);
  const [shippingFee, setShipping] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [deposit, setDeposit] = useState<number | undefined>();
  const [amount, setAmount] = useState(0);
  const [method, setMethod] = useState<typeof methods[number]>('cash');
  const [receiptUrl, setReceipt] = useState<string>();
  const [assistUids, setAssist] = useState<string[]>([]);
  const [manual, setManual] = useState(false);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState(0);
  const [review, setReview] = useState(false);
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [customForm, setCustomForm] = useState<BrandForm | null>(null);
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>({});
  const [serviceCatalogItemId, setServiceCatalogItemId] = useState<string>();
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState('');
  const orderSchema = createOrderSchema(id => resolveRegistryBrand(id, registry));
  const kind = resolveRegistryBrand(brand, registry).kind;
  useEffect(() => {
    if (!open) return;
    let active = true;
    setConfigLoading(true); setConfigError(''); setCatalog([]); setCustomForm(null); setCustomAnswers({}); setServiceCatalogItemId(undefined); setReview(false);
    setItems([emptyItem()]); setService({ packageName: '', email: '', startDate: '', subscriptionImageUrl: undefined }); setPrice(0); setDiscount(0);
    Promise.all(['catalog','forms'].map(r => apiFetch('/api/brands/' + brand + '/' + r).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error); return data;
    }))).then(([c,f]) => { if (active) { setCatalog(c.items); setCustomForm(f.form); } }).catch(e => { if (active) setConfigError(e.message); }).finally(() => { if (active) setConfigLoading(false); });
    return () => { active = false; };
  }, [open, brand]);
  useEffect(() => {
    if (!open) {
      return;
    }
    setDetails({
      name: customer?.name || '',
      phone: customer?.phone || '',
      whatsapp: '',
      governorate: '',
      city: '',
      address: '',
      landmark: ''
    });
    setBrand(brandId || 'promptmaster');
    setItems([
      emptyItem()
    ]);
    setService({
      packageName: '',
      email: '',
      startDate: '',
      subscriptionImageUrl: undefined
    });
    setPassword('');
    setPrice(0);
    setShipping(0);
    setDiscount(0);
    setDeposit(undefined);
    setAmount(0);
    setReceipt(undefined);
    setAssist([]);
    setManual(false);
    setNotes('');
    setReview(false);
    setError('');
    apiFetch('/api/orders/staff').then(async (r) => {
      const data = await r.json();
      if (!r.ok) {
        throw new Error(data.error);
      }
      setStaff(data.staff);
      setBrands(data.brands);
      if (!brandId && data.brands.length) {
        setBrand(data.brands[0]);
      }
    }).catch(e => setError(e.message));
  }, [
    open, brandId, customer?.name, customer?.phone
  ]);
  const input: OrderInput = {
    brandId: brand,
    customer: details,
    ...(kind === 'product' ? {
      items
    } : {
      service: {
        ...service,
        startDate: service.startDate || undefined
      },
      price,
      password
    }),
    shippingFee: kind === 'product' ? shippingFee : 0,
    discount,
    deposit,
    firstPayment: amount !== 0 ? {
      amount,
      method,
      receiptUrl
    } : undefined,
    assistUids,
    conversation,
    crossSellManual: !conversation && manual ? {
      requested: true
    } : undefined,
    notes,
    formVersion: customForm?.version,
    customAnswers,
    serviceCatalogItemId
  };
  let math = {
    subtotal: 0,
    total: 0,
    deposit: 0
  };
  try {
    math = totals(input, id => resolveRegistryBrand(id, registry));
  }
  catch { /* Validation is shown on review. */
  }
  const onUploadBusy = (v: boolean) => setUploads(n => n + (v ? 1 : -1));
  const validateConfig = () => {
    if (configLoading || configError) throw new Error(configError || 'جاري تحميل إعدادات البراند');
    if (customForm) validateCustomAnswers(customAnswers, customForm);
    if (catalog.length) validateCatalogSelection(kind === 'product' ? items : [{ catalogItemId: serviceCatalogItemId, qty: 1, unitPrice: price }], catalog, discount);
  };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const parsed = orderSchema.safeParse(input);
      if (!parsed.success) {
        throw new Error(parsed.error.issues.map(i => /[\u0600-\u06ff]/.test(i.message) ? i.message : 'أكمل البيانات المطلوبة بشكل صحيح').join(
          '، '));
      }
      totals(parsed.data, id => resolveRegistryBrand(id, registry));
      validateConfig();
      const r = await apiFetch('/api/orders', {
        method: 'POST',
        body: JSON.stringify(parsed.data),
        headers: {
          'Content-Type': 'application/json'
        }
      });
      const data = await r.json();
      if (!r.ok) {
        throw new Error(data.error);
      }
      onOpenChange(false);
      onSaved?.();
    }
    catch (e) {
      setError((e as Error).message);
    }
    finally {
      setBusy(false);
    }
  };
  const field = (label: string, value: string | number, change: (value: string) => void, type = 'text') => <label className="block space-y-1">
    {label}
    <Input type={type} value={value} onChange={e => {
      change(e.target.value);
      setReview(false);
    }} />
  </label>;
  return <Dialog open={open} onOpenChange={v => {
    if (!busy && !uploads) {
      onOpenChange(v);
    }
  }}>
    <DialogContent dir="rtl" className="max-w-3xl max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>
          طلب جديد —
          {resolveRegistryBrand(brand, registry).label}
        </DialogTitle>
      </DialogHeader>
      {configLoading && <p role="status">جاري تحميل إعدادات البراند…</p>}
      {configError && <p role="alert" className="text-destructive">{configError}</p>}
      {error && <p role="alert" className="text-destructive">
        {error}
      </p>}
      {!review ? <div className="space-y-4">
        {!brandId && <label>
          البراند
          <select
            className="block border rounded p-2"
            value={brand}
            disabled={uploads > 0 || busy}
            onChange={e => {
              setBrand(e.target.value as OrderBrand);
              setDeposit(undefined);
            }}>
            {brands.filter(b => resolveRegistryBrand(b, registry).status !== 'stopped').map(b => <option key={b} value={b}>
              {resolveRegistryBrand(b, registry).label}
            </option>)}
          </select>
        </label>}
        <div className="grid grid-cols-2 gap-3">
          {Object.entries({
            name: 'اسم العميل',
            phone: 'الهاتف',
            ...(kind === 'product' ? {
              whatsapp: 'واتساب',
              governorate: 'المحافظة',
              city: 'المدينة',
              address: 'العنوان',
              landmark: 'أقرب معلم'
            } : {})
          }).map(([key, label]) => <div key={key}>
            {field(label, details[key as keyof typeof details], value => setDetails(d => ({
              ...d,
              [key]: value
            })))}
          </div>)}
        </div>
        {kind === 'product' ? <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                {[
                  'الصنف', 'اللون', 'المقاس', 'الكمية', 'سعر الوحدة', 'الصورة', ''
                ].map((h, n) => <th key={n}>
                  {h}
                </th>)}
              </tr>
            </thead>
            <tbody>
              {items.map((item, n) => <tr key={n}>
                {catalog.length > 0 && <>
                  <td><select aria-label="الموديل" value={item.catalogItemId || ''} onChange={e => {
                    const model = catalog.find(c => c.id === e.target.value);
                    setItems(list => list.map((i,idx) => idx === n ? { ...emptyItem(), qty: i.qty, catalogItemId: model?.id, name: model?.name || '', unitPrice: model?.price || 0, imageUrl: model?.images[0], color: model?.colors.length === 1 ? model.colors[0] : '', size: model?.sizes.length === 1 ? model.sizes[0] : '' } : i)); setReview(false);
                  }}><option value="">اختر الموديل</option>{catalog.map(c => <option key={c.id} value={c.id} disabled={c.price <= 0}>{c.name}{c.price <= 0 ? ' — بدون سعر' : ''}</option>)}</select></td>
                  {(['color','size'] as const).map(k => <td key={k}><select aria-label={k === 'color' ? 'اللون' : 'المقاس'} disabled={!item.catalogItemId || k === 'size' && !!catalog.find(c => c.id === item.catalogItemId)?.colors.length && !item.color} value={item[k]} onChange={e => { setItems(list => list.map((i,idx) => idx === n ? { ...i, [k]: e.target.value, ...(k === 'color' ? { size: '' } : {}) } : i)); setReview(false); }}><option value="">اختر</option>{(catalog.find(c => c.id === item.catalogItemId)?.[k === 'color' ? 'colors' : 'sizes'] || []).map(v => <option key={v}>{v}</option>)}</select></td>)}
                  <td><Input aria-label="الكمية" type="number" value={item.qty} onChange={e => { setItems(list => list.map((i,idx) => idx === n ? { ...i, qty: Number(e.target.value) } : i)); setReview(false); }} /></td>
                  <td>{item.unitPrice}</td>
                </>}
                {!catalog.length && ([
                  'name', 'color', 'size', 'qty', 'unitPrice'
                ] as const).map(key => <td key={key}>
                  <Input
                    aria-label={key}
                    type={key === 'qty' || key === 'unitPrice' ? 'number' : 'text'}
                    value={item[key]}
                    onChange={e => setItems(list => list.map((i, idx) => idx === n ? {
                      ...i,
                      [key]: key === 'qty' || key === 'unitPrice' ? Number(e.target.value) : e.target.value
                    } : i))} />
                </td>)}
                <td>
                  <UploadField
                    label="صورة الصنف"
                    value={item.imageUrl}
                    onChange={url => setItems(list => list.map((i, idx) => idx === n ? {
                      ...i,
                      imageUrl: url
                    } : i))}
                    onBusy={onUploadBusy}
                    onError={setError} />
                </td>
                <td>
                  <Button variant="ghost" onClick={() => setItems(list => list.filter((_, idx) => idx !== n))}>
                    إزالة
                  </Button>
                </td>
              </tr>)}
            </tbody>
          </table>
          <Button variant="outline" onClick={() => setItems(list => [
            ...list, emptyItem()
          ])}>
            إضافة صنف
          </Button>
        </div> : <div className="grid grid-cols-2 gap-3">
          {catalog.length ? <label>الباقة<select value={serviceCatalogItemId || ''} onChange={e => {
            const model = catalog.find(c => c.id === e.target.value); setServiceCatalogItemId(model?.id); setService(v => ({ ...v, packageName: model?.name || '', subscriptionImageUrl: model?.images[0] })); setPrice(model?.price || 0); setReview(false);
          }}><option value="">اختر الباقة</option>{catalog.map(c => <option key={c.id} value={c.id} disabled={c.price <= 0}>{c.name}{c.price <= 0 ? ' — بدون سعر' : ''}</option>)}</select></label> : field('الباقة', service.packageName, v => setService(s => ({ ...s, packageName: v })))}
          {field('البريد', service.email, v => setService(s => ({
            ...s,
            email: v
          })), 'email')}
          {field('كلمة المرور المؤقتة', password, setPassword, 'password')}
          {field('بدء الاشتراك', service.startDate, v => setService(s => ({
            ...s,
            startDate: v
          })), 'date')}
          {catalog.length ? <p>السعر: {price}</p> : field('السعر', price, v => setPrice(Number(v)), 'number')}
          <UploadField
            label="صورة الاشتراك"
            value={service.subscriptionImageUrl}
            onChange={url => setService(s => ({
              ...s,
              subscriptionImageUrl: url
            }))}
            onBusy={onUploadBusy}
            onError={setError} />
        </div>}
        <div className="grid grid-cols-2 gap-3">
          {kind === 'product' && field('رسوم الشحن', shippingFee, v => setShipping(Number(v)), 'number')}
          {field('الخصم', discount, v => setDiscount(Number(v)), 'number')}
          {field('الديبوزت (افتراضي 50٪)', deposit ?? math.deposit, v => setDeposit(v === '' ? undefined : Number(v)), 'number')}
          {field('المحصّل فعلاً الآن', amount, v => setAmount(Number(v)), 'number')}
        </div>
        <label>
          طريقة الدفع
          <select className="block border rounded p-2" value={method} onChange={e => setMethod(e.target.value as typeof method)}>
            {methods.map(m => <option key={m} value={m}>
              {methodLabels[m]}
            </option>)}
          </select>
        </label>
        <UploadField
          label="إيصال أول دفعة (اختياري)"
          value={receiptUrl}
          onChange={setReceipt}
          onBusy={onUploadBusy}
          onError={setError} />
        {customForm?.questions.map(q => <label key={q.id} className="block space-y-1">{q.label}{q.required && ' *'}
          {q.type === 'text' ? <Input value={customAnswers[q.id] || ''} onChange={e => { setCustomAnswers(a => ({ ...a, [q.id]: e.target.value })); setReview(false); }} /> : <select value={customAnswers[q.id] || ''} onChange={e => { setCustomAnswers(a => ({ ...a, [q.id]: e.target.value })); setReview(false); }}><option value="">اختر</option>{(q.type === 'yesno' ? ['نعم','لا'] : q.options || []).map(v => <option key={v}>{v}</option>)}</select>}
        </label>)}
        <fieldset>
          <legend>
            المساعدون (مودريتور نشط)
          </legend>
          {staff.map(s => <label key={s.uid} className="inline-flex gap-2 m-2">
            <input
              type="checkbox"
              checked={assistUids.includes(s.uid)}
              onChange={e => setAssist(list => e.target.checked ? [
                ...list, s.uid
              ] : list.filter(uid => uid !== s.uid))} />
            {s.name}
          </label>)}
        </fieldset>
        {!conversation && <label className="flex gap-2">
          <input type="checkbox" checked={manual} onChange={e => setManual(e.target.checked)} />
          طلب احتساب بيع متبادل (يحتاج موافقة المدير)
        </label>}
        <label>
          ملاحظات
          <Textarea value={notes} onChange={e => setNotes(e.target.value)} />
        </label>
        <p>
          الإجمالي:
          {math.total}
          ج — الديبوزت:
          {deposit ?? math.deposit}
          ج — المحصّل:
          {amount}
          ج
        </p>
        <Button
          disabled={uploads > 0 || configLoading || !!configError || !brands.includes(brand) || resolveRegistryBrand(brand, registry).status === 'stopped'}
          onClick={() => {
            const parsed = orderSchema.safeParse(input);
            if (!parsed.success) {
              setError(
                parsed.error.issues.map(i => /[\u0600-\u06ff]/.test(i.message) ? i.message : 'أكمل البيانات المطلوبة بشكل صحيح').join(
                  '، '));
              return;
            }
            try {
              totals(input, id => resolveRegistryBrand(id, registry));
              validateConfig();
              if (amount < 0 || !Number.isFinite(amount)) {
                throw new Error('مبلغ التحصيل غير صحيح');
              }
              setError('');
              setReview(true);
            }
            catch (e) {
              setError((e as Error).message);
            }
          }}>
          مراجعة الطلب
        </Button>
      </div> : <div className="space-y-3">
        <dl>
          {answersSnapshot(input, customForm || undefined, id => resolveRegistryBrand(id, registry)).map((a, n) => <div key={n} className="flex gap-3">
            <dt className="font-semibold">
              {a.label}
              :
            </dt>
            <dd className="break-all">
              {/^https?:\/\/\S+\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i.test(a.value) ? <a href={a.value} target="_blank" rel="noreferrer" className="block w-fit">
                <img src={a.value} alt={a.label} className="h-20 w-20 rounded-lg border border-border object-cover" />
              </a> : a.value}
            </dd>
          </div>)}
        </dl>
        <Button variant="outline" disabled={busy} onClick={() => setReview(false)}>
          تعديل
        </Button>
        <Button disabled={busy || uploads > 0} onClick={save}>
          {busy ? 'جاري التسجيل...' : 'تأكيد وتسجيل الطلب'}
        </Button>
      </div>}
    </DialogContent>
  </Dialog>;
}
