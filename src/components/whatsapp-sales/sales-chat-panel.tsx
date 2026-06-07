'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Send,
  ArrowRight,
  Phone,
  Check,
  CheckCheck,
  Clock,
  AlertCircle,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  X,
  Video,
  Download,
  FileText,
  Mic,
  MapPin,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { collection, query, where, orderBy, onSnapshot } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import type { SalesConversationItem } from './sales-conversation-list';

interface SalesMessageItem {
  id: string;
  conversationId: string;
  from: string;
  to: string;
  direction: 'inbound' | 'outbound';
  type: string;
  content: {
    text?: string;
    caption?: string;
    fileName?: string;
    templateName?: string;
    mediaUrl?: string;
    mimeType?: string;
    latitude?: number;
    longitude?: number;
    locationName?: string;
    address?: string;
    duration?: number;
  };
  status: string;
  timestamp: { seconds: number };
  metadata?: {
    profileName?: string;
  };
}

interface SalesChatPanelProps {
  conversation: SalesConversationItem;
  userId: string;
  userName: string;
  onBack: () => void;
}

interface SalesAiSuggestion {
  reply: string;
  intent: string;
  confidence: number;
  suggestedAction?: string;
}

function formatMessageTime(ts: { seconds: number }): string {
  if (!ts?.seconds) return '';
  return new Date(ts.seconds * 1000).toLocaleTimeString('ar-EG', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDate(ts: { seconds: number }): string {
  if (!ts?.seconds) return '';
  const date = new Date(ts.seconds * 1000);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();
  if (isToday) return 'اليوم';
  if (isYesterday) return 'أمس';
  return date.toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
}

function StatusIcon({ status }: { status: string }) {
  switch (status) {
    case 'sent':
      return <Check className="h-3 w-3 text-slate-400" />;
    case 'delivered':
      return <CheckCheck className="h-3 w-3 text-slate-400" />;
    case 'read':
      return <CheckCheck className="h-3 w-3 text-blue-500" />;
    case 'failed':
      return <AlertCircle className="h-3 w-3 text-red-500" />;
    default:
      return <Clock className="h-3 w-3 text-slate-400" />;
  }
}

function SalesMessageContent({ msg }: { msg: SalesMessageItem }) {
  const [lightboxOpen, setLightboxOpen] = useState(false);

  switch (msg.type) {
    case 'image':
      return (
        <div>
          {msg.content.mediaUrl ? (
            <>
              <img
                src={msg.content.mediaUrl}
                alt=""
                className="rounded-md max-w-[240px] cursor-pointer hover:opacity-90 transition-opacity"
                onClick={() => setLightboxOpen(true)}
              />
              {lightboxOpen && (
                <div
                  className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4"
                  onClick={() => setLightboxOpen(false)}
                >
                  <div className="absolute top-4 left-4 flex gap-2 z-[101]" dir="ltr">
                    <a
                      href={msg.content.mediaUrl}
                      download
                      target="_blank"
                      rel="noopener noreferrer"
                      className="bg-white/20 hover:bg-white/30 text-white rounded-full p-2 transition-colors"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Download className="h-5 w-5" />
                    </a>
                    <button
                      className="bg-white/20 hover:bg-white/30 text-white rounded-full p-2 transition-colors"
                      onClick={() => setLightboxOpen(false)}
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>
                  <img
                    src={msg.content.mediaUrl}
                    alt=""
                    className="max-w-[90vw] max-h-[90vh] object-contain rounded-lg"
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center gap-2 text-sm opacity-70">
              <ImageIcon className="h-4 w-4" /> صورة
            </div>
          )}
          {msg.content.caption && <p className="text-sm mt-1">{msg.content.caption}</p>}
        </div>
      );
    case 'video':
      return (
        <div>
          {msg.content.mediaUrl ? (
            <video src={msg.content.mediaUrl} controls className="rounded-md max-w-[280px]" preload="metadata" />
          ) : (
            <div className="flex items-center gap-2 text-sm opacity-70">
              <Video className="h-4 w-4" /> فيديو
            </div>
          )}
          {msg.content.caption && <p className="text-sm mt-1">{msg.content.caption}</p>}
        </div>
      );
    case 'audio':
      return (
        <div className="flex items-center gap-2 min-w-[200px]">
          {msg.content.mediaUrl ? (
            <audio src={msg.content.mediaUrl} controls className="max-w-[250px]" />
          ) : (
            <>
              <Mic className="h-4 w-4" />
              <span className="text-sm">رسالة صوتية</span>
            </>
          )}
        </div>
      );
    case 'document':
      return (
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4" />
          <span className="text-sm">{msg.content.fileName || 'مستند'}</span>
          {msg.content.mediaUrl && (
            <a href={msg.content.mediaUrl} download target="_blank" rel="noopener noreferrer">
              <Download className="h-4 w-4 text-emerald-600" />
            </a>
          )}
        </div>
      );
    case 'location':
      return (
        <div className="flex items-center gap-2 text-sm">
          <MapPin className="h-4 w-4" />
          <span>{msg.content.locationName || msg.content.address || 'موقع'}</span>
        </div>
      );
    default:
      return (
        <p className="text-sm whitespace-pre-wrap break-words">{msg.content.text || ''}</p>
      );
  }
}

export function SalesChatPanel({ conversation, userId, userName, onBack }: SalesChatPanelProps) {
  const firestore = useFirestore();
  const [messages, setMessages] = useState<SalesMessageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState<SalesAiSuggestion | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const messagesRef = useRef<SalesMessageItem[]>([]);

  // Sound notification
  const playNotificationSound = useCallback(() => {
    try {
      if (!audioCtxRef.current) {
        audioCtxRef.current = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      }
      const ctx = audioCtxRef.current;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 600;
      osc.type = 'sine';
      gain.gain.value = 0.2;
      osc.start();
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
      osc.stop(ctx.currentTime + 0.3);
    } catch { /* silent */ }
  }, []);

  // Real-time messages listener
  useEffect(() => {
    if (!firestore || !conversation) {
      setMessages([]);
      return;
    }

    setLoading(true);
    setAiSuggestion(null);

    const q = query(
      collection(firestore, 'sales_whatsapp_messages'),
      where('conversationId', '==', conversation.id),
      orderBy('timestamp', 'asc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const msgs = snapshot.docs.map((doc) => ({
        id: doc.id,
        ...doc.data(),
      })) as SalesMessageItem[];

      // Check for new inbound message → load AI suggestion
      const prevCount = messagesRef.current.length;
      const hasNewInbound = msgs.length > prevCount && msgs[msgs.length - 1]?.direction === 'inbound';
      messagesRef.current = msgs;

      if (hasNewInbound) {
        playNotificationSound();
        // Delay to allow webhook to generate AI suggestion
        setTimeout(() => {
          apiFetch(`/api/whatsapp/sales-ai-suggestion?conversationId=${conversation.id}`)
            .then((r) => r.json())
            .then((data) => {
              if (data.suggestion) {
                setAiSuggestion({
                  reply: data.suggestion.suggestedReply,
                  intent: data.suggestion.intent,
                  confidence: data.suggestion.confidence,
                  suggestedAction: data.suggestion.suggestedAction,
                });
              }
            })
            .catch(() => {});
        }, 4000);
      }

      setMessages(msgs);
      setLoading(false);
    }, (error) => {
      console.error('Error listening to sales messages:', error);
      setLoading(false);
    });

    return () => unsubscribe();
  }, [firestore, conversation?.id, playNotificationSound]);

  // Load initial AI suggestion
  useEffect(() => {
    if (!conversation?.id) return;
    apiFetch(`/api/whatsapp/sales-ai-suggestion?conversationId=${conversation.id}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.suggestion) {
          setAiSuggestion({
            reply: data.suggestion.suggestedReply,
            intent: data.suggestion.intent,
            confidence: data.suggestion.confidence,
            suggestedAction: data.suggestion.suggestedAction,
          });
        }
      })
      .catch(() => {});
  }, [conversation?.id]);

  // Mark as read
  useEffect(() => {
    if (!conversation || !firestore || (conversation.unreadCount || 0) === 0) return;
    import('firebase/firestore').then(({ doc, updateDoc }) => {
      updateDoc(doc(firestore, 'sales_whatsapp_conversations', conversation.id), {
        unreadCount: 0,
      }).catch(console.error);
    });
  }, [conversation?.id, firestore]);

  // Auto-scroll
  const scrollToBottom = useCallback(() => {
    if (scrollRef.current) {
      const el = scrollRef.current.querySelector('[data-radix-scroll-area-viewport]');
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(scrollToBottom, 100);
    return () => clearTimeout(timer);
  }, [messages, scrollToBottom]);

  useEffect(() => {
    if (conversation) inputRef.current?.focus();
  }, [conversation?.id]);

  // Send message
  const handleSend = async (overrideText?: string) => {
    const trimmed = (overrideText || text).trim();
    if (!trimmed || !conversation || sending) return;

    setSending(true);
    const phoneDigits = (conversation.clientPhone || '').replace(/\+/g, '');

    try {
      const res = await apiFetch('/api/whatsapp/send-sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: phoneDigits,
          type: 'text',
          content: { text: trimmed },
          sentBy: userId,
          sentByName: userName,
        }),
      });

      if (res.ok) {
        setText('');
        setAiSuggestion(null);
        if (inputRef.current) inputRef.current.style.height = 'auto';
      }
    } catch (error) {
      console.error('Sales send error:', error);
    }
    setSending(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  // AI: Get suggested reply
  const handleAiSuggest = async () => {
    if (!conversation || aiLoading) return;
    setAiLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/sales-ai-suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: conversation.id,
          clientName: conversation.clientName,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setAiSuggestion(data.data);
      }
    } catch (error) {
      console.error('Sales AI suggest error:', error);
    }
    setAiLoading(false);
  };

  // Auto-resize textarea
  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    e.target.style.height = 'auto';
    e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px';
  };

  // Group messages by date
  const groupedMessages: { date: string; messages: SalesMessageItem[] }[] = [];
  let lastDate = '';
  for (const msg of messages) {
    const d = formatDate(msg.timestamp);
    if (d !== lastDate) {
      groupedMessages.push({ date: d, messages: [msg] });
      lastDate = d;
    } else {
      groupedMessages[groupedMessages.length - 1].messages.push(msg);
    }
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-3 py-2 border-b border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30 shrink-0">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" className="shrink-0 h-8 w-8 md:hidden" onClick={onBack}>
            <ArrowRight className="h-4 w-4" />
          </Button>
          <Avatar className="h-9 w-9 shrink-0">
            <AvatarFallback className="bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300 text-xs">
              {conversation.clientName
                ? conversation.clientName.slice(0, 2).toUpperCase()
                : (conversation.clientPhone || '??').slice(-2)}
            </AvatarFallback>
          </Avatar>
          <div className="flex-1 min-w-0">
            <h3 className="font-medium text-sm truncate">
              {conversation.clientName || conversation.clientPhone}
            </h3>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Phone className="h-3 w-3 shrink-0" />
              <span dir="ltr" className="truncate">{conversation.clientPhone}</span>
              <Badge variant="outline" className="text-[10px] h-4 bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800 mr-1">
                PromptMaster
              </Badge>
            </div>
          </div>
        </div>
      </div>

      {/* Messages */}
      <ScrollArea ref={scrollRef} className="flex-1 min-h-0 bg-[#e5efe5] dark:bg-slate-900/50">
        <div className="px-3 py-4 space-y-1">
          {loading ? (
            <div className="space-y-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className={cn('flex', i % 2 === 0 ? 'justify-start' : 'justify-end')}>
                  <Skeleton className="h-12 w-48 rounded-lg" />
                </div>
              ))}
            </div>
          ) : messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
              <p className="text-sm">لا توجد رسائل بعد</p>
            </div>
          ) : (
            groupedMessages.map((group) => (
              <div key={group.date}>
                {/* Date separator */}
                <div className="flex items-center justify-center my-3">
                  <span className="bg-white/80 dark:bg-slate-800/80 text-xs text-muted-foreground px-3 py-1 rounded-full shadow-sm">
                    {group.date}
                  </span>
                </div>
                {/* Messages */}
                {group.messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={cn(
                      'flex mb-1',
                      msg.direction === 'outbound' ? 'justify-start' : 'justify-end'
                    )}
                  >
                    <div
                      className={cn(
                        'max-w-[75%] rounded-lg px-3 py-1.5 shadow-sm',
                        msg.direction === 'outbound'
                          ? 'bg-emerald-500 text-white rounded-tl-none'
                          : 'bg-white dark:bg-slate-800 rounded-tr-none'
                      )}
                    >
                      <SalesMessageContent msg={msg} />
                      <div className={cn(
                        'flex items-center justify-end gap-1 mt-0.5',
                        msg.direction === 'outbound' ? 'text-emerald-100' : 'text-muted-foreground'
                      )}>
                        <span className="text-[10px]">{formatMessageTime(msg.timestamp)}</span>
                        {msg.direction === 'outbound' && <StatusIcon status={msg.status} />}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      </ScrollArea>

      {/* AI Suggestion */}
      {aiSuggestion && (
        <div className="px-3 py-2 border-t border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30">
          <div className="flex items-start gap-2">
            <Sparkles className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 mb-1">
                <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                  اقتراح AI
                </span>
                <Badge variant="outline" className="text-[9px] h-3.5 px-1">
                  {aiSuggestion.intent}
                </Badge>
                <span className="text-[10px] text-muted-foreground">
                  {Math.round(aiSuggestion.confidence * 100)}%
                </span>
              </div>
              <p className="text-xs text-foreground bg-white dark:bg-slate-800 rounded p-2 border">
                {aiSuggestion.reply}
              </p>
              {aiSuggestion.suggestedAction && (
                <p className="text-[10px] text-emerald-600 dark:text-emerald-400 mt-1">
                  💡 {aiSuggestion.suggestedAction}
                </p>
              )}
              <div className="flex gap-1.5 mt-1.5">
                <Button
                  size="sm"
                  className="h-6 text-[11px] bg-emerald-600 hover:bg-emerald-700"
                  onClick={() => handleSend(aiSuggestion.reply)}
                  disabled={sending}
                >
                  إرسال
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 text-[11px]"
                  onClick={() => {
                    setText(aiSuggestion.reply);
                    inputRef.current?.focus();
                  }}
                >
                  تعديل
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 text-[11px]"
                  onClick={() => setAiSuggestion(null)}
                >
                  <X className="h-3 w-3" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Input area */}
      <div className="px-3 py-2 border-t border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-950 shrink-0">
        <div className="flex items-end gap-2">
          {/* AI button */}
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
            onClick={handleAiSuggest}
            disabled={aiLoading}
            title="اقتراح AI"
          >
            {aiLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
          </Button>

          {/* Textarea */}
          <textarea
            ref={inputRef}
            value={text}
            onChange={handleTextChange}
            onKeyDown={handleKeyDown}
            placeholder="اكتب رسالة..."
            className="flex-1 resize-none rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/30 dark:bg-slate-900 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 min-h-[36px] max-h-[120px]"
            rows={1}
            disabled={sending}
            dir="auto"
          />

          {/* Send */}
          <Button
            size="icon"
            className="h-9 w-9 shrink-0 bg-emerald-600 hover:bg-emerald-700"
            onClick={() => handleSend()}
            disabled={!text.trim() || sending}
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
