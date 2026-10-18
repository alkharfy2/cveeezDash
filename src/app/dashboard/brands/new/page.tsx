'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { normalizeBrand, type Brand } from '@/lib/brands/registry';
import { toBrandEditPayload } from '@/lib/brands/mutations';
import { PageHeader, StateViews } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const palette = ['#06B6D4', '#F59E0B', '#10B981', '#EC4899', '#64748B'];
export default function NewBrandPage() {
  const { user } = useUser(); const router = useRouter();
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<Brand['kind']>('service');
  const [color, setColor] = useState(palette[0]);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = crypto.getRandomValues(new Uint32Array(6));
    const id = 'brand-' + Array.from(bytes, n => chars[n % chars.length]).join('');
    try {
      const r = await apiFetch('/api/brands', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, action: 'add', data: toBrandEditPayload(normalizeBrand(id), { label: label.trim(), kind, color }) }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      router.push('/dashboard/brands/' + id + '/settings?setup=1');
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  if (user?.role !== 'admin') return <Unauthorized />;
  return <main dir="rtl" className="mx-auto max-w-2xl space-y-5 p-4 text-start text-text sm:p-6"><PageHeader title="إضافة براند" /><StateViews error={error} />
    <form onSubmit={submit} className="space-y-5"><fieldset disabled={busy} className="space-y-5">
      <label className="block space-y-1">الاسم<Input required maxLength={200} value={label} onChange={e => setLabel(e.target.value)} /></label>
      <fieldset className="grid gap-3 sm:grid-cols-2"><legend className="mb-2">النوع</legend>{(['service', 'product'] as const).map(k => <label key={k} className="space-y-2 rounded-xl border border-border bg-surface p-4"><span className="flex gap-2"><input className="accent-primary" type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} />{k === 'service' ? 'خدمة' : 'منتج'}</span><p className="text-sm text-text-muted">{k === 'service' ? 'باقات وخدمات بتتعمل للعميل.' : 'أصناف بتتباع وممكن تعدّ مخزونها.'}</p></label>)}</fieldset>
      <label className="block space-y-1">اللون<Input type="color" value={color} onChange={e => setColor(e.target.value)} /></label>
      <div className="flex gap-2">{palette.map(c => <button key={c} type="button" aria-label={'اختيار اللون ' + c} className="h-8 min-h-0 w-8 rounded-full border border-border" style={{ backgroundColor: c }} onClick={() => setColor(c)} />)}</div>
      <Button type="submit" disabled={busy || !label.trim()}>{busy ? 'بيضيف…' : 'إضافة وبدء الإعداد'}</Button>
    </fieldset></form>
  </main>;
}
