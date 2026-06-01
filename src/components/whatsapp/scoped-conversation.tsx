'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Send, Loader2, MessageCircle, AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { apiFetch } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';

interface ScopedMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  type: string;
  text: string;
  mediaUrl?: string;
  timestamp: number;
  status?: string;
  sentByName?: string;
}

interface Props {
  taskId: string;
  conversationId: string;
  clientName?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function fmtTime(ms: number): string {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

/**
 * Single-client WhatsApp conversation scoped to one task — read + reply only,
 * no inbox, no operator tools. Reads via /api/whatsapp/task-messages and sends
 * via /api/whatsapp/task-send (both gated by requireTaskActorOrSecret).
 */
export function ScopedConversation({ taskId, conversationId, clientName, open, onOpenChange }: Props) {
  const { toast } = useToast();
  const [messages, setMessages] = useState<ScopedMessage[]>([]);
  const [windowOpen, setWindowOpen] = useState(true);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [text, setText] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const fetchMessages = useCallback(async () => {
    if (!taskId || !conversationId) return;
    try {
      const res = await apiFetch(`/api/whatsapp/task-messages?taskId=${encodeURIComponent(taskId)}&conversationId=${encodeURIComponent(conversationId)}`);
      if (!res.ok) return;
      const data = await res.json();
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setWindowOpen(data.window?.open !== false);
    } catch {
      /* keep previous state */
    }
  }, [taskId, conversationId]);

  // Load on open + poll every 15s while open (designers can't use a live listener).
  useEffect(() => {
    if (!open) return;
    setLoading(true);
    fetchMessages().finally(() => setLoading(false));
    const id = setInterval(fetchMessages, 15000);
    return () => clearInterval(id);
  }, [open, fetchMessages]);

  // Auto-scroll to newest.
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  const handleSend = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const res = await apiFetch('/api/whatsapp/task-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, conversationId, text: body }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({ variant: 'destructive', title: 'تعذّر الإرسال', description: data?.message || data?.error || 'حدث خطأ' });
        if (res.status === 409) setWindowOpen(false);
        return;
      }
      setText('');
      await fetchMessages();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'فشل', description: e?.message || 'خطأ في الشبكة' });
    } finally {
      setSending(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" className="w-full sm:max-w-md p-0 flex flex-col">
        <SheetHeader className="p-4 border-b">
          <SheetTitle className="flex items-center gap-2 text-green-700 dark:text-green-400">
            <MessageCircle className="h-5 w-5" />
            محادثة {clientName || 'العميل'}
          </SheetTitle>
        </SheetHeader>

        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-2 bg-slate-50 dark:bg-slate-950/50">
          {loading && messages.length === 0 ? (
            <div className="space-y-2">
              <Skeleton className="h-12 w-2/3" />
              <Skeleton className="h-12 w-1/2 ms-auto" />
              <Skeleton className="h-12 w-3/5" />
            </div>
          ) : messages.length === 0 ? (
            <p className="text-center text-sm text-muted-foreground py-12">لا توجد رسائل بعد</p>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={cn(
                  'max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm',
                  m.direction === 'outbound'
                    ? 'ms-auto bg-green-600 text-white rounded-br-sm'
                    : 'me-auto bg-white dark:bg-slate-800 rounded-bl-sm',
                )}
              >
                {m.text ? <p className="whitespace-pre-wrap break-words">{m.text}</p> : <p className="italic opacity-70">[{m.type}]</p>}
                {m.mediaUrl && (
                  <a href={m.mediaUrl} target="_blank" rel="noopener noreferrer" className="text-xs underline opacity-90">
                    عرض المرفق
                  </a>
                )}
                <div className={cn('text-[10px] mt-1 opacity-70', m.direction === 'outbound' ? 'text-white' : 'text-muted-foreground')}>
                  {fmtTime(m.timestamp)}{m.sentByName ? ` · ${m.sentByName}` : ''}
                </div>
              </div>
            ))
          )}
        </div>

        {!windowOpen && (
          <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/30 border-t border-amber-200 dark:border-amber-900 text-amber-700 dark:text-amber-400 text-xs flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            نافذة الـ 24 ساعة مقفولة — لا يمكن إرسال رسالة نصية الآن. تواصل مع المشرف لإرسال قالب.
          </div>
        )}

        <div className="p-3 border-t flex items-center gap-2">
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
            placeholder={windowOpen ? 'اكتب رسالة...' : 'النافذة مقفولة'}
            disabled={!windowOpen || sending}
          />
          <Button onClick={handleSend} disabled={!windowOpen || sending || !text.trim()} size="icon">
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
