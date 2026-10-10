'use client';
import { apiFetch } from '@/lib/api-client';
import { can } from '@/lib/access/capabilities';
import { MoneyText, fmtNumber } from '@/components/ds';
import { compressCatalogImage } from '@/lib/catalog/compress-image';
import type { CatalogItem } from '@/lib/orders/catalog';

import { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Image as ImageIcon, Search, Plus, Loader2, Trash2, Send, X, FileText, Folder as FolderIcon, ChevronLeft, CheckCircle2, Send as SendAll } from 'lucide-react';
import { useUser } from '@/firebase/auth/use-user';

interface MediaItem {
  id: string;
  name: string;
  tags: string[];
  r2Url: string;
  mimeType: string;
  uploadedBy: string;
  uploadedByName: string;
  createdAt: number;
}

interface MediaFolder { id: string; name: string; coverUrl: string | null; itemCount: number }

const BATCH_CAP = 10; // max media per "send all/selected" (unofficial-gateway ban safety)

interface MediaLibraryProps {
  conversationPhone: string; // E.164 without leading +
  disabled?: boolean;
  onSent?: () => void;
  catalogScope?: string; // brand resolved from the active channel by the chat host
  scope?: string; // 'global' (official channels) or a gateway brand id → that brand's private library
  gatewayConversationId?: string; // when set, send goes through the gateway (/api/waha/send-media)
  messengerConversationId?: string; // PSID — when set, send goes through Messenger (/api/messenger/send-from-library)
}

export function MediaLibrary({ conversationPhone, disabled, onSent, scope = 'global', catalogScope = scope, gatewayConversationId, messengerConversationId }: MediaLibraryProps) {
  const supportsBatch = Boolean(gatewayConversationId || messengerConversationId);
  const { user } = useUser();
  const userRole = (user as { role?: string } | null)?.role;
  const userId = user?.uid;
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [showUpload, setShowUpload] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [uploadTags, setUploadTags] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // All channels browse catalog folders; only gateway/Messenger retain paced batches.
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [folders, setFolders] = useState<MediaFolder[]>([]);
  const [openFolder, setOpenFolder] = useState<MediaFolder | null>(null);
  const [folderItems, setFolderItems] = useState<MediaItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loadingFolder, setLoadingFolder] = useState(false);
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/media-library?scope=${encodeURIComponent(scope)}`);
      const data = await res.json();
      if (Array.isArray(data.items)) setItems(data.items);
    } catch (err) {
      console.error('media-library fetch failed', err);
    }
    setLoading(false);
  };

  useEffect(() => {
    setOpenFolder(null); setFolderItems([]); setSelected(new Set());
    if (open) { refresh(); loadFolders(); } // re-fetch loose items + folders on open / scope change
    else { setOpenFolder(null); setSelected(new Set()); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, scope, catalogScope]);

  const filtered = items.filter((it) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return it.name.toLowerCase().includes(q) || it.tags.some((t) => t.toLowerCase().includes(q));
  });

  const handleSend = async (item: MediaItem) => {
    if (sendingId || batch) return; // never fire an un-paced single send during a running batch
    setSendingId(item.id);
    try {
      // Gateway: send the existing R2 item via WAHA (no re-upload). Messenger: the page's Send API
      // by URL. Official: the Cloud-API route.
      const res = gatewayConversationId
        ? await apiFetch('/api/waha/send-media', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              conversationId: gatewayConversationId,
              mediaUrl: item.r2Url,
              mimeType: item.mimeType,
              fileName: item.name,
              idempotencyKey: `${gatewayConversationId}:lib:${item.id}:${Date.now()}`,
            }),
          })
        : messengerConversationId
        ? await apiFetch('/api/messenger/send-from-library', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ conversationId: messengerConversationId, mediaLibraryId: item.id }),
          })
        : await apiFetch('/api/whatsapp/send-from-library', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mediaLibraryId: item.id, to: conversationPhone }),
          });
      const data = await res.json();
      if (!res.ok) {
        alert(`فشل الإرسال: ${data.error || res.status}`);
      } else {
        setOpen(false);
        onSent?.();
      }
    } catch (err) {
      alert(`خطأ: ${err instanceof Error ? err.message : err}`);
    }
    setSendingId(null);
  };

  const handleDelete = async (item: MediaItem) => {
    if (!confirm(`حذف "${item.name}"؟`)) return;
    setDeletingId(item.id);
    try {
      const res = await apiFetch(`/api/media-library?id=${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        alert(`فشل الحذف: ${data.error || res.status}`);
      } else {
        setItems((prev) => prev.filter((i) => i.id !== item.id));
      }
    } catch (err) {
      alert(`خطأ: ${err instanceof Error ? err.message : err}`);
    }
    setDeletingId(null);
  };

  const handleUpload = async () => {
    if (!uploadFile || !uploadName.trim()) return;
    setUploading(true);
    try {
      const compressed = await compressCatalogImage(uploadFile);
      const fd = new FormData();
      fd.append('file', compressed, uploadFile.type.startsWith('image/') ? uploadFile.name.replace(/\.[^.]+$/, '') + '.jpg' : uploadFile.name);
      fd.append('name', uploadName.trim());
      fd.append('tags', uploadTags.trim());
      fd.append('scope', scope); // upload into the current brand's library (or 'global')
      const res = await apiFetch('/api/media-library/upload', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        alert(`فشل الرفع: ${data.error || res.status}`);
      } else {
        setShowUpload(false);
        setUploadName(''); setUploadTags(''); setUploadFile(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
        await refresh();
      }
    } catch (err) {
      alert(`خطأ: ${err instanceof Error ? err.message : err}`);
    }
    setUploading(false);
  };

  const loadFolders = async () => {
    try {
      const r = await apiFetch(`/api/media-library/folders?scope=${encodeURIComponent(catalogScope)}`);
      const d = await r.json();
      const nextFolders: MediaFolder[] = Array.isArray(d.folders) ? d.folders : [];
      // Messenger already exposed folders from its old scope; retain them alongside the brand.
      if (supportsBatch && scope !== catalogScope) {
        const legacy = await apiFetch(`/api/media-library/folders?scope=${encodeURIComponent(scope)}`);
        if (legacy.ok) nextFolders.push(...((await legacy.json()).folders || []));
      }
      setFolders(nextFolders);
      setCatalog([]);
      if (can(user, 'catalog.view') && catalogScope !== 'global') {
        const response = await apiFetch(`/api/brands/${encodeURIComponent(catalogScope)}/catalog`);
        if (response.ok) setCatalog((await response.json()).items || []);
      }
    } catch { setFolders([]); }
  };

  const openFolderView = async (f: MediaFolder) => {
    setOpenFolder(f); setFolderItems([]); setSelected(new Set()); setLoadingFolder(true);
    try {
      const r = await apiFetch(`/api/media-library?scope=${encodeURIComponent(catalogScope)}&folderId=${encodeURIComponent(f.id)}`);
      const d = await r.json();
      setFolderItems(Array.isArray(d.items) ? d.items : []);
    } catch { /* keep empty */ }
    setLoadingFolder(false);
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  };

  // Raw send (no popover close) used by the paced batch.
  const sendOneRaw = async (item: MediaItem): Promise<boolean> => {
    try {
      if (messengerConversationId) {
        const r = await apiFetch('/api/messenger/send-from-library', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: messengerConversationId, mediaLibraryId: item.id }),
        });
        return r.ok;
      }
      const res = await apiFetch('/api/waha/send-media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: gatewayConversationId,
          mediaUrl: item.r2Url,
          mimeType: item.mimeType,
          fileName: item.name,
          idempotencyKey: `${gatewayConversationId}:lib:${item.id}:${Date.now()}`,
        }),
      });
      return res.ok;
    } catch { return false; }
  };

  // Paced multi-send (capped) — a human-like 3–5s gap between each so the unofficial number isn't
  // flagged. Messenger is the official Page API (no ban risk); its short gap only keeps the order.
  const sendMany = async (list: MediaItem[]) => {
    if (!supportsBatch || batch || !list.length) return;
    const capped = list.slice(0, BATCH_CAP);
    if (list.length > BATCH_CAP) alert(`الحد الأقصى ${BATCH_CAP} في المرة — هيتبعت أول ${BATCH_CAP} (حماية ضد الحظر).`);
    setBatch({ done: 0, total: capped.length });
    let ok = 0, fail = 0;
    for (let i = 0; i < capped.length; i++) {
      if (await sendOneRaw(capped[i])) ok++; else fail++;
      setBatch({ done: i + 1, total: capped.length });
      if (i < capped.length - 1) await new Promise((r) => setTimeout(r, gatewayConversationId ? 3000 + Math.random() * 2000 : 800));
    }
    setBatch(null); setSelected(new Set());
    if (fail > 0) alert(`تم إرسال ${ok} من ${capped.length} — فشل ${fail}. جرّب تاني (ممكن الرقم غير متصل أو الإرسال سريع).`);
    setOpen(false); onSent?.();
  };

  const canDelete = (item: MediaItem) => userRole === 'admin' || item.uploadedBy === userId;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 h-8 w-8 rounded-full text-pink-500 hover:text-pink-600 hover:bg-pink-100 dark:hover:bg-pink-900/30"
          disabled={disabled}
          title="مكتبة الصور والنماذج"
        >
          <ImageIcon className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(95vw,384px)] p-0" align="end" side="top">
        {/* Header */}
        <div className="p-2 border-b flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute right-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder="بحث بالاسم أو التاج..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pr-8 h-8 text-sm"
            />
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            onClick={() => setShowUpload((v) => !v)}
            title={showUpload ? 'إلغاء' : 'إضافة صورة'}
          >
            {showUpload ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
          </Button>
        </div>

        {/* Upload form */}
        {showUpload && (
          <div className="p-3 border-b space-y-2 bg-slate-50 dark:bg-slate-900/50">
            <div>
              <Label className="text-[11px]">الاسم</Label>
              <Input
                value={uploadName}
                onChange={(e) => setUploadName(e.target.value)}
                placeholder="مثلاً: نموذج بيانات CV"
                className="h-8 text-sm mt-1"
              />
            </div>
            <div>
              <Label className="text-[11px]">تاجز (مفصولة بفاصلة)</Label>
              <Input
                value={uploadTags}
                onChange={(e) => setUploadTags(e.target.value)}
                placeholder="نموذج, بيانات, CV"
                className="h-8 text-sm mt-1"
              />
            </div>
            <div>
              <Label className="text-[11px]">الملف (JPG/PNG/WEBP/PDF)</Label>
              <Input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,application/pdf"
                onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                className="h-8 text-xs mt-1 file:text-xs"
              />
            </div>
            <Button
              onClick={handleUpload}
              disabled={!uploadFile || !uploadName.trim() || uploading}
              size="sm"
              className="w-full h-8 text-xs"
            >
              {uploading ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <Plus className="h-3 w-3 mr-1" />}
              رفع
            </Button>
          </div>
        )}

        {/* folder sub-header + paced-batch bar (inside a folder) */}
        {openFolder && (
          <div className="p-2 border-b flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-900/50">
            <button onClick={() => setOpenFolder(null)} className="flex items-center gap-1 text-xs font-medium hover:text-emerald-600 min-w-0">
              <ChevronLeft className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{openFolder.name}</span>
            </button>
            {supportsBatch && <div className="flex items-center gap-1 shrink-0">
              <Button size="sm" variant="outline" className="h-7 text-[11px] px-2" disabled={!!batch || folderItems.length === 0} onClick={() => sendMany(folderItems)}>
                <SendAll className="h-3 w-3 me-1" /> الكل
              </Button>
              {selected.size > 0 && (
                <Button size="sm" className="h-7 text-[11px] px-2" disabled={!!batch} onClick={() => sendMany(folderItems.filter((i) => selected.has(i.id)))}>
                  المحدد ({selected.size})
                </Button>
              )}
            </div>}
          </div>
        )}
        {batch && (
          <div className="p-1.5 text-center text-xs bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300">
            جارٍ الإرسال {batch.done}/{batch.total}…
          </div>
        )}

        {/* Grid */}
        <ScrollArea className="h-72">
          {openFolder ? (
            loadingFolder ? (
              <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
            ) : folderItems.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-8">الفولدر فاضي.</p>
            ) : (
              <div className="grid grid-cols-3 gap-2 p-2">
                {folderItems.map((item) => (
                  <div key={item.id} className="group relative rounded-md overflow-hidden border border-slate-200 dark:border-slate-800">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={item.r2Url} alt={item.name} loading="lazy"
                      className="w-full h-24 object-cover bg-slate-100 dark:bg-slate-800 cursor-pointer"
                      onClick={() => handleSend(item)} title={`إرسال: ${item.name}`} />
                    {supportsBatch && <button type="button" onClick={(e) => { e.stopPropagation(); toggleSelect(item.id); }}
                      className="absolute top-1 start-1 rounded-full bg-black/40 hover:bg-black/60 h-6 w-6 flex items-center justify-center" title="تحديد">
                      {selected.has(item.id)
                        ? <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        : <span className="h-3.5 w-3.5 rounded-full border-2 border-white/80" />}
                    </button>}
                    {sendingId === item.id && <div className="absolute inset-0 bg-black/40 flex items-center justify-center"><Loader2 className="h-5 w-5 text-white animate-spin" /></div>}
                    <div className="absolute bottom-0 inset-x-0 px-1.5 py-1 bg-gradient-to-t from-black/80 to-transparent pointer-events-none">
                      <p className="text-[10px] text-white truncate font-medium">{item.name}</p>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
          <>
          {folders.length > 0 && (
            <div className="p-2 border-b">
              <p className="text-[10px] text-muted-foreground mb-1.5 font-medium">الفولدرات (موديلات)</p>
              <div className="grid grid-cols-3 gap-2">
                {folders.map((f) => (
                  <button key={f.id} onClick={() => openFolderView(f)}
                    className="group text-start rounded-md overflow-hidden border hover:border-emerald-500 transition">
                    <div className="w-full h-20 bg-slate-100 dark:bg-slate-800 flex items-center justify-center overflow-hidden">
                      {f.coverUrl
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={f.coverUrl} alt="" className="w-full h-full object-cover" />
                        : <FolderIcon className="h-6 w-6 text-slate-400" />}
                    </div>
                    <div className="px-1.5 py-1">
                      <p className="text-[10px] font-medium truncate">{f.name}</p>
                      {catalog.find(c => c.id === f.id) && <div className="text-[10px] text-text-muted">{catalog.find(c => c.id === f.id)!.price > 0 ? <MoneyText amount={catalog.find(c => c.id === f.id)!.price} /> : 'بدون سعر'}</div>}
                      <p className="text-[9px] text-muted-foreground">{fmtNumber(f.itemCount)} صورة</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
          {loading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : filtered.length === 0 ? (
            folders.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-8">
                {search ? 'لا توجد نتائج للبحث' : 'المكتبة فارغة — اضغط + لإضافة أول صورة'}
              </p>
            ) : null
          ) : (
            <div className="grid grid-cols-3 gap-2 p-2">
              {filtered.map((item) => (
                <div
                  key={item.id}
                  className="group relative rounded-md overflow-hidden border border-slate-200 dark:border-slate-800 hover:border-emerald-500 transition cursor-pointer"
                  onClick={() => handleSend(item)}
                  title={`إرسال: ${item.name}`}
                >
                  {item.mimeType === 'application/pdf' ? (
                    <div className="w-full h-24 flex flex-col items-center justify-center bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 gap-1">
                      <FileText className="h-8 w-8" />
                      <span className="text-[10px] font-bold">PDF</span>
                    </div>
                  ) : (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={item.r2Url}
                      alt={item.name}
                      className="w-full h-24 object-cover bg-slate-100 dark:bg-slate-800"
                      loading="lazy"
                    />
                  )}
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/40 transition flex items-center justify-center">
                    {sendingId === item.id ? (
                      <Loader2 className="h-5 w-5 text-white animate-spin" />
                    ) : (
                      <Send className="h-5 w-5 text-white opacity-0 group-hover:opacity-100 transition" />
                    )}
                  </div>
                  <div className="absolute bottom-0 left-0 right-0 px-1.5 py-1 bg-gradient-to-t from-black/80 to-transparent">
                    <p className="text-[10px] text-white truncate font-medium">{item.name}</p>
                  </div>
                  {canDelete(item) && (
                    <button
                      type="button"
                      className="absolute top-1 left-1 h-6 w-6 rounded-full bg-red-500/90 hover:bg-red-600 text-white opacity-0 group-hover:opacity-100 transition flex items-center justify-center"
                      onClick={(e) => { e.stopPropagation(); handleDelete(item); }}
                      title="حذف"
                      disabled={deletingId === item.id}
                    >
                      {deletingId === item.id
                        ? <Loader2 className="h-3 w-3 animate-spin" />
                        : <Trash2 className="h-3 w-3" />}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          </>
          )}
        </ScrollArea>

        <div className="p-1.5 border-t text-[10px] text-muted-foreground text-center">
          {openFolder
            ? supportsBatch ? 'اضغط الصورة = إرسال فوري • ✓ للتحديد • «الكل/المحدد» بتباعد آمن' : 'اضغط الصورة للإرسال'
            : `${items.length} صورة${folders.length ? ` • ${folders.length} فولدر` : ''} • اضغط صورة للإرسال`}
        </div>
      </PopoverContent>
    </Popover>
  );
}
