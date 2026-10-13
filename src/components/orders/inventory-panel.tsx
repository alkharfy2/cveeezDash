'use client';
import { useCallback, useEffect, useState } from 'react';
import { Inbox } from 'lucide-react';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { apiFetch } from '@/lib/api-client';
import { DataTable, EmptyState, Section, StateViews, StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { expiryAttribute, itemVariantAttributes, liveAttributes, roundQty, unitOf, variantImage, variantKey, type BrandAttributes, type VariantOption } from '@/lib/orders/attributes';
import { batchedQty, type Batch } from '@/lib/orders/inventory';
import type { CatalogItem } from '@/lib/orders/catalog';
import { Field, NativeSelect } from './fields';

type Stock = { id: string; itemId: string; itemName?: string; unit?: string; variant?: Record<string, string>; options?: VariantOption[]; qty: number; batches?: Batch[]; nextExpiry?: string | null; updatedAt: string };
type Adjust = { itemId: string; variant: Record<string, string>; delta: number; reason: 'restock' | 'adjust'; batch: Record<string, string>; batchId: string; note: string };
const LOW = 5;
const DAY = 86_400_000;
const todayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
const daysLeft = (ymd: string) => Math.round((new Date(ymd + 'T00:00:00').getTime() - todayStart()) / DAY);
const fmtQty = (n: number) => roundQty(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
const fmtDate = (ymd: string) => new Date(ymd + 'T00:00:00').toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' });

async function request(url: string, init?: RequestInit) {
  const response = await apiFetch(url, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'تعذر تحميل أو حفظ البيانات');
  return data;
}

function ExpiryBadge({ ymd, alertDays }: { ymd?: string | null; alertDays: number }) {
  if (!ymd) return <span className="text-text-muted">—</span>;
  const left = daysLeft(ymd);
  return <span className="inline-flex flex-wrap items-center gap-1.5">
    <bdi>{fmtDate(ymd)}</bdi>
    {left < 0 ? <StatusBadge variant="danger" label="خلصت" /> : left <= alertDays ? <StatusBadge variant="warning" label={left === 0 ? 'آخر يوم' : `باقي ${left} يوم`} /> : null}
  </span>;
}

/** Stock per item and variant, with deliveries (batches) and earliest-expiry-first deduction. */
export function InventoryPanel({ brand }: { brand: string }) {
  const { user } = useUser();
  const manage = can(user, 'inventory.manage');
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [template, setTemplate] = useState<BrandAttributes | null>(null);
  const [stock, setStock] = useState<Stock[]>([]);
  const [low, setLow] = useState(false);
  const [expiring, setExpiring] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('expiring') === '1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [adjust, setAdjust] = useState<Adjust | null>(null);
  const [dialogError, setDialogError] = useState('');
  const [batchesOf, setBatchesOf] = useState<Stock | null>(null);
  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      const [c, inv] = await Promise.all([request(`/api/brands/${brand}/catalog?all=1`), request(`/api/brands/${brand}/inventory?low=${low ? '1' : '0'}`)]);
      setCatalog(c.items); setTemplate(c.attributes); setStock(inv.inventory);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }, [brand, low]);
  useEffect(() => { void load(); }, [load]);

  const expiry = template ? expiryAttribute(template) : undefined;
  const alertDays = template?.expiryAlertDays ?? 14;
  const variantAttrs = template ? liveAttributes(template, 'variant') : [];
  const batchAttrs = template ? liveAttributes(template, 'batch') : [];
  const products = catalog.filter(i => i.kind === 'product' && !i.archivedAt);
  const itemOf = (id: string) => catalog.find(c => c.id === id);
  const nameOf = (r: Stock) => itemOf(r.itemId)?.name || r.itemName || r.itemId;
  const rows = (expiring ? stock.filter(r => r.nextExpiry && daysLeft(r.nextExpiry) <= alertDays) : stock)
    .slice().sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'ar') || variantKey(a.variant).localeCompare(variantKey(b.variant)));
  const rowOf = (a: Adjust) => stock.find(r => r.itemId === a.itemId && variantAttrs.every(v => (r.variant?.[v.id] || '') === (a.variant[v.id] || '')));
  const batchText = (b: Batch) => batchAttrs.filter(a => b.values[a.id] && !a.expiry).map(a => a.label + ': ' + b.values[a.id]).join(' · ');

  async function save() {
    if (!adjust) return;
    setBusy(true); setDialogError('');
    try {
      await request(`/api/brands/${brand}/inventory`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...adjust, batchId: adjust.batchId || undefined }) });
      setAdjust(null);
      await load();
    } catch (e) { setDialogError((e as Error).message); } finally { setBusy(false); }
  }
  const open = (itemId = '', variant: Record<string, string> = {}) => { setDialogError(''); setAdjust({ itemId, variant, delta: 1, reason: 'restock', batch: {}, batchId: '', note: '' }); };

  const item = adjust ? itemOf(adjust.itemId) : undefined;
  const unit = template && item ? unitOf(template, item.unit) : undefined;
  const current = adjust ? rowOf(adjust) : undefined;
  const itemAttrs = template && item ? itemVariantAttributes(template, item) : [];
  const ready = !!adjust && !!item && itemAttrs.every(a => adjust.variant[a.id]) && !!adjust.note.trim() && adjust.delta !== 0;

  return <div className="space-y-5 text-text">
    <StateViews error={error} />
    <Section title="رصيد المخزون">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        {manage && <Button disabled={busy || !template} onClick={() => open()}>توريد / تعديل</Button>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={low} onChange={e => setLow(e.target.checked)} /> مخزون منخفض ({LOW} أو أقل)</label>
        {expiry && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={expiring} onChange={e => setExpiring(e.target.checked)} /> صلاحية قربت تخلص (خلال {alertDays} يوم)</label>}
      </div>
      {!busy && !products.length && template && <p className="text-sm text-text-muted">مفيش أصناف لسه. ضيف صنف (أو حوّل فولدر صور لصنف) من صفحة «الكتالوج»، وبعدين ورّد له هنا.</p>}
      <DataTable loading={busy} data={rows} rowKey={r => r.id} emptyState={<EmptyState icon={Inbox} title="لا يوجد رصيد" description={expiring ? 'مفيش أصناف صلاحيتها قربت تخلص.' : 'أول توريد لأي صنف هيظهر هنا.'} />} columns={[
        { header: 'الصنف', cell: r => { const model = itemOf(r.itemId); const thumb = (model && template && variantImage(template, model, r.variant)) || model?.coverUrl || model?.images?.[0]; return <div className="flex items-center gap-2">{thumb && <img src={thumb} alt="" className="h-10 w-10 rounded object-cover" />}<span>{nameOf(r)}</span></div>; } },
        ...variantAttrs.map(a => ({ header: a.label, cell: (r: Stock) => r.variant?.[a.id] || '—' })),
        { header: 'الكمية', cell: r => <span className="inline-flex items-center gap-1.5"><bdi>{fmtQty(r.qty)} {r.unit || ''}</bdi>{r.qty <= 0 ? <StatusBadge variant="danger" label="خلص" /> : r.qty <= LOW ? <StatusBadge variant="warning" label="منخفض" /> : null}</span> },
        ...(expiry ? [{ header: 'أقرب صلاحية', cell: (r: Stock) => <ExpiryBadge ymd={r.nextExpiry} alertDays={alertDays} /> }] : []),
        { header: 'آخر تعديل', cell: r => <span className="text-sm text-text-muted">{new Date(r.updatedAt).toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' })}</span> },
        { header: '', cell: r => <div className="flex flex-wrap gap-2">
          {manage && <Button size="sm" disabled={busy} onClick={() => open(r.itemId, r.variant || {})}>توريد / تعديل</Button>}
          {!!r.batches?.length && <Button size="sm" variant="outline" onClick={() => setBatchesOf(r)}>الدفعات ({r.batches.length})</Button>}
        </div> },
      ]} />
    </Section>

    <Dialog open={!!adjust} onOpenChange={v => { if (!v && !busy) setAdjust(null); }}>
      <DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto text-text">
        <DialogHeader><DialogTitle>توريد / تعديل المخزون</DialogTitle></DialogHeader>
        <StateViews error={dialogError} />
        {adjust && template && <fieldset disabled={busy} className="space-y-4">
          <Field label="الصنف">
            <NativeSelect value={adjust.itemId} onChange={e => setAdjust({ ...adjust, itemId: e.target.value, variant: {}, batchId: '' })}>
              <option value="">اختر الصنف</option>
              {products.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
            </NativeSelect>
          </Field>
          {!!itemAttrs.length && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {itemAttrs.map(a => <Field key={a.id} label={a.label}>
              <NativeSelect value={adjust.variant[a.id] || ''} onChange={e => setAdjust({ ...adjust, variant: { ...adjust.variant, [a.id]: e.target.value }, batchId: '' })}>
                <option value="">اختر</option>
                {item!.variants[a.id].map(v => <option key={v}>{v}</option>)}
              </NativeSelect>
            </Field>)}
          </div>}
          {item && <p className="rounded-md bg-surface-muted px-3 py-2 text-sm">الرصيد الحالي: <strong><bdi>{fmtQty(current?.qty ?? 0)} {unit?.label}</bdi></strong></p>}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="نوع الحركة">
              <NativeSelect value={adjust.reason} onChange={e => { const reason = e.target.value as Adjust['reason']; setAdjust({ ...adjust, reason, delta: reason === 'restock' ? Math.abs(adjust.delta) || 1 : adjust.delta }); }}>
                <option value="restock">توريد (بضاعة داخلة)</option>
                <option value="adjust">تعديل (جرد، تالف، مرتجع للمورد)</option>
              </NativeSelect>
            </Field>
            <Field label={adjust.reason === 'restock' ? `الكمية الداخلة (${unit?.label || 'وحدة'})` : `التغيير (${unit?.label || 'وحدة'})`} hint={adjust.reason === 'adjust' ? 'موجب = زيادة، سالب = نقص (مثلاً ‎-2)' : unit?.decimals ? 'تقبل كسور زي 1.5' : undefined}>
              <Input type="number" step={unit?.decimals ? '0.001' : '1'} min={adjust.reason === 'restock' ? 0 : undefined} value={adjust.delta} onChange={e => setAdjust({ ...adjust, delta: Number(e.target.value) })} />
            </Field>
          </div>
          {adjust.delta > 0 && !!batchAttrs.length && <section className="space-y-3 rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold">بيانات التوريد</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {batchAttrs.map(a => <Field key={a.id} label={a.label + (a.required && adjust.reason === 'restock' ? ' *' : '')}>
                <Input type={a.type === 'date' ? 'date' : a.type === 'number' ? 'number' : 'text'} value={adjust.batch[a.id] || ''} onChange={e => setAdjust({ ...adjust, batch: { ...adjust.batch, [a.id]: e.target.value } })} />
              </Field>)}
            </div>
          </section>}
          {adjust.delta < 0 && !!current?.batches?.length && <Field label="من أنهي دفعة" hint="لو سبتها تلقائي، بيتخصم من اللي صلاحيته أقرب.">
            <NativeSelect value={adjust.batchId} onChange={e => setAdjust({ ...adjust, batchId: e.target.value })}>
              <option value="">تلقائي — الأقرب انتهاءً</option>
              {current.batches.map(b => <option key={b.id} value={b.id}>{[b.expiry && 'صلاحية ' + b.expiry, batchText(b), fmtQty(b.qty) + ' ' + (unit?.label || '')].filter(Boolean).join(' — ')}</option>)}
            </NativeSelect>
          </Field>}
          <Field label="السبب (مطلوب)"><Input value={adjust.note} placeholder={adjust.reason === 'restock' ? 'مثلاً: توريد من المورد' : 'مثلاً: جرد آخر الشهر'} onChange={e => setAdjust({ ...adjust, note: e.target.value })} /></Field>
          <Button disabled={busy || !ready} onClick={save}>{busy ? 'جاري الحفظ…' : 'حفظ الحركة'}</Button>
        </fieldset>}
      </DialogContent>
    </Dialog>

    <Dialog open={!!batchesOf} onOpenChange={v => { if (!v) setBatchesOf(null); }}>
      <DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto text-text">
        <DialogHeader><DialogTitle>الدفعات — {batchesOf && (itemOf(batchesOf.itemId)?.name || batchesOf.itemName)}{batchesOf?.options?.length ? ' (' + batchesOf.options.map(o => o.value).join(' / ') + ')' : ''}</DialogTitle></DialogHeader>
        {batchesOf && <ul className="space-y-2">
          {[...(batchesOf.batches || [])].sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999') || a.receivedMs - b.receivedMs).map(b => <li key={b.id} className="space-y-1 rounded-lg border border-border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><strong><bdi>{fmtQty(b.qty)} {batchesOf.unit || ''}</bdi></strong>{b.expiry && <ExpiryBadge ymd={b.expiry} alertDays={alertDays} />}</div>
            {batchText(b) && <p>{batchText(b)}</p>}
            <p className="text-xs text-text-muted">اتورّدت {new Date(b.receivedMs).toLocaleDateString('ar-EG-u-nu-latn', { dateStyle: 'medium' })}</p>
          </li>)}
          {roundQty(batchesOf.qty - batchedQty(batchesOf.batches || [])) > 0 && <li className="rounded-lg border border-dashed border-border p-3 text-sm text-text-muted">بدون بيانات توريد: <bdi>{fmtQty(batchesOf.qty - batchedQty(batchesOf.batches || []))} {batchesOf.unit || ''}</bdi></li>}
        </ul>}
      </DialogContent>
    </Dialog>
  </div>;
}
