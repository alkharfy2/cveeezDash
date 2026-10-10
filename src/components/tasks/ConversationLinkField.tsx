'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Firestore } from 'firebase/firestore';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { fetchTodayConversations, type ConversationLite } from '@/lib/conversation-link';
import { MessageCircle, Search, Phone, X, Check, Loader2, ChevronsUpDown } from 'lucide-react';

export type ConversationLinkMode = 'conversation' | 'external';

export interface ConversationLinkValue {
  mode: ConversationLinkMode;
  conversationId: string | null;
  conversationLabel: string | null; // اسم/رقم العميل للعرض فقط
}

export const EMPTY_CONVERSATION_LINK: ConversationLinkValue = {
  mode: 'conversation',
  conversationId: null,
  conversationLabel: null,
};

interface Props {
  firestore: Firestore;
  value: ConversationLinkValue;
  onChange: (v: ConversationLinkValue) => void;
  /** رقم العميل المُدخل — يُستخدم فقط لإظهار تلميح المطابقة التلقائية (بدون تعبئة أي حقل). */
  clientPhone?: string;
  disabled?: boolean;
}

const digits10 = (p?: string) => (p || '').replace(/\D/g, '').slice(-10);

function fmtTime(ms: number): string {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function ConversationLinkField({ firestore, value, onChange, clientPhone, disabled }: Props) {
  const [conversations, setConversations] = useState<ConversationLite[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');

  // تحميل محادثات النهاردة مرة واحدة
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchTodayConversations(firestore, 50)
      .then((rows) => { if (alive) setConversations(rows); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [firestore]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return conversations;
    const qDigits = q.replace(/\D/g, '');
    return conversations.filter((c) => {
      const nameHit = c.clientName.toLowerCase().includes(q);
      const phoneHit = qDigits.length > 0 && (c.clientPhone || '').replace(/\D/g, '').includes(qDigits);
      return nameHit || phoneHit;
    });
  }, [conversations, search]);

  // تلميح المطابقة التلقائية: لو فيه محادثة بنفس الرقم ومفيش اختيار يدوي
  const autoMatch = useMemo(() => {
    if (value.conversationId) return null;
    const d = digits10(clientPhone);
    if (d.length < 9) return null;
    return conversations.find((c) => digits10(c.clientPhone) === d) || null;
  }, [conversations, clientPhone, value.conversationId]);

  const setMode = (mode: ConversationLinkMode) => {
    if (mode === value.mode) return;
    onChange({ mode, conversationId: null, conversationLabel: null });
  };

  const pick = (c: ConversationLite) => {
    onChange({
      mode: 'conversation',
      conversationId: c.id,
      conversationLabel: `${c.clientName || 'بدون اسم'} · ${c.clientPhone}`,
    });
    setOpen(false);
    setSearch('');
  };

  const clearPick = () => onChange({ ...value, conversationId: null, conversationLabel: null });

  return (
    <div className="space-y-3">
      {/* مفتاح الوضع */}
      <div className="inline-flex rounded-xl border border-border p-1 bg-surface">
        <button
          type="button"
          disabled={disabled}
          onClick={() => setMode('conversation')}
          className={cn(
            'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors',
            value.mode === 'conversation'
              ? 'bg-success/10 text-success shadow'
              : 'text-text-muted hover:bg-surface',
          )}
        >
          <MessageCircle className="h-4 w-4" />
          من محادثة
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setMode('external')}
          className={cn(
            'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors',
            value.mode === 'external'
              ? 'bg-warning/10 text-warning shadow'
              : 'text-text-muted hover:bg-surface',
          )}
        >
          <Phone className="h-4 w-4" />
          رقم خارجي
        </button>
      </div>

      {value.mode === 'conversation' ? (
        <div className="space-y-2">
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                disabled={disabled}
                className="w-full justify-between font-normal"
              >
                <span className={cn('truncate', !value.conversationLabel && 'text-text-muted')}>
                  {value.conversationLabel || 'اختر محادثة من محادثات النهاردة...'}
                </span>
                <ChevronsUpDown className="h-4 w-4 opacity-50 shrink-0" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
              <div className="flex items-center gap-2 border-b px-3 py-2">
                <Search className="h-4 w-4 text-text-muted shrink-0" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="ابحث بالاسم أو الرقم..."
                  className="bg-surface border-border text-text h-8 border-0 shadow-none focus-visible:ring-0 px-0"
                />
              </div>
              <div className="max-h-64 overflow-y-auto">
                {loading ? (
                  <div className="flex items-center justify-center py-6 text-sm text-text-muted gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" /> جاري التحميل...
                  </div>
                ) : filtered.length === 0 ? (
                  <p className="py-6 text-center text-sm text-text-muted">
                    {conversations.length === 0 ? 'لا توجد محادثات اليوم' : 'لا نتائج للبحث'}
                  </p>
                ) : (
                  filtered.map((c) => {
                    const selected = c.id === value.conversationId;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => pick(c)}
                        className={cn(
                          'flex w-full items-start gap-2 px-3 py-2 text-start hover:bg-surface transition-colors',
                          selected && 'bg-success/10',
                        )}
                      >
                        <Check className={cn('h-4 w-4 mt-0.5 shrink-0', selected ? 'opacity-100 text-success' : 'opacity-0')} />
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center justify-between gap-2">
                            <span className="font-medium truncate">{c.clientName || 'بدون اسم'}</span>
                            <span className="text-[11px] text-text-muted shrink-0">{fmtTime(c.lastMessageAt)}</span>
                          </span>
                          <span className="block text-xs text-text-muted" dir="ltr">{c.clientPhone}</span>
                          {c.lastMessage && (
                            <span className="block text-xs text-text-muted/80 truncate">{c.lastMessage}</span>
                          )}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </PopoverContent>
          </Popover>

          {value.conversationId ? (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-success/10 border border-success/30 px-3 py-2 text-sm text-success">
              <span className="flex items-center gap-1.5 truncate">
                <Check className="h-4 w-4 shrink-0" />
                مربوطة بـ: {value.conversationLabel}
              </span>
              <button type="button" onClick={clearPick} disabled={disabled} className="shrink-0 hover:text-success">
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : autoMatch ? (
            <p className="text-xs text-success flex items-center gap-1.5">
              <Check className="h-3.5 w-3.5" />
              هتتربط تلقائياً بمحادثة: {autoMatch.clientName || autoMatch.clientPhone}
            </p>
          ) : (
            <p className="text-xs text-text-muted">
              اختر المحادثة المرتبطة بالمهمة، أو لو العميل اتكلم قبل كده هتتربط تلقائياً برقمه.
            </p>
          )}
        </div>
      ) : (
        <div className="rounded-lg bg-warning/10 border border-warning/30 px-3 py-2.5 text-sm text-warning">
          <p className="flex items-center gap-1.5 font-medium">
            <Phone className="h-4 w-4 shrink-0" />
            مهمة من رقم خارجي
          </p>
          <p className="mt-1 text-xs">
            اكتب رقم العميل في خانة «رقم التليفون». المهمة دي مش هتتربط بمحادثة إنبوكس.
          </p>
        </div>
      )}
    </div>
  );
}
