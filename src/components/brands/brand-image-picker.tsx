'use client';
import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';

export type BrandImageFolder = { id: string; name: string; brandScope: string; coverUrl?: string | null; itemCount: number };
type ImageItem = { id: string; name: string; r2Url: string; mimeType: string };
export async function loadBrandImageFolders(brandId: string): Promise<BrandImageFolder[]> {
  const r = await apiFetch('/api/media-library/folders?scope=' + encodeURIComponent(brandId));
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'تعذر تحميل فولدرات الصور');
  return (d.folders as BrandImageFolder[]).filter(f => f.brandScope === brandId);
}
export function BrandImagePicker({ brandId, value, onChange }: { brandId: string; value: string | null; onChange: (url: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [folders, setFolders] = useState<BrandImageFolder[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const [images, setImages] = useState<ImageItem[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const cache = useRef(new Map<string, ImageItem[]>());
  const folderCache = useRef<BrandImageFolder[] | null>(null);
  useEffect(() => { setOpen(false); setFolder(null); setFolders([]); setImages([]); cache.current.clear(); folderCache.current = null; }, [brandId]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true); setError('');
    const work = folder ? (async () => {
      if (cache.current.has(folder)) return cache.current.get(folder)!;
      const r = await apiFetch('/api/media-library?scope=' + encodeURIComponent(brandId) + '&folderId=' + encodeURIComponent(folder));
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'تعذر تحميل الصور');
      const items = (d.items as ImageItem[]).filter(i => i.mimeType.startsWith('image/'));
      cache.current.set(folder, items); return items;
    })().then(items => { if (active) setImages(items); }) : (folderCache.current ? Promise.resolve(folderCache.current) : loadBrandImageFolders(brandId)).then(items => { if (active) { folderCache.current = items; setFolders(items); } });
    void work.catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, folder, brandId]);
  return <div className="min-w-0 space-y-2">
    {value && <img src={value} alt="صورة العرض" className="h-20 w-20 rounded-lg object-cover" />}
    <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" onClick={() => setOpen(!open)}>اختار صورة</Button><Button type="button" size="sm" variant="ghost" onClick={() => { onChange(null); setOpen(false); }}>بدون صورة</Button></div>
    {open && <div className="space-y-2 rounded-lg border border-border p-2">
      <div className="flex flex-wrap gap-2">{folder && <Button type="button" size="sm" variant="ghost" className="min-h-0" onClick={() => setFolder(null)}>رجوع للفولدرات</Button>}<Button type="button" size="sm" variant="ghost" className="min-h-0" onClick={() => setOpen(false)}>قفل</Button></div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}{loading ? <p>بنحمّل الصور…</p> : <div className="grid keep-grid-2 grid-cols-2 gap-2 max-h-72 overflow-auto">
        {folder ? images.map(i => <button type="button" key={i.id} className="min-h-0 min-w-0 rounded border border-border p-1" onClick={() => { onChange(i.r2Url); setOpen(false); }}><img loading="lazy" src={i.r2Url} alt={i.name} className="h-24 w-full object-cover" /><span className="block truncate text-xs">{i.name}</span></button>) : folders.map(f => <button type="button" key={f.id} className="min-h-0 min-w-0 rounded border border-border p-2 text-start" onClick={() => setFolder(f.id)}>{f.coverUrl && <img loading="lazy" src={f.coverUrl} alt="" className="h-16 w-full object-cover" />}<span className="block break-words text-sm">{f.name} ({f.itemCount})</span></button>)}
      </div>}{!loading && !(folder ? images : folders).length && <p className="text-sm">مفيش صور هنا</p>}
    </div>}
  </div>;
}
