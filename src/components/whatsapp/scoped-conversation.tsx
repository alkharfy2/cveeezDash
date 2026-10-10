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
import { mergeScopedMessages, type ScopedMessage } from '@/lib/scoped-conversation-sync';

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
    return new Date(ms).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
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
  const [expiresAt, setExpiresAt] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scopeKey = `${taskId}|${conversationId}`;
  const activeRef = useRef({ key: scopeKey, open });
  activeRef.current = { key: scopeKey, open };
  const syncRef = useRef<{ key: string; cursor: string | null; generation: number }>({ key: scopeKey, cursor: null, generation: 0 });
  const pendingRef = useRef<{ key: string; generation: number; controller: AbortController; promise: Promise<void> } | null>(null);

  const fetchMessages = useCallback(async (force = false): Promise<void> => {
    if (!taskId || !conversationId || !activeRef.current.open || activeRef.current.key !== scopeKey || document.hidden) return;
    const generation = syncRef.current.generation;
    const previousRequest = pendingRef.current;
    if (previousRequest?.key === scopeKey && previousRequest.generation === generation) {
      await previousRequest.promise;
      if (!force) return;
      // A send may finish during an older poll: read again after that poll rather
      // than coalescing away the newly sent message.
    }
    if (!activeRef.current.open || activeRef.current.key !== scopeKey || syncRef.current.generation !== generation || document.hidden) return;
    const controller = new AbortController();
    const cursor = syncRef.current.cursor;
    const params = new URLSearchParams({ taskId, conversationId });
    if (cursor) params.set('cursor', cursor);
    if (force) params.set('refresh', '1');
    const request = { key: scopeKey, generation, controller, promise: Promise.resolve() };
    request.promise = (async () => {
      try {
        const res = await apiFetch(`/api/whatsapp/task-messages?${params}`, { signal: controller.signal });
        if (!res.ok) return;
        const data = await res.json();
        if (controller.signal.aborted || !activeRef.current.open || activeRef.current.key !== scopeKey || syncRef.current.generation !== generation) return;
        const changes = Array.isArray(data.messages) ? data.messages : [];
        setMessages((previous) => mergeScopedMessages(previous, changes, data.reset !== false));
        syncRef.current.cursor = typeof data.cursor === 'string' ? data.cursor : null;
        const expiry = Number(data.window?.expiresAt) || 0;
        setExpiresAt(expiry);
        setWindowOpen(data.window?.open !== false && (!expiry || expiry > Date.now()));
      } catch {
        /* Keep the previous state; the next visible poll retries. */
      } finally {
        if (pendingRef.current === request) pendingRef.current = null;
        if (activeRef.current.key === scopeKey && syncRef.current.generation === generation) setLoading(false);
      }
    })();
    pendingRef.current = request;
    await request.promise;
  }, [taskId, conversationId, scopeKey]);

  // Initial latest-100 window, then only changed messages every 15s. Closed and
  // background panels stop polling; returning to the tab catches up immediately.
  useEffect(() => {
    if (!open) return;
    syncRef.current = { key: scopeKey, cursor: null, generation: syncRef.current.generation + 1 };
    setMessages([]);
    setText('');
    setSending(false);
    setExpiresAt(0);
    setWindowOpen(true);
    setLoading(true);
    void fetchMessages();
    const onVisibility = () => {
      if (document.hidden) pendingRef.current?.controller.abort();
      else void fetchMessages(true);
    };
    const id = setInterval(() => { void fetchMessages(); }, 15000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
      syncRef.current.generation++;
      pendingRef.current?.controller.abort();
    };
  }, [open, scopeKey, fetchMessages]);

  // Expiry must still close the send window when polling is paused.
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => setWindowOpen(false), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  // Auto-scroll to newest.
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  const handleSend = async () => {
    const body = text.trim();
    if (!body || sending) return;
    const generation = syncRef.current.generation;
    const stillCurrent = () => activeRef.current.open && activeRef.current.key === scopeKey && syncRef.current.generation === generation;
    setSending(true);
    try {
      const res = await apiFetch('/api/whatsapp/task-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, conversationId, text: body }),
      });
      const data = await res.json().catch(() => ({}));
      if (!stillCurrent()) return;
      if (!res.ok) {
        toast({ variant: 'destructive', title: 'تعذّر الإرسال', description: data?.message || data?.error || 'حدث خطأ' });
        if (res.status === 409) setWindowOpen(false);
        return;
      }
      setText('');
      await fetchMessages(true);
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'فشل', description: e?.message || 'خطأ في الشبكة' });
    } finally {
      if (stillCurrent()) setSending(false);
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
