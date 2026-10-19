'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { type Brand, brandTracksStock } from '@/lib/brands/registry';
import { Section, StateViews } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export default function BrandSettingsPage() {
  const { brandId } = useParams<{ brandId: string }>(); const { user } = useUser();
  const [brand, setBrand] = useState<Brand | null>(null); const [draft, setDraft] = useState<Brand | null>(null);
  const [lines, setLines] = useState(''); const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  useEffect(() => {
    if (user?.role !== 'admin') return;
    let active = true; setBrand(null); setDraft(null); setError(''); setNotice(''); setReason('');
    apiFetch('/api/brands').then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error); const b = d.brands.find((b: Brand) => b.id === brandId); if (!b) throw new Error('البراند غير موجود'); if (active) { setBrand(b); setDraft(b); setLines(b.serviceLines.join('، ')); } }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [brandId, user?.uid, user?.role]);
  async function save(action: 'edit' | 'stop' | 'reactivate') {
    if (!brand || !draft || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const data = { label: draft.label, color: draft.color, logo: draft.logo || '', kind: draft.kind, ...(typeof draft.hasInventory === 'boolean' ? { hasInventory: draft.hasInventory } : {}), defaultDepositPercent: draft.defaultDepositPercent, serviceLines: lines.split(/[,،]/).map(s => s.trim()).filter(Boolean), features: { quickReplies: draft.features.quickReplies, mediaLibrary: draft.features.mediaLibrary, registerSale: draft.features.registerSale } };
      const r = await apiFetch('/api/brands', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: brandId, action, ...(action === 'edit' ? { data } : { reason }) }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      if (action === 'edit') { const next = { ...brand, ...data, features: { ...brand.features, ...data.features } }; setBrand(next); setDraft(next); }
      else { const status = action === 'stop' ? 'stopped' : 'active'; setBrand({ ...brand, status }); setDraft({ ...draft, status }); setReason(''); }
      setNotice('اتحفظت التغييرات');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); void save('edit'); };
  if (user?.role !== 'admin') return <Unauthorized />;
  return <div className="space-y-5"><StateViews loading={!draft && !error} error={error} />{notice && <p role="status" className="text-success">{notice}</p>}
    {draft && <><Section title="الأساسيات"><form onSubmit={submit}><fieldset disabled={busy} className="space-y-4">
      <label className="block space-y-1">الاسم<Input required maxLength={200} value={draft.label} onChange={e => setDraft({ ...draft, label: e.target.value })} /></label>
      <label className="block space-y-1">اللون<Input type="color" className="block h-10 w-20 cursor-pointer p-1" value={draft.color} onChange={e => setDraft({ ...draft, color: e.target.value })} /></label>
      <label className="block space-y-1">رابط الشعار<Input type="url" dir="ltr" value={draft.logo || ''} onChange={e => setDraft({ ...draft, logo: e.target.value })} /></label>
      <label className="block space-y-1">النوع<select className="block w-full rounded-lg border border-border bg-surface p-2" value={draft.kind} onChange={e => setDraft({ ...draft, kind: e.target.value as Brand['kind'] })}><option value="service">خدمة</option><option value="product">منتج</option></select></label>
      <p className="text-sm text-text-muted">لو الكتالوج فيه أصناف من النوع التاني، تغيير النوع هيترفض.</p>
      {draft.kind === 'product' && <div className="space-y-2"><label className="flex min-h-10 items-center gap-2"><input type="checkbox" className="accent-primary" checked={brandTracksStock(draft)} onChange={e => setDraft({ ...draft, hasInventory: e.target.checked })} />البراند ده بيعدّ مخزون؟</label><p className="text-sm text-text-muted">لو شغّال، الطلبات بتاخد من الرصيد وشاشات المخزون بتظهر. لو مقفول، الطلبات مش بتلمس المخزون.</p></div>}
      <label className="block space-y-1">الديبوزت الافتراضي ٪<Input type="number" required min={0} max={100} value={draft.defaultDepositPercent} onChange={e => setDraft({ ...draft, defaultDepositPercent: Number(e.target.value) })} /></label>
      {draft.kind === 'service' && <label className="block space-y-1">خطوط الخدمة (مفصولة بفاصلة)<Input value={lines} onChange={e => setLines(e.target.value)} /></label>}
      <fieldset className="space-y-2"><legend>ميزات المحادثة</legend>{([['quickReplies', 'ردود سريعة'], ['mediaLibrary', 'مكتبة الميديا'], ['registerSale', 'تسجيل بيع']] as const).map(([key, label]) => <label key={key} className="flex min-h-10 items-center gap-2"><input type="checkbox" className="accent-primary" checked={!!draft.features[key]} onChange={e => setDraft({ ...draft, features: { ...draft.features, [key]: e.target.checked } })} />{label}</label>)}</fieldset>
      <Button type="submit" disabled={busy}>{busy ? 'بيحفظ…' : 'حفظ'}</Button>
    </fieldset></form></Section>
    <Section title="الحالة"><form className="space-y-3" onSubmit={e => { e.preventDefault(); void save(brand?.status === 'stopped' ? 'reactivate' : 'stop'); }}><label className="block space-y-1">سبب {brand?.status === 'stopped' ? 'إعادة التفعيل' : 'الإيقاف'} (مطلوب)<Input required disabled={busy} value={reason} onChange={e => setReason(e.target.value)} /></label><Button type="submit" variant="outline" disabled={busy || !reason.trim()}>{brand?.status === 'stopped' ? 'إعادة تفعيل' : 'إيقاف البراند'}</Button></form></Section></>}
  </div>;
}
