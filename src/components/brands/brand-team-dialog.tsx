'use client';
// «الفريق» في صفحة البراندات: مين أساسي ومين مساعد في البراند ده. بيعدّل نفس الحقول اللي بيعدّلها
// تاب «البراندات» في صفحة المستخدم (allowedBrands + assistantBrands) ومن نفس الـAPI، فالسجل واحد.
import { useEffect, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { BrandRoleControl } from '@/components/users/brand-role-control';
import { brandRole, brandScopeChanges, readBrandScope, setBrandRole, type BrandScope } from '@/lib/brands/brand-roles';
import type { Brand } from '@/lib/brands/registry';

type Row = { uid: string; name: string; before: BrandScope; after: BrandScope };

export function BrandTeamDialog({ brand, allBrandIds, onOpenChange }: {
  brand: Brand | null;
  allBrandIds: string[];
  onOpenChange: (open: boolean) => void;
}) {
  const firestore = useFirestore();
  const { toast } = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (!brand || !firestore) return;
    let active = true;
    setRows(null); setReason(''); setLoadError('');
    // Only active moderators are ever distributed to — managers see every brand anyway.
    getDocs(query(collection(firestore, 'users'), where('role', '==', 'moderator'), where('isActive', '==', true)))
      .then((snap) => {
        if (!active) return;
        setRows(snap.docs
          .map((d) => {
            const scope = readBrandScope(d.data());
            return { uid: d.id, name: String(d.data().name || d.id), before: scope, after: scope };
          })
          .sort((a, b) => a.name.localeCompare(b.name, 'ar')));
      })
      .catch((e) => { if (active) setLoadError((e as Error).message); });
    return () => { active = false; };
  }, [brand, firestore]);

  if (!brand) return null;
  const changed = (rows || []).filter((r) => Object.keys(brandScopeChanges(r.before, r.after)).length > 0);
  const counts = (rows || []).reduce((acc, r) => { acc[brandRole(r.after, brand.id)] += 1; return acc; }, { off: 0, primary: 0, assistant: 0 });

  const update = (uid: string, next: ReturnType<typeof setBrandRole>) => {
    if ('error' in next) { toast({ variant: 'destructive', title: 'مينفعش', description: next.error }); return; }
    setRows((rs) => (rs || []).map((r) => (r.uid === uid ? { ...r, after: next } : r)));
  };

  const save = async () => {
    if (!changed.length) return;
    if (!reason.trim()) { toast({ variant: 'destructive', title: 'اكتب سبب التعديل' }); return; }
    setSaving(true);
    const failed: string[] = [];
    for (const r of changed) {
      try {
        const res = await apiFetch('/api/admin/users/' + encodeURIComponent(r.uid) + '/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ changes: brandScopeChanges(r.before, r.after), reason: `فريق ${brand.label}: ${reason.trim()}` }),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || String(res.status));
        setRows((rs) => (rs || []).map((x) => (x.uid === r.uid ? { ...x, before: x.after } : x)));
      } catch (e) {
        failed.push(`${r.name} (${(e as Error).message})`);
      }
    }
    setSaving(false);
    if (failed.length) toast({ variant: 'destructive', title: 'اتحفظ جزء بس', description: 'ما اتحفظش: ' + failed.join('، ') });
    else { toast({ title: 'اتحفظ ✓', description: `اتعدّل ${changed.length} من الفريق` }); onOpenChange(false); }
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !saving) onOpenChange(false); }}>
      <DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto bg-surface border-border text-text rounded-2xl sm:max-w-2xl">
        <DialogHeader><DialogTitle>فريق {brand.label}</DialogTitle></DialogHeader>
        <p className="text-xs text-text-muted">
          <b>أساسي</b>: بياخد دوره كامل · <b>مساعد</b>: بياخد عميل جديد واحد كل كام دورة (الدورة = كل أساسي متاح ياخد عميل) · <b>مقفول</b>: مش بيتوزع عليه.
          نفس الإعداد اللي في تاب «البراندات» في صفحة كل موظف.
        </p>
        {Array.isArray(brand.whoReplies) && (
          <p className="text-xs text-warning">⚠️ البراند ده عليه قايمة «من يرد» متحددة في إعداداته — اللي مش فيها مش هيتوزع عليه حتى لو أساسي.</p>
        )}
        {loadError && <p role="alert" className="text-sm text-danger">{loadError}</p>}
        {!rows && !loadError && <p className="py-6 text-center text-sm text-text-muted">بيحمّل…</p>}
        {rows && (
          <>
            <p className="text-xs font-medium">أساسيين: {counts.primary} · مساعدين: {counts.assistant} · مقفول: {counts.off}</p>
            <div className="divide-y divide-border rounded-md border border-border">
              {rows.map((r) => (
                <div key={r.uid} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 truncate text-sm font-medium">{r.name}</span>
                  <BrandRoleControl
                    label={r.name}
                    role={brandRole(r.after, brand.id)}
                    ratio={r.after.assistantBrands[brand.id] ?? 4}
                    disabled={saving}
                    onRole={(role) => update(r.uid, setBrandRole(r.after, brand.id, role, allBrandIds))}
                    onRatio={(n) => update(r.uid, setBrandRole(r.after, brand.id, 'assistant', allBrandIds, n))}
                  />
                </div>
              ))}
            </div>
            {changed.length > 0 && (
              <label className="block space-y-1 text-sm">
                سبب التعديل (مطلوب)
                <Input value={reason} disabled={saving} onChange={(e) => setReason(e.target.value)} />
              </label>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>إلغاء</Button>
              <Button disabled={saving || !changed.length} onClick={save}>{saving ? 'بيحفظ…' : `حفظ${changed.length ? ` (${changed.length})` : ''}`}</Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
