'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import type { Brand } from '@/lib/brands/registry';
import { toBrandEditPayload } from '@/lib/brands/mutations';
import { BrandTeamPanel } from '@/components/brands/brand-team-panel';
import { Section, StateViews, StatusBadge } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';

type Channel = Brand['channels'][number] & { label: string; status?: string };
const SESSION_STATUS: Record<string, string> = { WORKING: 'متصل', SCAN_QR_CODE: 'محتاج مسح QR', STARTING: 'بيشتغل', STOPPED: 'متوقف', FAILED: 'واقع' };
export default function BrandChannelsPage() {
  const { brandId } = useParams<{ brandId: string }>(); const { user } = useUser();
  const [brands, setBrands] = useState<Brand[]>([]); const [channels, setChannels] = useState<Channel[]>([]);
  const [brand, setBrand] = useState<Brand | null>(null); const [selected, setSelected] = useState<Brand['channels']>([]);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  useEffect(() => {
    if (user?.role !== 'admin') return;
    let active = true; setBrand(null); setError(''); setNotice('');
    apiFetch('/api/brands').then(async r => {
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      const b = d.brands.find((b: Brand) => b.id === brandId); if (!b) throw new Error('البراند غير موجود');
      if (active) { setBrands(d.brands); setChannels(d.channels); setBrand(b); setSelected(b.channels); }
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [brandId, user?.uid, user?.role]);
  async function save(resetReplies = false) {
    if (!brand || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const data = toBrandEditPayload(brand, resetReplies ? { whoReplies: 'all' } : { channels: selected });
      const r = await apiFetch('/api/brands', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: brandId, action: 'edit', data }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      const next = { ...brand, ...data }; setBrand(next);
      setBrands(bs => bs.map(b => b.id === brandId ? next : { ...b, channels: b.channels.filter(c => !next.channels.some(n => n.id === c.id && n.type === c.type)) }));
      setNotice('اتحفظت التغييرات');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  if (user?.role !== 'admin') return <Unauthorized />;
  return <div className="space-y-5"><StateViews loading={!brand && !error} error={error} />{notice && <p role="status" className="text-success">{notice}</p>}
    {brand && <><Section title="الأرقام والقنوات"><div className="space-y-3">
      <p className="text-sm text-warning">اختيار قناة بينقلها من البراند الحالي للبراند ده. الخطوط الرسمية للقراءة بس.</p>
      {channels.map(c => { const owner = brands.find(b => b.channels.some(n => n.type === c.type && n.id === c.id)); return <label key={c.type + ':' + c.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-sm">
        <input type="checkbox" className="accent-primary" disabled={busy || c.type === 'official'} checked={selected.some(n => n.type === c.type && n.id === c.id)} onChange={e => setSelected(cs => e.target.checked ? [...cs, { type: c.type, id: c.id }] : cs.filter(n => n.type !== c.type || n.id !== c.id))} />
        <span className="min-w-0 break-words font-medium">{c.label}</span><span className="text-text-muted">{owner ? 'البراند الحالي: ' + owner.label : 'مش مربوط ببراند'}</span>
        {c.type === 'gateway' && <StatusBadge label={SESSION_STATUS[c.status || ''] || c.status || 'غير معروف'} variant={c.status === 'WORKING' ? 'success' : 'warning'} />}
      </label>; })}
      <Button disabled={busy} onClick={() => save()}>حفظ القنوات</Button>
    </div></Section>
    <Section title="الفريق">{Array.isArray(brand.whoReplies) && <div className="mb-4"><Button variant="outline" disabled={busy} onClick={() => save(true)}>رجّعها لكل الفريق</Button></div>}<BrandTeamPanel key={brandId} brand={brand} allBrandIds={brands.map(b => b.id)} /></Section></>}
  </div>;
}
