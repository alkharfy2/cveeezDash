'use client';

import { useState, useEffect } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { Zap, Search, Pencil, Trash2, Plus, Check, X, Loader2 } from 'lucide-react';

interface QuickRepliesProps {
  onSelect: (text: string) => void;
}

interface QuickReply {
  id: string;
  title: string;
  text: string;
  category: string;
}

export function QuickReplies({ onSelect }: QuickRepliesProps) {
  const [open, setOpen] = useState(false);
  const [replies, setReplies] = useState<QuickReply[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [manage, setManage] = useState(false);
  const [saving, setSaving] = useState(false);
  // Draft for add/edit (id === '' means adding a new one)
  const [draft, setDraft] = useState<QuickReply | null>(null);

  useEffect(() => {
    if (open && !loaded) {
      setLoading(true);
      fetch('/api/whatsapp/quick-replies')
        .then(r => r.json())
        .then(data => { if (data.replies) setReplies(data.replies); setLoaded(true); })
        .catch(() => {})
        .finally(() => setLoading(false));
    }
  }, [open, loaded]);

  const persist = async (next: QuickReply[]) => {
    setReplies(next);
    setSaving(true);
    try {
      await fetch('/api/whatsapp/quick-replies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ replies: next }),
      });
    } catch { /* keep local state so the user can retry */ }
    setSaving(false);
  };

  const handleSaveDraft = async () => {
    if (!draft || !draft.title.trim() || !draft.text.trim()) return;
    const clean: QuickReply = {
      id: draft.id || `qr_${Date.now()}`,
      title: draft.title.trim(),
      text: draft.text.trim(),
      category: draft.category.trim() || 'عام',
    };
    const exists = replies.some(r => r.id === clean.id);
    const next = exists ? replies.map(r => (r.id === clean.id ? clean : r)) : [...replies, clean];
    await persist(next);
    setDraft(null);
  };

  const handleDelete = async (id: string) => {
    await persist(replies.filter(r => r.id !== id));
  };

  const filtered = search
    ? replies.filter(r => r.title.includes(search) || r.text.includes(search))
    : replies;

  const grouped = filtered.reduce((acc, r) => {
    (acc[r.category] = acc[r.category] || []).push(r);
    return acc;
  }, {} as Record<string, QuickReply[]>);

  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) { setManage(false); setDraft(null); } }}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="h-9 w-9" title="ردود سريعة">
          <Zap className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-2" align="start">
        <div className="flex items-center justify-between gap-2 mb-2">
          {!manage ? (
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <input
                type="text"
                placeholder="بحث في الردود السريعة..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="flex-1 text-sm bg-transparent outline-none min-w-0"
              />
            </div>
          ) : (
            <span className="text-xs font-semibold">إدارة الردود السريعة</span>
          )}
          <div className="flex items-center gap-1 shrink-0">
            {saving && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            <button
              onClick={() => { setManage(m => !m); setDraft(null); }}
              className="text-[11px] px-2 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-emerald-600 dark:text-emerald-400"
            >
              {manage ? 'تم' : 'إدارة'}
            </button>
          </div>
        </div>

        {manage && (
          <div className="mb-2 space-y-1.5 rounded-md border border-slate-200 dark:border-slate-700 p-2">
            {draft ? (
              <>
                <input
                  type="text"
                  placeholder="العنوان"
                  value={draft.title}
                  onChange={e => setDraft({ ...draft, title: e.target.value })}
                  className="w-full text-sm bg-transparent border-b border-slate-200 dark:border-slate-700 outline-none pb-1"
                />
                <input
                  type="text"
                  placeholder="التصنيف (اختياري)"
                  value={draft.category}
                  onChange={e => setDraft({ ...draft, category: e.target.value })}
                  className="w-full text-xs bg-transparent border-b border-slate-200 dark:border-slate-700 outline-none pb-1"
                />
                <textarea
                  placeholder="نص الرد..."
                  value={draft.text}
                  onChange={e => setDraft({ ...draft, text: e.target.value })}
                  rows={3}
                  className="w-full text-sm bg-transparent border border-slate-200 dark:border-slate-700 rounded p-1.5 outline-none resize-none"
                />
                <div className="flex items-center gap-1.5">
                  <Button size="sm" className="h-7 text-xs flex-1" onClick={handleSaveDraft} disabled={!draft.title.trim() || !draft.text.trim()}>
                    <Check className="h-3 w-3 ml-1" /> حفظ
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setDraft(null)}>
                    <X className="h-3 w-3" />
                  </Button>
                </div>
              </>
            ) : (
              <button
                onClick={() => setDraft({ id: '', title: '', text: '', category: '' })}
                className="w-full flex items-center justify-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 py-1 rounded hover:bg-emerald-50 dark:hover:bg-emerald-900/20"
              >
                <Plus className="h-3.5 w-3.5" /> إضافة رد سريع
              </button>
            )}
          </div>
        )}

        <div className="max-h-80 overflow-y-auto space-y-2">
          {loading ? (
            <p className="text-xs text-muted-foreground text-center py-4">جاري التحميل...</p>
          ) : Object.keys(grouped).length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">لا توجد ردود سريعة</p>
          ) : (
            Object.entries(grouped).map(([category, items]) => (
              <div key={category}>
                <p className="text-[10px] font-semibold text-muted-foreground uppercase mb-1">{category}</p>
                {items.map(r => (
                  <div key={r.id} className="flex items-center gap-1">
                    <button
                      onClick={() => { if (!manage) { onSelect(r.text); setOpen(false); } else { setDraft(r); } }}
                      className="flex-1 text-right p-2 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-sm min-w-0"
                    >
                      <span className="font-medium">{r.title}</span>
                      <span className="block text-xs text-muted-foreground truncate">{r.text}</span>
                    </button>
                    {manage && (
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button onClick={() => setDraft(r)} className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800" title="تعديل">
                          <Pencil className="h-3 w-3 text-slate-500" />
                        </button>
                        <button onClick={() => handleDelete(r.id)} className="p-1 rounded hover:bg-red-50 dark:hover:bg-red-900/20" title="حذف">
                          <Trash2 className="h-3 w-3 text-red-500" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
