'use client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { MessageSquareText, Search, Send } from 'lucide-react';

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
}

const CATEGORIES = ['الكل', 'تحيات', 'أسعار', 'متابعة', 'عام'];

export function QuickReplies({ onSelect, onSend, disabled }: QuickRepliesProps) {
  const [replies, setReplies] = useState<QuickReply[]>([]);
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('الكل');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (open) {
      fetch('/api/whatsapp/quick-replies')
        .then(r => r.json())
        .then(data => {
          if (data.replies) setReplies(data.replies);
        })
        .catch(() => {});
    }
  }, [open]);

  const filtered = replies.filter(r => {
    const matchCategory = activeCategory === 'الكل' || r.category === activeCategory;
    const matchSearch = !search ||
      r.title.toLowerCase().includes(search.toLowerCase()) ||
      r.text.toLowerCase().includes(search.toLowerCase()) ||
      r.shortcut.toLowerCase().includes(search.toLowerCase());
    return matchCategory && matchSearch;
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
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
        </div>
        <ScrollArea className="max-h-60">
          {filtered.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">لا توجد ردود</p>
          ) : (
            <div className="p-1">
              {filtered.map(reply => (
                <div
                  key={reply.id}
                  className="flex items-start gap-2 p-2 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer group"
                  onClick={() => { onSelect(reply.text); setOpen(false); }}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium">{reply.title}</span>
                      <code className="text-[10px] text-muted-foreground bg-slate-100 dark:bg-slate-800 px-1 rounded">
                        {reply.shortcut}
                      </code>
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate mt-0.5">{reply.text}</p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 opacity-0 group-hover:opacity-100 shrink-0"
                    onClick={(e) => { e.stopPropagation(); onSend(reply.text); setOpen(false); }}
                    title="إرسال مباشر"
                  >
                    <Send className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
