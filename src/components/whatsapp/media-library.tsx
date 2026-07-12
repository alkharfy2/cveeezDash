'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Image as ImageIcon, Search, Plus, Loader2, Trash2, Send, X, FileText } from 'lucide-react';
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

interface MediaLibraryProps {
  conversationPhone: string; // E.164 without leading +
  disabled?: boolean;
  onSent?: () => void;
  scope?: string; // 'global' (official channels) or a gateway brand id → that brand's private library
  gatewayConversationId?: string; // when set, send goes through the gateway (/api/waha/send-media)
}

export function MediaLibrary({ conversationPhone, disabled, onSent, scope = 'global', gatewayConversationId }: MediaLibraryProps) {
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
    if (open) refresh(); // re-fetch on open AND when the scope (brand) changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, scope]);

  const filtered = items.filter((it) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return it.name.toLowerCase().includes(q) || it.tags.some((t) => t.toLowerCase().includes(q));
  });

  const handleSend = async (item: MediaItem) => {
    if (sendingId) return;
    setSendingId(item.id);
    try {
      // Gateway: send the existing R2 item via WAHA (no re-upload). Official: the Cloud-API route.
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

  const compressImage = async (file: File): Promise<Blob> => {
    if (!file.type.startsWith('image/')) return file; // PDFs etc. — no compression
    if (file.size <= 1024 * 1024) return file; // <1MB → no compression needed
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let { width, height } = img;
        const MAX = 1600;
        if (width > MAX) { height = (height * MAX) / width; width = MAX; }
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('canvas ctx unavailable'));
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('toBlob failed')), 'image/jpeg', 0.85);
      };
      img.onerror = () => reject(new Error('image load failed'));
      img.src = URL.createObjectURL(file);
    });
  };

  const handleUpload = async () => {
    if (!uploadFile || !uploadName.trim()) return;
    setUploading(true);
    try {
      const compressed = await compressImage(uploadFile);
      const fd = new FormData();
      fd.append('file', compressed, uploadFile.name);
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

        {/* Grid */}
        <ScrollArea className="h-72">
          {loading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : filtered.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-8">
              {search ? 'لا توجد نتائج للبحث' : 'المكتبة فارغة — اضغط + لإضافة أول صورة'}
            </p>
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
        </ScrollArea>

        <div className="p-1.5 border-t text-[10px] text-muted-foreground text-center">
          {items.length} صورة • اضغط على أي صورة للإرسال
        </div>
      </PopoverContent>
    </Popover>
  );
}
