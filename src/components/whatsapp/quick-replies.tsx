'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { MessageSquareText, Search, Send, Pencil, Trash2, Plus, Check, X, Loader2 } from 'lucide-react';
import { cachedGet, invalidateCache } from '@/lib/client-cache';

const QUICK_REPLIES_TTL_MS = 5 * 60_000;

interface QuickReply {
  id: string;
  title: string;
  text: string;
  category: string;
  shortcut: string;
}

interface QuickRepliesProps {
  onSelect: (text: string) => void;
  onSend: (text: string) => void;
  disabled?: boolean;
  scope?: string; // 'global' (official channels) or a gateway brand id → that brand's own replies
}

const CATEGORIES = ['الكل', 'تحيات', 'أسعار', 'متابعة', 'عام'];

export function QuickReplies({ onSelect, onSend, disabled, scope = 'global' }: QuickRepliesProps) {
  const [replies, setReplies] = useState<QuickReply[]>([]);
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('الكل');
  const [open, setOpen] = useState(false);
  const [manage, setManage] = useState(false);
  const [saving, setSaving] = useState(false);
  // Draft for add/edit (id === '' means adding a new one)
  const [draft, setDraft] = useState<QuickReply | null>(null);

  useEffect(() => {
    if (open) {
      // Shares the cache entry with the composer's own quick-reply fetch, so opening this popover
      // repeatedly (or reopening it per conversation) costs nothing extra.
      cachedGet(
        `quickReplies:${scope}`,
        QUICK_REPLIES_TTL_MS,
        () => apiFetch(`/api/whatsapp/quick-replies?scope=${encodeURIComponent(scope)}`).then(r => r.json()),
      )
        .then((data: { replies?: QuickReply[] }) => { if (data.replies) setReplies(data.replies); })
        .catch(() => {});
    }
  }, [open, scope]);

  const persist = async (next: QuickReply[]) => {
    setReplies(next);
    setSaving(true);
    try {
      await apiFetch('/api/whatsapp/quick-replies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ replies: next, scope }),
      });
      // This tab just changed the list — drop the shared cache entry so the composer strip and any
      // later reopen read the new version instead of the pre-edit copy.
      invalidateCache(`quickReplies:${scope}`);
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
      shortcut: draft.shortcut.trim(),
    };
    const exists = replies.some(r => r.id === clean.id);
    const next = exists ? replies.map(r => (r.id === clean.id ? clean : r)) : [...replies, clean];
    await persist(next);
    setDraft(null);
  };

  const handleDelete = async (id: string) => {
    await persist(replies.filter(r => r.id !== id));
  };

  const filtered = replies.filter(r => {
    const matchCategory = activeCategory === 'الكل' || r.category === activeCategory;
    const matchSearch = !search ||
      r.title.toLowerCase().includes(search.toLowerCase()) ||
      r.text.toLowerCase().includes(search.toLowerCase()) ||
      r.shortcut.toLowerCase().includes(search.toLowerCase());
    return matchCategory && matchSearch;
  });

  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) { setManage(false); setDraft(null); } }}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 h-8 w-8 rounded-full text-blue-500 hover:text-blue-600 hover:bg-blue-100 dark:hover:bg-blue-900/30"
          disabled={disabled}
          title="ردود سريعة"
        >
          <MessageSquareText className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(90vw,320px)] p-0" align="start" side="top">
        <div className="p-2 border-b">
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="text-xs font-semibold">{manage ? 'إدارة الردود السريعة' : 'ردود سريعة'}</span>
            <div className="flex items-center gap-1">
              {saving && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
              <button
                onClick={() => { setManage(m => !m); setDraft(null); }}
                className="text-[11px] px-2 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-emerald-600 dark:text-emerald-400"
              >
                {manage ? 'تم' : 'إدارة'}
              </button>
            </div>
          </div>
          {!manage && (
            <>
              <div className="relative">
                <Search className="absolute right-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  placeholder="بحث بالعنوان أو الاختصار..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="pr-8 h-8 text-sm"
                />
              </div>
              <div className="flex gap-1 mt-2 flex-wrap">
                {CATEGORIES.map(cat => (
                  <Badge
                    key={cat}
                    variant={activeCategory === cat ? 'default' : 'outline'}
                    className="cursor-pointer text-[10px] h-5"
                    onClick={() => setActiveCategory(cat)}
                  >
                    {cat}
                  </Badge>
                ))}
              </div>
            </>
          )}
        </div>

        {manage && (
          <div className="p-2 border-b space-y-1.5">
            {draft ? (
              <>
                <Input placeholder="العنوان" value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} className="h-7 text-xs" />
                <div className="flex gap-1.5">
                  <Input placeholder="التصنيف" value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value })} className="h-7 text-xs" />
                  <Input placeholder="اختصار" value={draft.shortcut} onChange={e => setDraft({ ...draft, shortcut: e.target.value })} className="h-7 text-xs" />
                </div>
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
                onClick={() => setDraft({ id: '', title: '', text: '', category: '', shortcut: '' })}
                className="w-full flex items-center justify-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 py-1 rounded hover:bg-emerald-50 dark:hover:bg-emerald-900/20"
              >
                <Plus className="h-3.5 w-3.5" /> إضافة رد سريع
              </button>
            )}
          </div>
        )}

        {/* Plain overflow div (NOT Radix ScrollArea): its viewport is h-full which
            can't resolve against a max-h root, so scrolling silently breaks. */}
        <div className="max-h-[min(55vh,420px)] overflow-y-auto overscroll-contain">
          {filtered.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">لا توجد ردود</p>
          ) : (
            <div className="p-1">
              {filtered.map(reply => (
                <div
                  key={reply.id}
                  className="flex items-start gap-2 p-2 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer group"
                  onClick={() => { if (manage) { setDraft(reply); } else { onSelect(reply.text); setOpen(false); } }}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium">{reply.title}</span>
                      {reply.shortcut && (
                        <code className="text-[10px] text-muted-foreground bg-slate-100 dark:bg-slate-800 px-1 rounded">
                          {reply.shortcut}
                        </code>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate mt-0.5">{reply.text}</p>
                  </div>
                  {manage ? (
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button onClick={(e) => { e.stopPropagation(); setDraft(reply); }} className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700" title="تعديل">
                        <Pencil className="h-3 w-3 text-slate-500" />
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); handleDelete(reply.id); }} className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-900/30" title="حذف">
                        <Trash2 className="h-3 w-3 text-red-500" />
                      </button>
                    </div>
                  ) : (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 opacity-0 group-hover:opacity-100 shrink-0"
                      onClick={(e) => { e.stopPropagation(); onSend(reply.text); setOpen(false); }}
                      title="إرسال مباشر"
                    >
                      <Send className="h-3 w-3" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
