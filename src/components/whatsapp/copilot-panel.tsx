'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Sparkles, Loader2, Send, Pencil, RefreshCw, X, Lightbulb, Zap, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';

interface CopilotVariant {
  style: 'reply';
  label: string;
  emoji: string;
  description: string;
  reply: string;
}

interface CopilotHint {
  id: string;
  level: 'critical' | 'warning' | 'info' | 'success';
  icon: string;
  title: string;
  detail?: string;
  suggestedAction?: string;
}

interface CopilotSnippet {
  id: string;
  label: string;
  text: string;
  category: 'sample' | 'pricing' | 'objection' | 'closing' | 'trust' | 'discovery';
}

interface CopilotPanelProps {
  conversationId: string;
  clientName?: string;
  onUseReply: (text: string) => void;       // load into input for editing
  onSendReply: (text: string) => void;      // send directly
  refreshKey?: number;                       // increment to force-refresh variants
  /** When true, ignore the auto-collapse-on-mobile default and start expanded.
   *  Useful when rendering inside a Sheet that the user already opened intentionally. */
  defaultExpanded?: boolean;
  /** When true, hide the header bar (caller provides its own title). */
  hideHeader?: boolean;
}

const HINT_LEVEL_STYLES: Record<CopilotHint['level'], string> = {
  critical: 'border-red-300 bg-red-50 dark:border-red-800/60 dark:bg-red-900/20 text-red-900 dark:text-red-100',
  warning: 'border-amber-300 bg-amber-50 dark:border-amber-800/60 dark:bg-amber-900/20 text-amber-900 dark:text-amber-100',
  info: 'border-blue-200 bg-blue-50 dark:border-blue-800/60 dark:bg-blue-900/20 text-blue-900 dark:text-blue-100',
  success: 'border-green-300 bg-green-50 dark:border-green-800/60 dark:bg-green-900/20 text-green-900 dark:text-green-100',
};

const VARIANT_STYLES: Record<CopilotVariant['style'], { border: string; bg: string; button: string }> = {
  reply: {
    border: 'border-purple-200 dark:border-purple-800/60',
    bg: 'bg-purple-50/50 dark:bg-purple-900/10',
    button: 'bg-purple-600 hover:bg-purple-700',
  },
};

export function CopilotPanel({ conversationId, clientName, onUseReply, onSendReply, refreshKey = 0, defaultExpanded = false, hideHeader = false }: CopilotPanelProps) {
  const { toast } = useToast();
  const [variants, setVariants] = useState<CopilotVariant[]>([]);
  const [hints, setHints] = useState<CopilotHint[]>([]);
  const [snippets, setSnippets] = useState<CopilotSnippet[]>([]);
  const [variantsLoading, setVariantsLoading] = useState(false);
  const [hintsLoading, setHintsLoading] = useState(false);
  const [showSnippets, setShowSnippets] = useState(false);
  // Custom-snippet management (admin add/edit/delete of the purple Co-Pilot bar)
  const [manageSnippets, setManageSnippets] = useState(false);
  const [savingSnip, setSavingSnip] = useState(false);
  const [customSnips, setCustomSnips] = useState<CopilotSnippet[]>([]);
  const [snipDraft, setSnipDraft] = useState<CopilotSnippet | null>(null);
  // Default collapsed everywhere to give the messages area maximum height
  // (the header bar keeps showing the hints-count badge). The user's last
  // manual open/close choice is remembered per browser via localStorage —
  // unless the caller forces expanded (e.g. inside an intentionally-opened Sheet).
  const [collapsed, setCollapsed] = useState(() => {
    if (defaultExpanded) return false;
    if (typeof window !== 'undefined') {
      try {
        const stored = window.localStorage.getItem('wa_copilot_collapsed');
        if (stored !== null) return stored === '1';
      } catch { /* private mode */ }
    }
    return true;
  });
  const toggleCollapsed = () => {
    setCollapsed((c) => {
      const next = !c;
      try { window.localStorage.setItem('wa_copilot_collapsed', next ? '1' : '0'); } catch { /* private mode */ }
      return next;
    });
  };

  // The panel instance survives conversation switches (no key prop upstream), so
  // variants/hints generated for client A must be cleared when B opens — one
  // click on a stale «إرسال» used to send A's tailored reply to B. The ref also
  // lets in-flight responses detect they're stale and drop themselves.
  const convIdRef = useRef(conversationId);
  useEffect(() => {
    convIdRef.current = conversationId;
    setVariants([]);
    setHints([]);
  }, [conversationId]);

  // ─── Load Live Hints (cheap, runs on conv change + refresh) ───
  const loadHints = useCallback(async () => {
    if (!conversationId) return;
    const requestConvId = conversationId;
    setHintsLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'hints', conversationId }),
      });
      const data = await res.json();
      if (convIdRef.current !== requestConvId) return; // stale — conversation switched
      if (res.ok && data.success) {
        setHints(data.data.hints || []);
      }
    } catch (err) {
      console.warn('Copilot hints load failed:', err);
    } finally {
      setHintsLoading(false);
    }
  }, [conversationId]);

  // ─── Load Snippets (cheap static + small DB call) ───
  const loadSnippets = useCallback(async () => {
    try {
      const res = await apiFetch('/api/whatsapp/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'snippets' }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setSnippets(data.data.snippets || []);
      }
    } catch (err) {
      console.warn('Copilot snippets load failed:', err);
    }
  }, []);

  // ─── Custom-snippet management (admin add/edit/delete) ───
  const loadCustomSnips = useCallback(async () => {
    try {
      const res = await apiFetch('/api/whatsapp/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'getCustomSnippets' }),
      });
      const data = await res.json();
      if (res.ok && data.success) setCustomSnips(data.data.snippets || []);
    } catch { /* non-fatal */ }
  }, []);

  const persistCustomSnips = useCallback(async (next: CopilotSnippet[]) => {
    setCustomSnips(next);
    setSavingSnip(true);
    try {
      await apiFetch('/api/whatsapp/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'saveCustomSnippets', snippets: next }),
      });
      loadSnippets(); // refresh the live bar so new items show immediately
    } catch {
      toast({ title: 'تعذّر حفظ الردود السريعة', variant: 'destructive' });
    } finally {
      setSavingSnip(false);
    }
  }, [loadSnippets, toast]);

  const saveSnipDraft = useCallback(async () => {
    if (!snipDraft || !snipDraft.label.trim() || !snipDraft.text.trim()) return;
    const clean: CopilotSnippet = {
      id: snipDraft.id && snipDraft.id.startsWith('cs_') ? snipDraft.id : `cs_${Date.now()}`,
      label: snipDraft.label.trim(),
      text: snipDraft.text.trim(),
      category: snipDraft.category || 'discovery',
    };
    const exists = customSnips.some((s) => s.id === clean.id);
    const next = exists ? customSnips.map((s) => (s.id === clean.id ? clean : s)) : [...customSnips, clean];
    await persistCustomSnips(next);
    setSnipDraft(null);
  }, [snipDraft, customSnips, persistCustomSnips]);

  const deleteSnip = useCallback(async (id: string) => {
    await persistCustomSnips(customSnips.filter((s) => s.id !== id));
  }, [customSnips, persistCustomSnips]);

  // ─── Generate 3 Variants (expensive, only on demand) ───
  const loadVariants = useCallback(async () => {
    if (!conversationId) return;
    const requestConvId = conversationId;
    setVariantsLoading(true);
    setVariants([]);
    try {
      const res = await apiFetch('/api/whatsapp/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'variants', conversationId, clientName }),
      });
      const data = await res.json();
      if (convIdRef.current !== requestConvId) return; // stale — conversation switched
      if (res.ok && data.success) {
        setVariants(data.data.variants || []);
        if (data.data.errors) {
          console.warn('Some variants failed:', data.data.errors);
        }
      } else {
        toast({
          title: data.error || 'تعذر توليد الردود',
          description: data.code === 'ai_quota_exhausted' ? 'الخدمة وصلت للحد المؤقت' : undefined,
          variant: 'destructive',
        });
      }
    } catch (err) {
      console.error('Copilot variants load failed:', err);
      toast({ title: 'خطأ في الاتصال بـ Co-Pilot', variant: 'destructive' });
    } finally {
      setVariantsLoading(false);
    }
  }, [conversationId, clientName, toast]);

  // Auto-refresh hints when conversation changes or new message arrives
  useEffect(() => {
    loadHints();
  }, [loadHints, refreshKey]);

  // Load snippets once on mount
  useEffect(() => {
    loadSnippets();
  }, [loadSnippets]);

  // Alt+1/2/3 load the matching generated variant into the composer for editing.
  // Alt (not a bare digit) so it never collides with typing in the message box.
  useEffect(() => {
    if (collapsed || variants.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const n = parseInt(e.key, 10);
      if (n >= 1 && n <= variants.length) {
        e.preventDefault();
        onUseReply(variants[n - 1].reply);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [collapsed, variants, onUseReply]);

  if (!conversationId) return null;

  return (
    <div className="border-b border-purple-200 dark:border-purple-800/50 bg-gradient-to-l from-purple-50/60 to-fuchsia-50/40 dark:from-purple-900/20 dark:to-fuchsia-900/10 shrink-0">
      {/* Header bar — can be hidden by caller (e.g., when inside a Sheet that has its own title) */}
      {!hideHeader && (
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-purple-200/50 dark:border-purple-800/30">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-purple-600 dark:text-purple-400" />
            <span className="text-xs font-semibold text-purple-900 dark:text-purple-100">
              Co-Pilot
            </span>
            {hints.length > 0 && (
              <Badge variant="outline" className="h-4 px-1.5 text-[10px] border-purple-300">
                {hints.length} تنبيه
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px] text-purple-700 dark:text-purple-300"
              onClick={toggleCollapsed}
            >
              {collapsed ? 'فتح' : 'طي'}
            </Button>
          </div>
        </div>
      )}

      {!collapsed && (
        <div className="px-2 sm:px-3 py-2 space-y-2 wa-quick-suggestions">
          {/* Live Hints */}
          {hints.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {hints.map((hint) => (
                <div
                  key={hint.id}
                  className={cn(
                    'flex items-start gap-1.5 px-2 py-1 rounded-md border text-[11px] leading-tight max-w-full',
                    HINT_LEVEL_STYLES[hint.level]
                  )}
                  title={hint.detail || hint.suggestedAction}
                >
                  <span className="shrink-0">{hint.icon}</span>
                  <div className="min-w-0">
                    <span className="font-medium">{hint.title}</span>
                    {hint.suggestedAction && (
                      <span className="block opacity-80 truncate">{hint.suggestedAction}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Variants action row */}
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              className="h-7 text-xs bg-purple-600 hover:bg-purple-700 text-white gap-1"
              onClick={loadVariants}
              disabled={variantsLoading}
            >
              {variantsLoading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Zap className="h-3 w-3" />
              )}
              {variants.length > 0 ? 'تجديد الرد' : 'اقترح رد'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs gap-1 border-purple-300 dark:border-purple-700"
              onClick={() => setShowSnippets((s) => !s)}
            >
              <Lightbulb className="h-3 w-3" />
              {showSnippets ? 'إخفاء الردود السريعة' : 'ردود سريعة'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs gap-1 text-purple-700 dark:text-purple-300"
              onClick={() => {
                setManageSnippets((m) => {
                  const next = !m;
                  if (next) { setShowSnippets(true); loadCustomSnips(); }
                  return next;
                });
              }}
              title="إدارة الردود السريعة (إضافة/تعديل/حذف)"
            >
              <Pencil className="h-3 w-3" />
              {manageSnippets ? 'إنهاء الإدارة' : 'إدارة'}
            </Button>
            {!hintsLoading && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs gap-1 text-purple-700 dark:text-purple-300"
                onClick={loadHints}
                title="تحديث التنبيهات"
              >
                <RefreshCw className="h-3 w-3" />
              </Button>
            )}
          </div>

          {/* Quick Snippets */}
          {showSnippets && snippets.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {snippets.map((snip) => (
                <Button
                  key={snip.id}
                  variant="outline"
                  size="sm"
                  className="h-6 text-[11px] px-2 border-purple-200 dark:border-purple-800/60 hover:bg-purple-100 dark:hover:bg-purple-900/30"
                  onClick={() => onUseReply(snip.text)}
                  title={snip.text}
                >
                  {snip.label}
                </Button>
              ))}
            </div>
          )}

          {/* Custom-snippet management (admin add/edit/delete) */}
          {manageSnippets && (
            <div className="mt-1 rounded-md border border-purple-200 dark:border-purple-800/60 bg-white/60 dark:bg-slate-900/40 p-2 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-purple-800 dark:text-purple-200">ردود سريعة مخصّصة</span>
                {savingSnip && <Loader2 className="h-3 w-3 animate-spin text-purple-500" />}
              </div>

              {/* Existing custom snippets with edit/delete */}
              {customSnips.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {customSnips.map((s) => (
                    <span key={s.id} className="inline-flex items-center gap-1 rounded-full border border-purple-200 dark:border-purple-800/60 bg-purple-50 dark:bg-purple-900/20 pl-1 pr-2 py-0.5 text-[11px]">
                      <button onClick={() => deleteSnip(s.id)} className="text-red-500 hover:text-red-600" title="حذف">
                        <X className="h-3 w-3" />
                      </button>
                      <button onClick={() => setSnipDraft(s)} className="hover:underline" title="تعديل">
                        {s.label}
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {/* Add / edit form */}
              {snipDraft ? (
                <div className="space-y-1.5">
                  <input
                    type="text"
                    placeholder="العنوان (الزر)"
                    value={snipDraft.label}
                    onChange={(e) => setSnipDraft({ ...snipDraft, label: e.target.value })}
                    className="w-full text-xs bg-transparent border border-purple-200 dark:border-purple-800/60 rounded px-2 py-1 outline-none"
                  />
                  <textarea
                    placeholder="نص الرد..."
                    value={snipDraft.text}
                    onChange={(e) => setSnipDraft({ ...snipDraft, text: e.target.value })}
                    rows={3}
                    className="w-full text-xs bg-transparent border border-purple-200 dark:border-purple-800/60 rounded px-2 py-1 outline-none resize-none"
                  />
                  <div className="flex items-center gap-1.5">
                    <Button size="sm" className="h-6 text-[11px] flex-1 bg-purple-600 hover:bg-purple-700" onClick={saveSnipDraft} disabled={!snipDraft.label.trim() || !snipDraft.text.trim()}>
                      حفظ
                    </Button>
                    <Button size="sm" variant="ghost" className="h-6 text-[11px]" onClick={() => setSnipDraft(null)}>
                      إلغاء
                    </Button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => setSnipDraft({ id: '', label: '', text: '', category: 'discovery' })}
                  className="w-full flex items-center justify-center gap-1 text-[11px] text-purple-700 dark:text-purple-300 py-1 rounded hover:bg-purple-50 dark:hover:bg-purple-900/20"
                >
                  <Plus className="h-3 w-3" /> إضافة رد سريع
                </button>
              )}
            </div>
          )}

          {/* Suggested reply */}
          {variants.length > 0 && (
            <div className="grid gap-2 pt-1">
              {variants.map((v, vi) => {
                const styles = VARIANT_STYLES[v.style];
                return (
                  <div
                    key={v.style}
                    className={cn(
                      'rounded-md border p-2 flex flex-col gap-1.5',
                      styles.border,
                      styles.bg
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm">{v.emoji}</span>
                        <span className="text-xs font-semibold">{v.label}</span>
                        <span className="text-[10px] opacity-70">— {v.description}</span>
                      </div>
                      <kbd className="text-[9px] px-1 py-0.5 rounded bg-black/5 dark:bg-white/10 text-muted-foreground shrink-0" title="اختصار: Alt + الرقم لتحميل الرد">
                        Alt+{vi + 1}
                      </kbd>
                    </div>
                    <p className="text-sm leading-relaxed text-foreground/90 whitespace-pre-wrap">
                      {v.reply}
                    </p>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 text-[11px] gap-1"
                        onClick={() => onUseReply(v.reply)}
                      >
                        <Pencil className="h-3 w-3" />
                        تعديل
                      </Button>
                      <Button
                        size="sm"
                        className={cn('h-6 text-[11px] gap-1 text-white', styles.button)}
                        onClick={() => onSendReply(v.reply)}
                      >
                        <Send className="h-3 w-3" />
                        إرسال
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {variantsLoading && variants.length === 0 && (
            <div className="flex items-center justify-center gap-2 py-3 text-xs text-purple-700 dark:text-purple-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>جاري توليد الرد المقترح...</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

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
}: {
  conversationId: string;
  clientName?: string;
  onUseReply: (text: string) => void;
  onSendReply: (text: string) => void;
  compact?: boolean;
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
          <div className="absolute z-50 mt-1 end-0 w-[min(92vw,360px)] rounded-lg border border-purple-200 dark:border-purple-800/60 bg-white dark:bg-slate-900 shadow-lg p-2 space-y-2">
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

interface ValidationWarning {
  message: string;
  blocking: boolean;
}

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
