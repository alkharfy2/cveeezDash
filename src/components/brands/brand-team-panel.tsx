'use client';
import { useEffect, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { BrandRoleControl } from '@/components/users/brand-role-control';
import { brandRole, brandScopeChanges, readBrandScope, setBrandRole, type BrandScope } from '@/lib/brands/brand-roles';
import type { Brand } from '@/lib/brands/registry';

type Row = { uid: string; name: string; before: BrandScope; after: BrandScope };

export function BrandTeamPanel({ brand, allBrandIds }: { brand: Brand; allBrandIds: string[] }) {
  const firestore = useFirestore();
  const { toast } = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const brandId = brand.id;

  useEffect(() => {
    if (!firestore) return;
    let active = true;
    setRows(null); setReason(''); setLoadError('');
    // A single-field query avoids needing a composite index; inactive staff never receive customers.
    getDocs(query(collection(firestore, 'users'), where('role', '==', 'moderator')))
      .then(snap => {
        if (!active) return;
        setRows(snap.docs.filter(d => d.data().isActive === true).map(d => {
          const scope = readBrandScope(d.data());
          return { uid: d.id, name: String(d.data().name || d.id), before: scope, after: scope };
        }).sort((a, b) => a.name.localeCompare(b.name, 'ar')));
      }).catch(e => { if (active) setLoadError((e as Error).message); });
    return () => { active = false; };
  }, [brandId, firestore]);

  const changed = (rows || []).filter(r => Object.keys(brandScopeChanges(r.before, r.after)).length > 0);
  const counts = (rows || []).reduce((acc, r) => { acc[brandRole(r.after, brandId)] += 1; return acc; }, { off: 0, primary: 0, assistant: 0 });
  const update = (uid: string, next: ReturnType<typeof setBrandRole>) => {
    if ('error' in next) { toast({ variant: 'destructive', title: 'مينفعش', description: next.error }); return; }
    setRows(rs => (rs || []).map(r => r.uid === uid ? { ...r, after: next } : r));
  };
  async function save() {
    if (!changed.length || saving) return;
    if (!reason.trim()) { toast({ variant: 'destructive', title: 'اكتب سبب التعديل' }); return; }
    setSaving(true);
    const failed: string[] = [];
    for (const r of changed) {
      try {
        const res = await apiFetch('/api/admin/users/' + encodeURIComponent(r.uid) + '/profile', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ changes: brandScopeChanges(r.before, r.after), reason: `فريق ${brand.label}: ${reason.trim()}` }),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || String(res.status));
        setRows(rs => (rs || []).map(x => x.uid === r.uid ? { ...x, before: r.after } : x));
      } catch (e) { failed.push(`${r.name} (${(e as Error).message})`); }
    }
    setSaving(false);
    if (failed.length) toast({ variant: 'destructive', title: 'اتحفظ جزء بس', description: 'ما اتحفظش: ' + failed.join('، ') });
    else { toast({ title: 'اتحفظ ✓', description: `اتعدّل ${changed.length} من الفريق` }); setReason(''); }
  }
  return <div className="space-y-4">
    <p className="text-sm text-text-muted">الموظف اللي مش متحدد له براندات بيستلم كل البراندات</p>
    <p className="text-xs text-text-muted"><b>أساسي</b>: بياخد دوره كامل · <b>مساعد</b>: بياخد عميل جديد واحد كل كام دورة (الدورة = كل أساسي متاح ياخد عميل) · <b>مقفول</b>: مش بيتوزع عليه. نفس الإعداد اللي في تاب «البراندات» في صفحة كل موظف.</p>
    {Array.isArray(brand.whoReplies) && <p className="text-xs text-warning">⚠️ البراند ده عليه قايمة «من يرد» متحددة في إعداداته — اللي مش فيها مش هيتوزع عليه حتى لو أساسي.</p>}
    {loadError && <p role="alert" className="text-sm text-danger">{loadError}</p>}
    {!rows && !loadError && <p role="status" className="text-sm text-text-muted">بيحمّل…</p>}
    {rows && <>
      <p className="text-xs font-medium">أساسيين: {counts.primary} · مساعدين: {counts.assistant} · مقفول: {counts.off}</p>
      {!rows.length && <p className="text-sm text-text-muted">مفيش موظفين نشطين.</p>}
      <div className="max-h-[32rem] divide-y divide-border overflow-auto rounded-md border border-border">
        {rows.map(r => <div key={r.uid} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <span className="min-w-0 truncate text-sm font-medium">{r.name}</span>
          <BrandRoleControl label={r.name} role={brandRole(r.after, brandId)} ratio={r.after.assistantBrands[brandId] ?? 4} disabled={saving}
            onRole={role => update(r.uid, setBrandRole(r.after, brandId, role, allBrandIds))}
            onRatio={n => update(r.uid, setBrandRole(r.after, brandId, 'assistant', allBrandIds, n))} />
        </div>)}
      </div>
      {changed.length > 0 && <label className="block space-y-1 text-sm">سبب التعديل (مطلوب)<Input required value={reason} disabled={saving} onChange={e => setReason(e.target.value)} /></label>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={saving || !changed.length} onClick={() => { setRows(rs => rs?.map(r => ({ ...r, after: r.before })) || null); setReason(''); }}>إلغاء التغييرات</Button>
        <Button disabled={saving || !changed.length || !reason.trim()} onClick={save}>{saving ? 'بيحفظ…' : `حفظ${changed.length ? ` (${changed.length})` : ''}`}</Button>
      </div>
    </>}
  </div>;
}
