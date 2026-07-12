'use client';
import { apiFetch } from '@/lib/api-client';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { Loader2, Plus, Trash2, RefreshCw, ArrowLeft, FolderPlus, Upload, ImageIcon, ChevronLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import Link from 'next/link';

interface GwBrand { id: string; label: string }
interface Folder { id: string; name: string; coverUrl: string | null; itemCount: number }
interface Item { id: string; name: string; r2Url: string; mimeType: string }

// Compress an image client-side (<=1600px, jpeg 0.85) to stay under Vercel's 4.5MB body limit.
async function compress(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.size <= 1024 * 1024) return file;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      let { width, height } = img;
      const MAX = 1600;
      if (width > MAX) { height = (height * MAX) / width; width = MAX; }
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(file);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob((b) => resolve(b || file), 'image/jpeg', 0.85);
    };
    img.onerror = () => resolve(file);
    img.src = URL.createObjectURL(file);
  });
}

export default function CatalogPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const userRole = (user as { role?: string })?.role;
  const isAdmin = userRole === 'admin';

  const [brands, setBrands] = useState<GwBrand[]>([]);
  const [scope, setScope] = useState('');
  const [folders, setFolders] = useState<Folder[]>([]);
  const [openFolder, setOpenFolder] = useState<Folder | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creating, setCreating] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!userLoading && (!user || userRole !== 'admin')) router.push('/dashboard');
  }, [user, userLoading, userRole, router]);

  // load gateway brands once
  useEffect(() => {
    if (userRole !== 'admin') return;
    apiFetch('/api/waha/brands')
      .then((r) => r.json())
      .then((d) => {
        const bs: GwBrand[] = Array.isArray(d.brands) ? d.brands : [];
        setBrands(bs);
        setScope((cur) => cur || bs[0]?.id || '');
      })
      .catch(() => {});
  }, [userRole]);

  const loadFolders = useCallback(async (s: string) => {
    if (!s) return;
    setLoading(true); setMsg(null);
    try {
      const r = await apiFetch(`/api/media-library/folders?scope=${encodeURIComponent(s)}`);
      const d = await r.json();
      setFolders(Array.isArray(d.folders) ? d.folders : []);
    } catch { setMsg('تعذّر تحميل الفولدرات.'); }
    setLoading(false);
  }, []);

  useEffect(() => { if (scope) { setOpenFolder(null); loadFolders(scope); } }, [scope, loadFolders]);

  const loadItems = useCallback(async (folder: Folder) => {
    setLoading(true);
    try {
      const r = await apiFetch(`/api/media-library?scope=${encodeURIComponent(scope)}&folderId=${encodeURIComponent(folder.id)}`);
      const d = await r.json();
      setItems(Array.isArray(d.items) ? d.items : []);
    } catch { setMsg('تعذّر تحميل الصور.'); }
    setLoading(false);
  }, [scope]);

  const openFolderView = (f: Folder) => { setOpenFolder(f); setItems([]); loadItems(f); };

  const createFolder = async () => {
    const name = newFolderName.trim();
    if (!name || !scope) return;
    setCreating(true); setMsg(null);
    try {
      const r = await apiFetch('/api/media-library/folders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope, name }),
      });
      if (r.ok) { setNewFolderName(''); await loadFolders(scope); }
      else { const d = await r.json().catch(() => ({})); setMsg(d.error || 'فشل إنشاء الفولدر'); }
    } catch { setMsg('تعذّر الاتصال.'); }
    setCreating(false);
  };

  const deleteFolder = async (f: Folder) => {
    if (!confirm(`حذف فولدر "${f.name}" وكل صوره (${f.itemCount})؟`)) return;
    await apiFetch(`/api/media-library/folders?id=${encodeURIComponent(f.id)}`, { method: 'DELETE' });
    setOpenFolder(null);
    await loadFolders(scope);
  };

  const onUploadFiles = async (files: FileList | null) => {
    if (!files || !files.length || !openFolder) return;
    const arr = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (!arr.length) { setMsg('اختر صور فقط (JPG/PNG/WEBP).'); return; }
    setUploadProgress({ done: 0, total: arr.length });
    let fail = 0;
    for (let i = 0; i < arr.length; i++) {
      try {
        const blob = await compress(arr[i]);
        const fd = new FormData();
        fd.append('file', blob, arr[i].name);
        fd.append('name', arr[i].name.replace(/\.[^.]+$/, '').slice(0, 60) || `صورة ${i + 1}`);
        fd.append('tags', '');
        fd.append('scope', scope);
        fd.append('folderId', openFolder.id);
        const res = await apiFetch('/api/media-library/upload', { method: 'POST', body: fd });
        if (!res.ok) fail++; // apiFetch does NOT throw on 4xx/5xx → must inspect res.ok or drops are silent
      } catch { fail++; }
      setUploadProgress({ done: i + 1, total: arr.length });
    }
    setUploadProgress(null);
    if (fileRef.current) fileRef.current.value = '';
    setMsg(fail > 0
      ? `رُفعت ${arr.length - fail} من ${arr.length} — فشل ${fail} (غالبًا الحجم أكبر من 4MB أو نوع غير مدعوم: JPG/PNG/WEBP فقط).`
      : `تم رفع ${arr.length} صورة ✅`);
    await loadItems(openFolder);
    await loadFolders(scope); // refresh cover/count
  };

  const deleteItem = async (item: Item) => {
    if (!confirm(`حذف "${item.name}"؟`)) return;
    await apiFetch(`/api/media-library?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    setItems((prev) => prev.filter((i) => i.id !== item.id));
    loadFolders(scope);
  };

  if (userLoading || !user || userRole !== 'admin') return null;

  return (
    <div className="max-w-4xl mx-auto p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Link href="/dashboard/whatsapp"><Button variant="ghost" size="icon"><ArrowLeft className="h-4 w-4" /></Button></Link>
          <h1 className="text-lg font-bold flex items-center gap-2"><ImageIcon className="h-5 w-5" /> كتالوج الصور (الفولدرات)</h1>
        </div>
        <Button variant="outline" size="sm" onClick={() => (openFolder ? loadItems(openFolder) : loadFolders(scope))} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {/* brand selector */}
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">البراند:</span>
        <select
          value={scope}
          onChange={(e) => setScope(e.target.value)}
          className="h-9 rounded-md border bg-background px-3 text-sm"
        >
          {brands.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        </select>
      </div>

      {msg && <div className="text-sm rounded-md bg-slate-100 dark:bg-slate-800 px-3 py-2">{msg}</div>}

      {!openFolder ? (
        <>
          {/* create folder */}
          <div className="flex items-center gap-2">
            <Input placeholder="اسم الموديل / الفولدر…" value={newFolderName} onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') createFolder(); }} className="max-w-xs" />
            <Button onClick={createFolder} disabled={creating || !newFolderName.trim()}>
              {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <FolderPlus className="h-4 w-4 me-1" />} فولدر جديد
            </Button>
          </div>

          {/* folder grid */}
          {loading ? (
            <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : folders.length === 0 ? (
            <p className="text-sm text-muted-foreground py-8 text-center">لا توجد فولدرات لهذا البراند بعد.</p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {folders.map((f) => (
                <button key={f.id} onClick={() => openFolderView(f)}
                  className="group text-start rounded-lg border overflow-hidden hover:shadow-md transition-shadow bg-card">
                  <div className="aspect-square bg-slate-100 dark:bg-slate-800 flex items-center justify-center overflow-hidden">
                    {f.coverUrl
                      ? <img src={f.coverUrl} alt="" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                      : <ImageIcon className="h-8 w-8 text-slate-400" />}
                  </div>
                  <div className="p-2">
                    <p className="text-sm font-medium truncate">{f.name}</p>
                    <p className="text-xs text-muted-foreground">{f.itemCount} صورة</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          {/* folder header + upload */}
          <div className="flex items-center justify-between flex-wrap gap-2">
            <Button variant="ghost" size="sm" onClick={() => { setOpenFolder(null); loadFolders(scope); }}>
              <ChevronLeft className="h-4 w-4 me-1" /> رجوع للفولدرات
            </Button>
            <span className="font-semibold">{openFolder.name}</span>
            <div className="flex items-center gap-2">
              <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => onUploadFiles(e.target.files)} />
              <Button size="sm" onClick={() => fileRef.current?.click()} disabled={!!uploadProgress}>
                {uploadProgress
                  ? <><Loader2 className="h-4 w-4 animate-spin me-1" /> {uploadProgress.done}/{uploadProgress.total}</>
                  : <><Upload className="h-4 w-4 me-1" /> رفع صور</>}
              </Button>
              {isAdmin && (
                <Button size="sm" variant="destructive" onClick={() => deleteFolder(openFolder)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>

          {/* item grid */}
          {loading ? (
            <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground py-8 text-center">الفولدر فاضي — ارفع صور الموديل.</p>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
              {items.map((it) => (
                <div key={it.id} className="relative group rounded-md overflow-hidden border aspect-square bg-slate-100 dark:bg-slate-800">
                  <img src={it.r2Url} alt={it.name} className="w-full h-full object-cover" />
                  <button onClick={() => deleteItem(it)}
                    className="absolute top-1 end-1 bg-black/60 hover:bg-red-600 text-white rounded-full p-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
