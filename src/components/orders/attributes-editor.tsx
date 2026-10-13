'use client';
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { StateViews } from '@/components/ds';
import { apiFetch } from '@/lib/api-client';
import { ATTRIBUTE_ROLES, MAX_VARIANT_ATTRIBUTES, roleHints, roleLabels, roleTypes, typeLabels, type AttributeRole, type BrandAttribute, type BrandAttributes } from '@/lib/orders/attributes';
import { Field, NativeSelect } from './fields';

const newId = () => 'a' + crypto.randomUUID().slice(0, 8);
const split = (s: string) => s.split(/[,،]/).map(v => v.trim()).filter(Boolean);

/** The brand's item template: which properties every item has, and the units it is sold in. */
export function AttributesEditor({ brand, template, open, onOpenChange, onSaved }: { brand: string; template: BrandAttributes; open: boolean; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  const [draft, setDraft] = useState(template);
  const [optionsText, setOptionsText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setDraft(template); setError('');
    setOptionsText(Object.fromEntries(template.attributes.map(a => [a.id, a.options.join('، ')])));
  }, [open, template]);
  // Saved properties are archived, not removed: stock and item values are keyed by them.
  const saved = new Set(template.attributes.map(a => a.id));
  const live = draft.attributes.filter(a => !a.archived);
  const archived = draft.attributes.filter(a => a.archived);
  const patch = (id: string, change: Partial<BrandAttribute>) => setDraft(d => ({ ...d, attributes: d.attributes.map(a => a.id === id ? { ...a, ...change } : a) }));
  const move = (id: string, step: -1 | 1) => setDraft(d => {
    const list = [...d.attributes];
    const i = list.findIndex(a => a.id === id);
    let j = i + step;
    while (list[j]?.archived) j += step;
    if (j < 0 || j >= list.length) return d;
    [list[i], list[j]] = [list[j], list[i]];
    return { ...d, attributes: list };
  });
  const add = (role: AttributeRole) => setDraft(d => ({ ...d, attributes: [...d.attributes, { id: newId(), label: '', role, type: roleTypes[role][0], options: [], required: false, expiry: false, valueImages: false, archived: false }] }));
  const remove = (a: BrandAttribute) => saved.has(a.id) ? patch(a.id, { archived: true, expiry: false }) : setDraft(d => ({ ...d, attributes: d.attributes.filter(x => x.id !== a.id) }));
  async function save() {
    setBusy(true); setError('');
    try {
      const attributes = draft.attributes.map(a => ({ ...a, options: a.role === 'info' && a.type === 'choice' ? split(optionsText[a.id] || '') : [] }));
      const r = await apiFetch(`/api/brands/${brand}/catalog`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'attributes', attributes: { ...draft, attributes } }) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'تعذر الحفظ');
      onOpenChange(false); onSaved();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const hasExpiry = live.some(a => a.expiry);

  return <Sheet open={open} onOpenChange={v => { if (!busy) onOpenChange(v); }}>
    <SheetContent dir="rtl" className="w-full overflow-y-auto text-text sm:max-w-xl">
      <SheetHeader><SheetTitle>خصائص الأصناف</SheetTitle></SheetHeader>
      <p className="mt-1 text-sm text-text-muted">الخصائص دي بتظهر في كل صنف في البراند. الصنف اللي مش محتاج خاصية يسيبها فاضية.</p>
      <StateViews error={error} />
      <fieldset disabled={busy} className="mt-4 space-y-6">
        {ATTRIBUTE_ROLES.map(role => <section key={role} className="space-y-3">
          <div>
            <h3 className="font-semibold">{roleLabels[role]}</h3>
            <p className="text-xs text-text-muted">{roleHints[role]}</p>
          </div>
          {live.filter(a => a.role === role).map(a => <div key={a.id} className="space-y-3 rounded-lg border border-border p-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="اسم الخاصية"><Input value={a.label} placeholder={role === 'variant' ? 'اللون' : role === 'batch' ? 'تاريخ الصلاحية' : 'الخامة'} onChange={e => patch(a.id, { label: e.target.value })} /></Field>
              {role !== 'variant' && <Field label="النوع">
                <NativeSelect value={a.type} onChange={e => patch(a.id, { type: e.target.value as BrandAttribute['type'], expiry: false })}>
                  {roleTypes[role].map(t => <option key={t} value={t}>{typeLabels[t]}</option>)}
                </NativeSelect>
              </Field>}
            </div>
            {role === 'info' && a.type === 'choice' && <Field label="الاختيارات (افصل بفاصلة)"><Input value={optionsText[a.id] ?? ''} placeholder="قطن، شيفون، كريب" onChange={e => setOptionsText(o => ({ ...o, [a.id]: e.target.value }))} /></Field>}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={a.required} onChange={e => patch(a.id, { required: e.target.checked })} />{role === 'variant' ? 'كل صنف لازم يكون ليه قيم' : role === 'batch' ? 'مطلوبة مع كل توريد' : 'مطلوبة'}</label>
              {role === 'batch' && a.type === 'date' && <label className="flex items-center gap-2"><input type="checkbox" checked={a.expiry} onChange={e => setDraft(d => ({ ...d, attributes: d.attributes.map(x => x.id === a.id ? { ...x, expiry: e.target.checked } : { ...x, expiry: e.target.checked ? false : x.expiry }) }))} />ده تاريخ الصلاحية</label>}
              {role === 'variant' && <label className="flex items-center gap-2"><input type="checkbox" checked={a.valueImages} onChange={e => patch(a.id, { valueImages: e.target.checked })} />صورة لكل قيمة</label>}
              <span className="ms-auto flex gap-1">
                <Button type="button" size="icon" variant="ghost" aria-label="لأعلى" onClick={() => move(a.id, -1)}><ArrowUp className="h-4 w-4" /></Button>
                <Button type="button" size="icon" variant="ghost" aria-label="لأسفل" onClick={() => move(a.id, 1)}><ArrowDown className="h-4 w-4" /></Button>
                <Button type="button" size="sm" variant="outline" onClick={() => remove(a)}>{saved.has(a.id) ? 'أرشفة' : 'حذف'}</Button>
              </span>
            </div>
          </div>)}
          <Button type="button" variant="outline" size="sm" disabled={role === 'variant' && live.filter(a => a.role === 'variant').length >= MAX_VARIANT_ATTRIBUTES} onClick={() => add(role)}><Plus className="me-1 h-4 w-4" />إضافة {roleLabels[role]}</Button>
        </section>)}

        {hasExpiry && <Field label="نبّهني قبل انتهاء الصلاحية بكام يوم" hint="بيوصلك تنبيه على الجرس كل صباح بالأصناف اللي صلاحيتها قربت تخلص أو خلصت.">
          <Input type="number" min={1} max={365} value={draft.expiryAlertDays} onChange={e => setDraft(d => ({ ...d, expiryAlertDays: Number(e.target.value) }))} className="max-w-32" />
        </Field>}

        <section className="space-y-3">
          <div>
            <h3 className="font-semibold">وحدات القياس</h3>
            <p className="text-xs text-text-muted">كل صنف بيتباع بوحدة منهم، والسعر بيبقى للوحدة. الوحدة اللي بتقبل كسور تسمح بكمية زي 1.5.</p>
          </div>
          {draft.units.map(u => <div key={u.id} className="flex flex-wrap items-center gap-3">
            <Input value={u.label} aria-label="اسم الوحدة" className="max-w-40" onChange={e => setDraft(d => ({ ...d, units: d.units.map(x => x.id === u.id ? { ...x, label: e.target.value } : x) }))} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={u.decimals} onChange={e => setDraft(d => ({ ...d, units: d.units.map(x => x.id === u.id ? { ...x, decimals: e.target.checked } : x) }))} />تقبل كسور</label>
            <Button type="button" size="sm" variant="ghost" disabled={draft.units.length <= 1} onClick={() => setDraft(d => ({ ...d, units: d.units.filter(x => x.id !== u.id) }))}>حذف</Button>
          </div>)}
          <Button type="button" variant="outline" size="sm" onClick={() => setDraft(d => ({ ...d, units: [...d.units, { id: newId(), label: '', decimals: false }] }))}><Plus className="me-1 h-4 w-4" />إضافة وحدة</Button>
        </section>

        {!!archived.length && <details className="rounded-lg border border-border p-3 text-sm">
          <summary className="cursor-pointer font-medium">خصائص مؤرشفة ({archived.length})</summary>
          <ul className="mt-2 space-y-2">{archived.map(a => <li key={a.id} className="flex items-center justify-between gap-2">
            <span>{a.label} <span className="text-text-muted">— {roleLabels[a.role]}</span></span>
            <Button type="button" size="sm" variant="outline" onClick={() => patch(a.id, { archived: false })}>رجّعها</Button>
          </li>)}</ul>
        </details>}

        <Button onClick={save} disabled={busy}>{busy ? 'جاري الحفظ…' : 'حفظ الخصائص'}</Button>
      </fieldset>
    </SheetContent>
  </Sheet>;
}
