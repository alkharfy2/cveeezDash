'use client';
import { useCallback, useEffect, useState } from 'react';
import { can } from '@/lib/access/capabilities';
import { Unauthorized } from '@/components/ds/unauthorized';
import Link from 'next/link';
import { useUser } from '@/firebase';
import { PageHeader, FilterBar, Section, DataTable, MoneyText } from '@/components/ds';
import { EmptyState as GridEmptyState, StateViews } from '@/components/ds';
import { Inbox as GridInbox } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { apiFetch } from '@/lib/api-client';
import { uploadFile } from '@/lib/storage-service';
import { resolveRegistryBrand, activeBrands } from '@/lib/brands/registry';
import { useBrandRegistryState } from '@/lib/brands/use-brand-registry';
import type { OrderBrand } from '@/lib/orders/brand-forms';
import { type CatalogItem } from '@/lib/orders/catalog';
import { type BrandForm } from '@/lib/orders/forms';
type Resource = 'catalog' | 'forms' | 'inventory';
type Stock = { id: string; itemId: string; color: string; size: string; qty: number; updatedAt: string };
const titles = { catalog: 'الكتالوج', forms: 'أسئلة الطلب', inventory: 'المخزون' };
export function BrandAdmin({ resource }: { resource: Resource }) {
  const { brands: registry, loaded: registryLoaded } = useBrandRegistryState();
  const { user } = useUser();
  const [brand, setBrand] = useState<OrderBrand>(() => typeof window === 'undefined' ? 'promptmaster' : new URLSearchParams(window.location.search).get('brand') || 'promptmaster');
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [stock, setStock] = useState<Stock[]>([]);
  const [form, setForm] = useState<BrandForm>({ version: 1, questions: [] });
  const [low, setLow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<CatalogItem | null>(null);
  const [colorsText, setColorsText] = useState('');
  const [sizesText, setSizesText] = useState('');
  const [optionsText, setOptionsText] = useState<Record<string, string>>({});
  const [adjust, setAdjust] = useState<{ itemId: string; color: string; size: string; delta: number; reason: 'restock' | 'adjust'; note: string } | null>(null);
  const load = useCallback(async () => {
    if (!(resource === 'forms' ? user?.role === 'admin' : can(user, resource + '.manage'))) return;
    setBusy(true);
    setError('');
    try {
      const responses = await Promise.all([apiFetch('/api/brands/' + brand + '/catalog?all=1'), apiFetch('/api/brands/' + brand + '/' + resource + '?all=1&low=' + (low ? '1' : '0'))]);
      const data = await Promise.all(responses.map(r => r.json()));
      if (responses.some(r => !r.ok)) throw new Error(data.find((_,i) => !responses[i].ok)?.error);
      setCatalog(data[0].items);
      if (resource === 'forms') {
        const nextForm = data[1].form || { version: 1, questions: [] };
        setForm(nextForm);
        setOptionsText(Object.fromEntries(nextForm.questions.map((q: BrandForm['questions'][number]) => [q.id, q.options?.join('، ') || ''])));
      }
      if (resource === 'inventory') setStock(data[1].inventory);
    } catch(e) { setError((e as Error).message); } finally { setBusy(false); }
  }, [user, brand, resource, low]);
  useEffect(() => { setDraft(null); setAdjust(null); void load(); }, [load]);
  async function save(data: unknown) {
    setBusy(true);
    setError('');
    try {
      const r = await apiFetch('/api/brands/' + brand + '/' + resource, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      const result = await r.json();
      if (!r.ok) throw new Error(result.error);
      setDraft(null); setAdjust(null); await load();
    } catch(e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  function openDraft(item: CatalogItem) {
    setColorsText(item.colors.join('، '));
    setSizesText(item.sizes.join('، '));
    setDraft(item);
  }
  const splitOptions = (value: string) => value.split(/[,،]/).map(v => v.trim()).filter(Boolean);
  const listInput = (label: string, key: 'colors' | 'sizes') => <label>{label}<Input value={key === 'colors' ? colorsText : sizesText} onChange={e => (key === 'colors' ? setColorsText : setSizesText)(e.target.value)} /></label>;
  if (!(resource === 'forms' ? user?.role === 'admin' : can(user, resource + '.manage'))) return <Unauthorized />;
  return <main dir="rtl" className="p-6 space-y-5 text-text">
    <PageHeader title={titles[resource]} actions={<div className="flex gap-3">{(['catalog','forms','inventory'] as const).map(r => <Link key={r} href={'/dashboard/brands/' + r}>{titles[r]}</Link>)}</div>} />
    <FilterBar><label>البراند<select className="block border border-border bg-surface p-2" disabled={busy} value={brand} onChange={e => setBrand(e.target.value as OrderBrand)}>{registry.map(b => [b.id, b] as const).map(([id,b]) => <option key={id} value={id}>{b.label}</option>)}</select></label>{resource === 'inventory' && <label><input type="checkbox" checked={low} onChange={e => setLow(e.target.checked)} /> مخزون منخفض (٥ أو أقل)</label>}</FilterBar>
    <StateViews error={error} />
    {resource === 'catalog' && <Section title="الأصناف">
      <Button disabled={busy || !registryLoaded || !registry.some(b => b.id === brand)} onClick={() => openDraft({ id: '', name: '', kind: resolveRegistryBrand(brand, registry).kind, price: 0, maxDiscount: 0, colors: [], sizes: [], images: [], active: true, sortOrder: 0 })}>إضافة صنف</Button>
      <DataTable loading={busy} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} data={catalog} rowKey={i => i.id} columns={[
        { header: 'الصنف', cell: i => i.name }, { header: 'السعر', cell: i => <MoneyText amount={i.price} /> },
        { header: 'أقصى خصم', cell: i => <MoneyText amount={i.maxDiscount} /> }, { header: 'الحالة', cell: i => i.archivedAt ? 'مؤرشف' : i.active ? 'نشط' : 'غير نشط' },
        { header: 'إجراءات', cell: i => !i.archivedAt && <><Button disabled={busy} onClick={() => openDraft(i)}>تعديل</Button><Button disabled={busy} variant="outline" onClick={() => save({ action: 'archive', id: i.id })}>أرشفة</Button></> }
      ]} />
    </Section>}
    <Sheet open={!!draft} onOpenChange={v => { if (!v && !busy) setDraft(null); }}><SheetContent dir="rtl" className="overflow-y-auto"><SheetHeader><SheetTitle>الصنف</SheetTitle></SheetHeader>{error && <p role="alert" className="text-danger">{error}</p>}{draft && <div className="space-y-3">
      <label>الاسم<Input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
      {(['price','maxDiscount','sortOrder'] as const).map(k => <label key={k} className="block">{{ price: 'السعر', maxDiscount: 'أقصى خصم', sortOrder: 'الترتيب' }[k]}<Input type="number" value={draft[k]} onChange={e => setDraft({ ...draft, [k]: Number(e.target.value) })} /></label>)}
      {listInput('الألوان (افصل بفاصلة)', 'colors')}{listInput('المقاسات (افصل بفاصلة)', 'sizes')}
      <label className="block"><input type="checkbox" checked={draft.active} onChange={e => setDraft({ ...draft, active: e.target.checked })} /> نشط</label>
      <label className="block">صور الصنف<Input type="file" accept="image/*" disabled={busy} onChange={async e => {
        const file = e.target.files?.[0]; if (!file) return;
        setBusy(true);
        try { const result = await uploadFile(file, 'catalog-' + crypto.randomUUID(), 'catalog'); if (result.error) throw new Error(result.error); setDraft(d => d && ({ ...d, images: [...d.images, result.url] })); }
        catch(e) { setError((e as Error).message); } finally { setBusy(false); }
      }} /></label>
      {draft.images.map(url => <a className="block underline" key={url} href={url} target="_blank" rel="noreferrer">عرض الصورة</a>)}
      <Button disabled={busy} onClick={() => save({ ...draft, colors: splitOptions(colorsText), sizes: splitOptions(sizesText), id: draft.id || undefined })}>حفظ</Button>
    </div>}</SheetContent></Sheet>
    {resource === 'forms' && <Section title={'أسئلة الطلب — النسخة ' + form.version}>
      {!busy && !error && !form.questions.length && <GridEmptyState icon={GridInbox} title="لا توجد أسئلة" description="أضف سؤالاً لإنشاء نسخة جديدة." />}
      <StateViews loading={busy} />
      {form.questions.map((q,n) => <fieldset className="space-y-2 border border-border p-3" key={q.id} disabled={busy}>
        <legend>سؤال {n + 1}</legend>
        <Input aria-label="نص السؤال" value={q.label} onChange={e => setForm(f => ({ ...f, questions: f.questions.map(x => x.id === q.id ? { ...x, label: e.target.value } : x) }))} />
        <select aria-label="نوع السؤال" value={q.type} onChange={e => setForm(f => ({ ...f, questions: f.questions.map(x => x.id === q.id ? { ...x, type: e.target.value as typeof q.type } : x) }))}>{['text','choice','yesno'].map((t,i) => <option key={t} value={t}>{['نص','اختيار','نعم / لا'][i]}</option>)}</select>
        {q.type === 'choice' && <Input aria-label="الاختيارات مفصولة بفاصلة" value={optionsText[q.id] ?? q.options?.join('، ') ?? ''} onChange={e => setOptionsText(v => ({ ...v, [q.id]: e.target.value }))} />}
        <label><input type="checkbox" checked={q.required} onChange={e => setForm(f => ({ ...f, questions: f.questions.map(x => x.id === q.id ? { ...x, required: e.target.checked } : x) }))} /> مطلوب</label>
        <Button disabled={n === 0 || busy} onClick={() => setForm(f => { const questions = [...f.questions]; [questions[n-1],questions[n]] = [questions[n],questions[n-1]]; return { ...f, questions }; })}>لأعلى</Button>
        <Button disabled={busy} variant="outline" onClick={() => setForm(f => ({ ...f, questions: f.questions.filter(x => x.id !== q.id) }))}>إزالة السؤال من النسخة الجديدة</Button>
      </fieldset>)}
      <Button disabled={busy || !registryLoaded || !registry.some(b => b.id === brand)} onClick={() => setForm(f => ({ ...f, questions: [...f.questions, { id: crypto.randomUUID(), label: '', type: 'text', required: false }] }))}>إضافة سؤال</Button>
      <Button disabled={busy} onClick={() => save({ ...form, questions: form.questions.map(q => q.type === 'choice' ? { ...q, options: splitOptions(optionsText[q.id] ?? q.options?.join('، ') ?? '') } : q) })}>حفظ نسخة جديدة</Button>
    </Section>}
    {resource === 'inventory' && <Section title="رصيد المخزون">
      <Button disabled={busy} onClick={() => setAdjust({ itemId: '', color: '', size: '', delta: 1, reason: 'restock', note: '' })}>توريد / تعديل</Button>
      <DataTable loading={busy} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} data={stock} rowKey={i => i.id} columns={[
        { header: 'الصنف', cell: i => catalog.find(c => c.id === i.itemId)?.name || i.itemId }, { header: 'اللون', cell: i => i.color }, { header: 'المقاس', cell: i => i.size },
        { header: 'الكمية', cell: i => i.qty }, { header: 'آخر تعديل', cell: i => new Date(i.updatedAt).toLocaleString('ar-EG-u-nu-latn') },
        { header: '', cell: i => <Button disabled={busy} onClick={() => setAdjust({ itemId: i.itemId, color: i.color, size: i.size, delta: 1, reason: 'restock', note: '' })}>تعديل الرصيد</Button> }
      ]} />
    </Section>}
    <Dialog open={!!adjust} onOpenChange={v => { if (!v && !busy) setAdjust(null); }}><DialogContent dir="rtl"><DialogHeader><DialogTitle>توريد / تعديل المخزون</DialogTitle></DialogHeader>{error && <p role="alert" className="text-danger">{error}</p>}{adjust && <div className="space-y-3">
      <select aria-label="الصنف" value={adjust.itemId} onChange={e => setAdjust({ ...adjust, itemId: e.target.value, color: '', size: '' })}><option value="">اختر الصنف</option>{catalog.filter(i => i.kind === 'product').map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select>
      {(['color','size'] as const).map(k => <label key={k}>{k === 'color' ? 'اللون' : 'المقاس'}<select value={adjust[k]} onChange={e => setAdjust({ ...adjust, [k]: e.target.value })}><option value="">اختر</option>{(catalog.find(i => i.id === adjust.itemId)?.[k === 'color' ? 'colors' : 'sizes'] || []).map(v => <option key={v}>{v}</option>)}</select></label>)}
      <label className="block">التغيير في الكمية<Input type="number" value={adjust.delta} onChange={e => setAdjust({ ...adjust, delta: Number(e.target.value) })} /></label>
      <select aria-label="نوع الحركة" value={adjust.reason} onChange={e => setAdjust({ ...adjust, reason: e.target.value as 'restock' | 'adjust' })}><option value="restock">توريد</option><option value="adjust">تعديل</option></select>
      <label className="block">السبب (مطلوب)<Input value={adjust.note} onChange={e => setAdjust({ ...adjust, note: e.target.value })} /></label>
      <Button disabled={busy || !adjust.note.trim() || !adjust.itemId} onClick={() => save(adjust)}>حفظ الحركة</Button>
    </div>}</DialogContent></Dialog>
  </main>;
}
