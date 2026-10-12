'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Sparkles, Loader2, Send, Pencil, RefreshCw, X, Lightbulb } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';

// ─── Compact single-button suggest (replaces the big panel) ────────────────
// A tiny "✨ اقترح رد" trigger placed next to the client name. On click it fetches
// ONE reply from the same low-pressure engine (generateAutoReply) and shows it in a
// small popover with إرسال / تعديل / تجديد. No hints bar, no quick-replies bar.
export function CopilotSuggestButton({
  conversationId,
  clientName,
  onUseReply,
  onSendReply,
  compact = false,
  dropUp = false,
}: {
  conversationId: string;
  clientName?: string;
  onUseReply: (text: string) => void;
  onSendReply: (text: string) => void;
  compact?: boolean;
  /** In the composer toolbar: open above the button, growing toward the chat. */
  dropUp?: boolean;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [reply, setReply] = useState<string | null>(null);

  const generate = useCallback(async () => {
    if (!conversationId) return;
    setLoading(true);
    setOpen(true);
    setReply(null);
    try {
      const res = await apiFetch('/api/whatsapp/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'variants', conversationId, clientName }),
      });
      const data = await res.json();
      if (res.ok && data.success && data.data?.variants?.length) {
        setReply(data.data.variants[0].reply as string);
      } else {
        toast({
          title: data.error || 'تعذر توليد الرد',
          description: data.code === 'ai_quota_exhausted' ? 'الخدمة وصلت للحد المؤقت' : undefined,
          variant: 'destructive',
        });
        setOpen(false);
      }
    } catch {
      toast({ title: 'خطأ في الاتصال بـ Co-Pilot', variant: 'destructive' });
      setOpen(false);
    } finally {
      setLoading(false);
    }
  }, [conversationId, clientName, toast]);

  if (!conversationId) return null;

  return (
    <div className="relative shrink-0">
      <Button
        variant="ghost"
        size="icon"
        className={cn('text-purple-600 dark:text-purple-400', compact ? 'h-7 w-7' : 'h-8 w-8')}
        onClick={() => (open ? setOpen(false) : generate())}
        disabled={loading}
        title="اقترح رد"
        aria-label="اقترح رد"
      >
        {loading ? (
          <Loader2 className={cn('animate-spin', compact ? 'h-3.5 w-3.5' : 'h-4 w-4')} />
        ) : (
          <Sparkles className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
        )}
      </Button>

      {open && (
        <>
          {/* click-away backdrop */}
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className={cn('absolute z-50 w-[min(92vw,360px)] rounded-lg border border-purple-200 dark:border-purple-800/60 bg-white dark:bg-slate-900 shadow-lg p-2 space-y-2', dropUp ? 'bottom-full mb-2 start-0' : 'mt-1 end-0')}>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1 text-xs font-semibold text-purple-800 dark:text-purple-200">
                <Sparkles className="h-3.5 w-3.5" /> الرد المقترح
              </span>
              <button
                onClick={() => setOpen(false)}
                className="text-muted-foreground hover:text-foreground"
                title="إغلاق"
                aria-label="إغلاق"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {loading || !reply ? (
              <div className="flex items-center justify-center gap-2 py-4 text-xs text-purple-700 dark:text-purple-300">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>جاري توليد الرد المقترح...</span>
              </div>
            ) : (
              <>
                <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground/90 max-h-48 overflow-y-auto">
                  {reply}
                </p>
                <div className="flex items-center justify-end gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-[11px] gap-1"
                    onClick={generate}
                    disabled={loading}
                    title="تجديد"
                  >
                    <RefreshCw className="h-3 w-3" />
                    تجديد
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-[11px] gap-1"
                    onClick={() => { onUseReply(reply); setOpen(false); }}
                  >
                    <Pencil className="h-3 w-3" />
                    تعديل
                  </Button>
                  <Button
                    size="sm"
                    className="h-7 text-[11px] gap-1 bg-purple-600 hover:bg-purple-700 text-white"
                    onClick={() => { onSendReply(reply); setOpen(false); }}
                  >
                    <Send className="h-3 w-3" />
                    إرسال
                  </Button>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ─── Mistake Guard popup ───────────────────────────────────────────────────

interface MistakeGuardDialogProps {
  open: boolean;
  warnings: string[];
  blocking: boolean;
  onConfirmSend: () => void;
  onCancel: () => void;
}

export function MistakeGuardBanner({ open, warnings, blocking, onConfirmSend, onCancel }: MistakeGuardDialogProps) {
  if (!open || warnings.length === 0) return null;
  return (
    <div
      className={cn(
        'flex flex-wrap sm:flex-nowrap items-start gap-2 px-2 sm:px-3 py-2 border-b shrink-0',
        blocking
          ? 'border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-900/20'
          : 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20'
      )}
    >
      <Lightbulb className={cn('h-4 w-4 shrink-0 mt-0.5', blocking ? 'text-red-600' : 'text-amber-600')} />
      <div className="flex-1 min-w-0">
        <p className={cn('text-xs font-semibold mb-1', blocking ? 'text-red-900 dark:text-red-100' : 'text-amber-900 dark:text-amber-100')}>
          {blocking ? 'لا تبعت الرسالة دي:' : 'تنبيه قبل الإرسال:'}
        </p>
        <ul className={cn('text-xs space-y-0.5', blocking ? 'text-red-800 dark:text-red-200' : 'text-amber-800 dark:text-amber-200')}>
          {warnings.map((w, i) => (
            <li key={i}>• {w}</li>
          ))}
        </ul>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {!blocking && (
          <Button
            size="sm"
            variant="outline"
            className="h-6 text-[11px]"
            onClick={onConfirmSend}
          >
            ابعت بأي حال
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="h-6 w-6 p-0"
          onClick={onCancel}
          title="تجاهل"
        >
          <X className="h-3 w-3" />
        </Button>
      </div>
    </div>
  );
}
