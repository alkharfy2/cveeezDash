'use client';
import { useCallback, useEffect, useState } from 'react';
import { brandTracksStock } from '@/lib/brands/registry';
import { can } from '@/lib/access/capabilities';
import { Unauthorized } from '@/components/ds/unauthorized';
import Link from 'next/link';
import { useUser } from '@/firebase';
import { PageHeader, FilterBar, Section, DataTable } from '@/components/ds';
import { EmptyState as GridEmptyState, StateViews } from '@/components/ds';
import { Inbox as GridInbox } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api-client';
import { UnifiedCatalog } from './unified-catalog';
import { InventoryPanel } from './inventory-panel';
import { NativeSelect } from './fields';
import { useBrandRegistryState } from '@/lib/brands/use-brand-registry';
import type { OrderBrand } from '@/lib/orders/brand-forms';
import { type BrandForm } from '@/lib/orders/forms';
type Resource = 'catalog' | 'forms' | 'inventory';
const titles = { catalog: 'الكتالوج', forms: 'أسئلة الطلب', inventory: 'المخزون' };
export function BrandAdmin({ resource }: { resource: Resource }) {
  const { brands: registry, loaded: registryLoaded } = useBrandRegistryState();
  const { user } = useUser();
  const [brand, setBrand] = useState<OrderBrand>(() => typeof window === 'undefined' ? 'promptmaster' : new URLSearchParams(window.location.search).get('brand') || 'promptmaster');
  const [form, setForm] = useState<BrandForm>({ version: 1, questions: [] });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [optionsText, setOptionsText] = useState<Record<string, string>>({});
  const load = useCallback(async () => {
    if (!(resource === 'forms' ? user?.role === 'admin' : can(user, resource + '.manage'))) return;
    // Catalog and inventory load inside their own panels (keyed by brand).
    if (resource !== 'forms') return;
    setBusy(true);
    setError('');
    try {
      const response = await apiFetch('/api/brands/' + brand + '/forms?all=1');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      const nextForm = data.form || { version: 1, questions: [] };
      setForm(nextForm);
      setOptionsText(Object.fromEntries(nextForm.questions.map((q: BrandForm['questions'][number]) => [q.id, q.options?.join('، ') || ''])));
    } catch(e) { setError((e as Error).message); } finally { setBusy(false); }
  }, [user, brand, resource]);
  useEffect(() => { void load(); }, [load]);
  // The inventory picker only offers brands that count stock.
  const productBrand = registry.some(b => b.id === brand && brandTracksStock(b));
  useEffect(() => {
    const first = registry.find(brandTracksStock);
    if (resource === 'inventory' && registryLoaded && first && !productBrand) setBrand(first.id as OrderBrand);
  }, [resource, registryLoaded, registry, productBrand]);
  async function save(data: unknown) {
    setBusy(true);
    setError('');
    try {
      const r = await apiFetch('/api/brands/' + brand + '/' + resource, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      const result = await r.json();
      if (!r.ok) throw new Error(result.error);
      await load();
    } catch(e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const splitOptions = (value: string) => value.split(/[,،]/).map(v => v.trim()).filter(Boolean);
  if (!(resource === 'forms' ? user?.role === 'admin' : can(user, resource + '.manage'))) return <Unauthorized />;
  return <main dir="rtl" className="p-6 space-y-5 text-text">
    <PageHeader title={titles[resource]} actions={<div className="flex gap-3">{(['catalog','forms','inventory'] as const).map(r => <Link key={r} href={'/dashboard/brands/' + r}>{titles[r]}</Link>)}</div>} />
    <FilterBar><label className="block min-w-56 space-y-1 text-sm"><span className="font-medium">البراند</span><NativeSelect disabled={busy} value={brand} onChange={e => setBrand(e.target.value as OrderBrand)}>{(resource === 'inventory' ? registry.filter(brandTracksStock) : registry).map(b => <option key={b.id} value={b.id}>{b.label}</option>)}</NativeSelect></label></FilterBar>
    <StateViews error={error} />
    {resource === 'catalog' && <UnifiedCatalog key={brand} brand={brand} />}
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
    {resource === 'inventory' && productBrand && <InventoryPanel key={brand} brand={brand} />}
  </main>;
}
