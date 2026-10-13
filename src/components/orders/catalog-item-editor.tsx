'use client';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { StateViews } from '@/components/ds';
import { apiFetch } from '@/lib/api-client';
import { liveAttributes, unitOf, type BrandAttributes } from '@/lib/orders/attributes';
import type { CatalogItem } from '@/lib/orders/catalog';
import type { MediaLibraryItem } from '@/lib/media-library';
import { Field, NativeSelect, PhotoPicker } from './fields';

export type CatalogDraft = CatalogItem & { adopt?: boolean };
const split = (s: string) => [...new Set(s.split(/[,،]/).map(v => v.trim()).filter(Boolean))];

/** Edits one item; every field below the price comes from the brand's template. */
export function CatalogItemEditor({ brand, draft: initial, template, onClose, onSave }: { brand: string; draft: CatalogDraft | null; template: BrandAttributes | null; onClose: () => void; onSave: (item: CatalogDraft) => Promise<void> }) {
  const [draft, setDraft] = useState<CatalogDraft | null>(initial);
  const [valuesText, setValuesText] = useState<Record<string, string>>({});
  const [photos, setPhotos] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const product = draft?.kind === 'product' && !!template;
  useEffect(() => {
    setDraft(initial); setError(''); setPhotos([]);
    setValuesText(Object.fromEntries(Object.entries(initial?.variants || {}).map(([k, v]) => [k, v.join('، ')])));
    if (!initial?.id) return;
    let current = true;
    // The model's own photos feed «صورة لكل لون» and image properties.
    apiFetch(`/api/media-library?scope=${encodeURIComponent(brand)}&folderId=${encodeURIComponent(initial.id)}`).then(r => r.json())
      .then((d: { items?: MediaLibraryItem[] }) => { if (current) setPhotos((d.items || []).filter(m => m.mimeType?.startsWith('image/')).map(m => m.r2Url)); })
      .catch(() => {});
    return () => { current = false; };
  }, [initial, brand]);
  if (!draft) return null;
  const unit = template ? unitOf(template, draft.unit) : null;
  const info = template ? liveAttributes(template, 'info') : [];
  const variants = template ? liveAttributes(template, 'variant') : [];
  const setInfo = (id: string, value: string) => setDraft(d => d && ({ ...d, info: { ...d.info, [id]: value } }));
  const setImage = (attr: string, value: string, url: string) => setDraft(d => {
    if (!d) return d;
    const images = { ...(d.variantImages[attr] || {}) };
    if (url) images[value] = url; else delete images[value];
    return { ...d, variantImages: { ...d.variantImages, [attr]: images } };
  });
  async function save() {
    if (!draft) return;
    setBusy(true); setError('');
    try {
      const variantsMap = { ...draft.variants };
      for (const a of variants) { const values = split(valuesText[a.id] || ''); if (values.length) variantsMap[a.id] = values; else delete variantsMap[a.id]; }
      await onSave({ ...draft, variants: variantsMap });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return <Sheet open onOpenChange={v => { if (!v && !busy) onClose(); }}>
    <SheetContent dir="rtl" className="w-full overflow-y-auto text-text sm:max-w-xl">
      <SheetHeader><SheetTitle>{draft.adopt ? 'تحويل لصنف — ' + draft.name : draft.id ? 'تعديل البيانات' : 'صنف جديد'}</SheetTitle></SheetHeader>
      {draft.adopt && <p className="mt-1 text-sm text-text-muted">الفولدر ده عليه صور بس. اكتب السعر والمواصفات عشان يبقى صنف ينفع يتباع ويتحط في المخزون. الصور هتفضل زي ما هي.</p>}
      <StateViews error={error} />
      <fieldset disabled={busy} className="mt-4 space-y-5">
        <Field label="الاسم"><Input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></Field>
        {product && <Field label="وحدة القياس" hint={unit?.decimals ? 'الكمية تقبل كسور (زي 1.5)' : 'الكمية بالعدد الصحيح'}>
          <NativeSelect value={unit?.id} onChange={e => setDraft({ ...draft, unit: e.target.value })}>{template.units.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}</NativeSelect>
        </Field>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label={product ? `السعر لكل ${unit?.label}` : 'السعر'}><Input type="number" min={0} value={draft.price} onChange={e => setDraft({ ...draft, price: Number(e.target.value) })} /></Field>
          <Field label="أقصى خصم"><Input type="number" min={0} value={draft.maxDiscount} onChange={e => setDraft({ ...draft, maxDiscount: Number(e.target.value) })} /></Field>
          <Field label="الترتيب"><Input type="number" value={draft.sortOrder} onChange={e => setDraft({ ...draft, sortOrder: Number(e.target.value) })} /></Field>
        </div>

        {product && !!info.length && <section className="space-y-3">
          <h3 className="font-semibold">معلومات الصنف</h3>
          {info.map(a => <Field key={a.id} label={a.label + (a.required ? ' *' : '')}>
            {a.type === 'choice' ? <NativeSelect value={draft.info[a.id] || ''} onChange={e => setInfo(a.id, e.target.value)}><option value="">اختر</option>{a.options.map(o => <option key={o}>{o}</option>)}</NativeSelect>
              : a.type === 'image' ? <PhotoPicker label={a.label} value={draft.info[a.id]} photos={photos} onChange={url => setInfo(a.id, url)} />
              : <Input type={a.type === 'number' ? 'number' : a.type === 'date' ? 'date' : 'text'} value={draft.info[a.id] || ''} onChange={e => setInfo(a.id, e.target.value)} />}
          </Field>)}
        </section>}

        {product && !!variants.length && <section className="space-y-3">
          <div>
            <h3 className="font-semibold">المتغيرات</h3>
            <p className="text-xs text-text-muted">كل تركيبة (مثلاً أحمر + M) ليها رصيد لوحدها في المخزون. سيب الخاصية فاضية لو الصنف مش محتاجها.</p>
          </div>
          {variants.map(a => {
            const values = split(valuesText[a.id] || '');
            return <div key={a.id} className="space-y-2">
              <Field label={a.label + ' (افصل بفاصلة)' + (a.required ? ' *' : '')}><Input value={valuesText[a.id] || ''} onChange={e => setValuesText(v => ({ ...v, [a.id]: e.target.value }))} /></Field>
              {a.valueImages && !!values.length && <div className="space-y-2 rounded-lg border border-border p-3">
                <p className="text-xs text-text-muted">صورة لكل {a.label} — بتظهر للموظفة أول ما تختاره في الطلب.</p>
                {values.map(v => <div key={v} className="flex flex-wrap items-start gap-3">
                  <span className="w-20 shrink-0 pt-4 text-sm font-medium">{v}</span>
                  <div className="min-w-0 flex-1"><PhotoPicker label={v} value={draft.variantImages[a.id]?.[v]} photos={photos} onChange={url => setImage(a.id, v, url)} /></div>
                </div>)}
              </div>}
            </div>;
          })}
        </section>}

        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.active} onChange={e => setDraft({ ...draft, active: e.target.checked })} /> نشط</label>
        <Button onClick={save} disabled={busy}>{busy ? 'جاري الحفظ…' : 'حفظ'}</Button>
      </fieldset>
    </SheetContent>
  </Sheet>;
}
