'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, DataTable, StatusBadge, Section } from '@/components/ds';
import { EmptyState as GridEmptyState, StateViews } from '@/components/ds';
import { Inbox as GridInbox } from 'lucide-react';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { normalizeBrand, type Brand } from '@/lib/brands/registry';
import { BrandTeamDialog } from '@/components/brands/brand-team-dialog';
type Channel = { type: 'official' | 'gateway' | 'messenger'; id: string; label: string };
export default function BrandsPage() {
  const { user } = useUser();
  const [brands, setBrands] = useState<Brand[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [draft, setDraft] = useState<Brand | null>(null);
  const [team, setTeam] = useState<Brand | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  async function load() {
    setLoading(true);
    try {
      const r = await apiFetch('/api/brands'); const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setBrands(d.brands); setChannels(d.channels);
    } finally { setLoading(false); }
  }
  useEffect(() => { if (user?.role === 'admin') void load().catch(e => setError(e.message)); }, [user?.uid, user?.role]);
  async function mutate(id: string, action: string, data?: Brand) {
    const reason = action === 'stop' || action === 'reactivate' ? window.prompt('سبب ' + (action === 'stop' ? 'الإيقاف' : 'إعادة التفعيل') + ' (مطلوب)') : '';
    if ((action === 'stop' || action === 'reactivate') && !reason?.trim()) return;
    setBusy(true); setError('');
    try {
      const r = await apiFetch('/api/brands', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, action, data, reason }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      setDraft(null); await load();
    } catch(e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  if (user?.role !== 'admin') return <Unauthorized />;
  return <main dir="rtl" className="p-4 sm:p-6 space-y-5 text-text text-start">
    <PageHeader title="البراندات" actions={<Button disabled={busy} onClick={() => { setAdding(true); setDraft(normalizeBrand('')); }}>إضافة براند</Button>} />
    <StateViews error={error} />
    <DataTable loading={loading || busy} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} data={brands} rowKey={b => b.id} columns={[
      { header: 'البراند', cell: b => <span style={{ color: b.color }}>{b.label}</span> },
      { header: 'الحالة', cell: b => <StatusBadge label={b.status === 'stopped' ? 'موقوف' : 'نشط'} variant={b.status === 'stopped' ? 'warning' : 'success'} /> },
      { header: 'القنوات', cell: b => b.channels.map(c => c.type + ': ' + (channels.find(n => n.type === c.type && n.id === c.id)?.label || c.id)).join('، ') },
      { header: 'الصفحات', cell: b => <div className="flex gap-2"><Link href={'/dashboard/brands/' + encodeURIComponent(b.id)}>لوحة</Link><Link href={'/dashboard/brands/catalog?brand=' + encodeURIComponent(b.id)}>كتالوج</Link><Link href={'/dashboard/brands/forms?brand=' + encodeURIComponent(b.id)}>أسئلة</Link><Link href={'/dashboard/brands/' + encodeURIComponent(b.id) + '/ads'}>إعلانات</Link><Link href={'/dashboard/brands/' + encodeURIComponent(b.id) + '/follow-up'}>متابعة</Link><Link href={'/dashboard/brands/' + encodeURIComponent(b.id) + '/audiences'}>استبعاد</Link></div> },
      { header: 'إجراءات', cell: b => <div className="flex gap-2"><Button disabled={busy} variant="outline" onClick={() => setTeam(b)}>الفريق</Button><Button disabled={busy} onClick={() => { setAdding(false); setDraft(b); }}>تعديل</Button><Button disabled={busy} variant="outline" onClick={() => mutate(b.id, b.status === 'stopped' ? 'reactivate' : 'stop')}>{b.status === 'stopped' ? 'إعادة تفعيل' : 'إيقاف'}</Button></div> }
    ]} mobileCardFallback={b => (
      <div className="bg-surface rounded-xl border border-border p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-bold text-base" style={{ color: b.color }}>{b.label}</span>
          <StatusBadge label={b.status === 'stopped' ? 'موقوف' : 'نشط'} variant={b.status === 'stopped' ? 'warning' : 'success'} />
        </div>
        <div className="text-xs text-text-muted break-words">{b.channels.map(c => c.type + ': ' + (channels.find(n => n.type === c.type && n.id === c.id)?.label || c.id)).join('، ')}</div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
          <div className="flex flex-wrap gap-3 text-xs text-primary font-medium [&>a]:min-h-10 [&>a]:inline-flex [&>a]:items-center">
            <Link href={'/dashboard/brands/' + encodeURIComponent(b.id)}>لوحة</Link>
            <Link href={'/dashboard/brands/catalog?brand=' + encodeURIComponent(b.id)}>كتالوج</Link>
            <Link href={'/dashboard/brands/forms?brand=' + encodeURIComponent(b.id)}>أسئلة</Link>
            <Link href={'/dashboard/brands/' + encodeURIComponent(b.id) + '/ads'}>إعلانات</Link>
            <Link href={'/dashboard/brands/' + encodeURIComponent(b.id) + '/follow-up'}>متابعة</Link>
            <Link href={'/dashboard/brands/' + encodeURIComponent(b.id) + '/audiences'}>استبعاد</Link>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} variant="outline" onClick={() => setTeam(b)}>الفريق</Button><Button disabled={busy} onClick={() => { setAdding(false); setDraft(b); }}>تعديل</Button>
            <Button disabled={busy} variant="outline" onClick={() => mutate(b.id, b.status === 'stopped' ? 'reactivate' : 'stop')}>{b.status === 'stopped' ? 'إعادة تفعيل' : 'إيقاف'}</Button>
          </div>
        </div>
      </div>
    )} />
    <BrandTeamDialog brand={team} allBrandIds={brands.map(b => b.id)} onOpenChange={v => { if (!v) setTeam(null); }} />
    <Dialog open={!!draft} onOpenChange={v => { if (!v && !busy) setDraft(null); }}><DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto bg-surface border-border text-text rounded-2xl"><DialogHeader><DialogTitle>{adding ? 'إضافة براند' : 'تعديل البراند'}</DialogTitle></DialogHeader>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {draft && <div className="space-y-3">
        <label>المعرف<Input disabled={!adding || busy} value={draft.id} onChange={e => setDraft({ ...draft, id: e.target.value })} /></label>
        <label>الاسم<Input value={draft.label} onChange={e => setDraft({ ...draft, label: e.target.value })} /></label>
        <label>اللون<Input type="color" value={draft.color} onChange={e => setDraft({ ...draft, color: e.target.value })} /></label>
        <label>رابط الشعار<Input value={draft.logo || ''} onChange={e => setDraft({ ...draft, logo: e.target.value })} /></label>
        <label>النوع<select value={draft.kind} onChange={e => setDraft({ ...draft, kind: e.target.value as Brand['kind'] })}><option value="service">خدمة</option><option value="product">منتج</option></select></label>
        <label>الديبوزت الافتراضي ٪<Input type="number" min={0} max={100} value={draft.defaultDepositPercent} onChange={e => setDraft({ ...draft, defaultDepositPercent: Number(e.target.value) })} /></label>
        <label>خطوط الخدمة (فاصلة)<Input value={draft.serviceLines.join('، ')} onChange={e => setDraft({ ...draft, serviceLines: e.target.value.split(/[,،]/).map(s => s.trim()).filter(Boolean) })} /></label>
        <label>من يرد (all أو معرفات بفاصلة)<Input value={draft.whoReplies === 'all' ? 'all' : draft.whoReplies.join(',')} onChange={e => setDraft({ ...draft, whoReplies: e.target.value === 'all' ? 'all' : e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} /></label>
        <Section className="rounded-xl" title="ميزات المحادثة">{Object.entries(draft.features).map(([key, value]) => <label key={key} className="flex items-center gap-2 min-h-10"><input type="checkbox" className="accent-primary" checked={value} onChange={e => setDraft({ ...draft, aiEnabled: key === 'aiSuggestions' ? e.target.checked : draft.aiEnabled, features: { ...draft.features, [key]: e.target.checked } })} /> {({ quickReplies: 'ردود سريعة', mediaLibrary: 'مكتبة الميديا', registerSale: 'تسجيل بيع', aiSuggestions: 'اقتراحات المساعد' } as Record<string,string>)[key] || key}</label>)}</Section>
        <Section className="rounded-xl" title="القنوات والأرقام">{channels.map(c => <label key={c.type + c.id} className="flex items-center gap-2 min-h-10"><input type="checkbox" className="accent-primary" disabled={c.type === 'official' || busy} checked={draft.channels.some(n => n.type === c.type && n.id === c.id)} onChange={e => setDraft({ ...draft, channels: e.target.checked ? [...draft.channels, { type: c.type, id: c.id }] : draft.channels.filter(n => n.type !== c.type || n.id !== c.id) })} /> {c.label} ({c.type})</label>)}<p className="text-text-muted">الخطوط الرسمية للقراءة فقط. اختيار قناة ينقل ربطها لهذا البراند.</p></Section>
        <Button disabled={busy} onClick={() => mutate(draft.id, adding ? 'add' : 'edit', draft)}>حفظ</Button>
      </div>}
    </DialogContent></Dialog>
  </main>;
}
