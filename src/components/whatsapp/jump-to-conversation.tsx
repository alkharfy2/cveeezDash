'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Search, MessageSquare } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CHANNELS } from '@/lib/channel-config';
import type { ConversationItem } from './conversation-list';

interface JumpToConversationProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  conversations: ConversationItem[];
  onSelect: (c: ConversationItem) => void;
}

function timeLabel(ts: { seconds: number } | null | undefined): string {
  if (!ts?.seconds) return '';
  const d = new Date(ts.seconds * 1000);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
}

/**
 * Ctrl/Cmd+K command palette: type a name/phone, arrow-navigate, Enter to jump
 * to that conversation. Searches digits-only too so pasted "+20 101 234 5678"
 * still matches the stored "+201012345678".
 */
export function JumpToConversation({ open, onOpenChange, conversations, onSelect }: JumpToConversationProps) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (open) { setQ(''); setActive(0); } }, [open]);

  const results = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) return conversations.slice(0, 30);
    const qDigits = query.replace(/\D/g, '');
    return conversations
      .filter((c) =>
        c.clientName?.toLowerCase().includes(query) ||
        c.clientPhone?.includes(query) ||
        (qDigits.length >= 4 && c.clientPhone?.replace(/\D/g, '').includes(qDigits)) ||
        c.lastMessage?.toLowerCase().includes(query)
      )
      .slice(0, 30);
  }, [q, conversations]);

  useEffect(() => { setActive(0); }, [q]);

  // Keep the highlighted row in view while arrow-navigating.
  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const pick = (c?: ConversationItem) => {
    if (!c) return;
    onSelect(c);
    onOpenChange(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(results.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(results[active]); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-0 gap-0 top-[15%] translate-y-0" dir="rtl">
        <DialogTitle className="sr-only">اقفز لمحادثة</DialogTitle>
        <div className="flex items-center gap-2 border-b px-3 pe-10">
          <Search className="h-4 w-4 text-muted-foreground shrink-0" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDown}
            autoFocus
            placeholder="اقفز لمحادثة — اسم أو رقم..."
            className="flex-1 bg-transparent py-3 text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div ref={listRef} className="max-h-[55vh] overflow-y-auto overscroll-contain p-1">
          {results.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-muted-foreground">
              <MessageSquare className="h-8 w-8 mb-2 opacity-40" />
              <p className="text-sm">لا توجد نتائج</p>
            </div>
          ) : (
            results.map((c, i) => {
              const chConfig = c.channel ? CHANNELS[c.channel] : null;
              return (
                <button
                  key={c.id + (c.channel || '')}
                  data-idx={i}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(c)}
                  className={cn(
                    'w-full flex items-center gap-2 px-3 py-2 rounded-md text-start transition-colors',
                    i === active ? 'bg-emerald-50 dark:bg-emerald-900/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  )}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-medium truncate">{c.clientName || c.clientPhone}</span>
                      {chConfig && (
                        <span className={cn('px-1.5 py-0 rounded text-[9px] font-medium shrink-0', chConfig.badgeClass)}>
                          {chConfig.label}
                        </span>
                      )}
                      {c.unreadCount > 0 && (
                        <span className="bg-emerald-500 text-white rounded-full text-[10px] font-bold px-1.5 h-4 min-w-[16px] flex items-center justify-center shrink-0">
                          {c.unreadCount}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate">{c.lastMessage || '...'}</p>
                  </div>
                  <span className="text-[10px] text-muted-foreground shrink-0">{timeLabel(c.lastMessageAt)}</span>
                </button>
              );
            })
          )}
        </div>
        <div className="border-t px-3 py-1.5 text-[10px] text-muted-foreground flex items-center gap-3">
          <span>↑↓ تنقّل</span>
          <span>⏎ فتح</span>
          <span>Esc إغلاق</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
