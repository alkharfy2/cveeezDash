'use client';

import { useState, useMemo, useEffect } from 'react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Search, MessageSquare, BotOff, Banknote, Plus, Zap, Send, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';
import { NewConversationDialog } from './new-conversation-dialog';

export interface ConversationItem {
  id: string;
  clientName: string;
  clientPhone: string;
  lastMessage: string;
  lastMessageAt: { seconds: number } | null;
  lastMessageDirection: 'inbound' | 'outbound';
  unreadCount: number;
  status: string;
  assignedModeratorName?: string;
  assignedModeratorId?: string;
  assignedToAi?: boolean;
  messageCount: number;
  isInServiceWindow?: boolean;
  serviceWindowExpiresAt?: { seconds: number } | null;
  aiPaused?: boolean;
  tags?: string[];
  ctwaClid?: string;
  source?: string;
  feedbackRating?: number;
  feedbackLabel?: string;
  feedbackSent?: boolean;
  hasPaymentScreenshot?: boolean;
  lastPaymentAmount?: number;
  lastPaymentCurrency?: string;
  lastPaymentConfidence?: string;
  policySentAt?: { seconds: number } | null;
  channel?: WhatsAppChannel;
  clientClassification?: 'hot' | 'warm' | 'cold' | 'urgent' | 'unclassified';
  classificationReason?: string;
}

interface ConversationListProps {
  conversations: ConversationItem[];
  loading: boolean;
  selectedId: string | null;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onSelect: (conversation: ConversationItem) => void;
  channelFilter?: 'all' | WhatsAppChannel;
  onChannelFilterChange?: (filter: 'all' | WhatsAppChannel) => void;
  userId?: string;
  currentChannel?: WhatsAppChannel;
  onNewConversation?: (conversationId: string, channel: WhatsAppChannel) => void;
  onQuickReply?: (conversationId: string, phone: string, text: string) => void;
}

function getInitials(name: string, phone: string): string {
  if (name) {
    const parts = name.trim().split(/\s+/);
    return parts.length > 1
      ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
      : name.slice(0, 2).toUpperCase();
  }
  return phone.slice(-2);
}

function formatTime(ts: { seconds: number } | null): string {
  if (!ts?.seconds) return '';
  const date = new Date(ts.seconds * 1000);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();

  if (isToday) {
    return date.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  }
  if (isYesterday) {
    return 'أمس';
  }
  return date.toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' });
}

export function ConversationList({
  conversations,
  loading,
  selectedId,
  searchQuery,
  onSearchChange,
  onSelect,
  channelFilter,
  onChannelFilterChange,
  userId,
  currentChannel,
  onNewConversation,
  onQuickReply,
}: ConversationListProps) {
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [activeStatus, setActiveStatus] = useState<string | null>(null);
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [quickReplyTarget, setQuickReplyTarget] = useState<ConversationItem | null>(null);
  const [quickReplyText, setQuickReplyText] = useState('');
  const [quickReplySending, setQuickReplySending] = useState(false);
  const [quickReplies, setQuickReplies] = useState<Array<{ id: string; title: string; text: string; category: string }>>([]);

  // Load quick replies when popover opens
  useEffect(() => {
    if (quickReplyTarget) {
      fetch('/api/whatsapp/quick-replies')
        .then(r => r.json())
        .then(data => { if (data.replies) setQuickReplies(data.replies); })
        .catch(() => {});
    }
  }, [quickReplyTarget]);

  const handleQuickReplySend = async (text: string) => {
    if (!quickReplyTarget || !text.trim()) return;
    const windowExpired = quickReplyTarget.serviceWindowExpiresAt
      ? quickReplyTarget.serviceWindowExpiresAt.seconds * 1000 <= Date.now()
      : true;
    if (windowExpired) return;
    setQuickReplySending(true);
    try {
      const phone = quickReplyTarget.clientPhone.replace(/\D/g, '');
      if (onQuickReply) {
        onQuickReply(quickReplyTarget.id, phone, text);
      } else {
        await fetch('/api/whatsapp/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: phone,
            type: 'text',
            content: { text },
            sentBy: userId || 'unknown',
          }),
        });
      }
      setQuickReplyTarget(null);
      setQuickReplyText('');
    } catch { /* ignore */ }
    setQuickReplySending(false);
  };

  const filtered = useMemo(() => {
    let result = conversations;
    if (activeTag) {
      result = result.filter(c => c.tags?.includes(activeTag));
    }
    if (activeStatus) {
      result = result.filter(c => c.status === activeStatus);
    }
    if (!searchQuery.trim()) return result;
    const q = searchQuery.toLowerCase();
    return result.filter(
      (c) =>
        c.clientName?.toLowerCase().includes(q) ||
        c.clientPhone?.includes(q) ||
        c.lastMessage?.toLowerCase().includes(q)
    );
  }, [conversations, searchQuery, activeTag, activeStatus]);

  if (loading) {
    return (
      <div className="flex flex-col h-full">
        <div className="p-3 border-b border-slate-200 dark:border-slate-800">
          <Skeleton className="h-9 w-full rounded-md" />
        </div>
        <div className="p-3 space-y-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="h-10 w-10 rounded-full shrink-0" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-3 w-40" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Search */}
      <div className="p-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute top-1/2 -translate-y-1/2 start-3 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="بحث بالاسم أو الرقم..."
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              className="ps-9 h-9"
            />
          </div>
          {onNewConversation && (
            <Button
              variant="outline"
              size="icon"
              className="shrink-0 h-9 w-9 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-900/30"
              onClick={() => setNewConvOpen(true)}
              title="محادثة جديدة"
            >
              <Plus className="h-4 w-4" />
            </Button>
          )}
        </div>
        {/* Channel Filter */}
        {onChannelFilterChange && (
          <div className="flex gap-1 mt-2">
            {([
              { id: 'all' as const, label: 'الكل', color: '' },
              { id: 'cveeez' as const, label: '🔵 سيفيز', color: 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border-blue-300' },
              { id: 'promptmaster' as const, label: '🟠 برومبت', color: 'bg-orange-100 dark:bg-orange-900/30 text-orange-700 dark:text-orange-300 border-orange-300' },
            ]).map(ch => (
              <button
                key={ch.id}
                onClick={() => onChannelFilterChange(ch.id)}
                className={cn(
                  'px-2 py-0.5 rounded text-[10px] border transition-all',
                  channelFilter === ch.id
                    ? (ch.color || 'bg-slate-200 dark:bg-slate-700 font-medium border-slate-300')
                    : 'border-transparent text-muted-foreground hover:bg-slate-100 dark:hover:bg-slate-800'
                )}
              >
                {ch.label}
              </button>
            ))}
          </div>
        )}
        {/* Status Filter */}
        <div className="flex gap-1 mt-2">
          {([
            { id: null, label: 'الكل', dot: '' },
            { id: 'active', label: 'مفتوحة', dot: 'bg-green-500' },
            { id: 'waiting', label: 'انتظار', dot: 'bg-amber-500' },
            { id: 'resolved', label: 'محلولة', dot: 'bg-slate-400' },
          ] as const).map(st => (
            <button
              key={st.id || 'all'}
              onClick={() => setActiveStatus(activeStatus === st.id ? null : st.id)}
              className={cn(
                'px-2 py-0.5 rounded text-[10px] transition-all',
                activeStatus === st.id ? 'bg-slate-200 dark:bg-slate-700 font-medium' : 'text-muted-foreground hover:bg-slate-100 dark:hover:bg-slate-800'
              )}
            >
              {st.dot && <span className={cn('inline-block w-1.5 h-1.5 rounded-full mr-1', st.dot)} />}
              {st.label}
            </button>
          ))}
        </div>
        {/* Tag Filter */}
        <div className="flex gap-1 mt-1 overflow-x-auto">
          {[
            { id: 'vip', label: '⭐ VIP', color: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300' },
            { id: 'urgent', label: '🔥 عاجل', color: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300' },
            { id: 'sales', label: '💰 مبيعات', color: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300' },
            { id: 'support', label: '🛟 دعم', color: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300' },
            { id: 'inquiry', label: '❓ استفسار', color: 'bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-300' },
            { id: 'purchased', label: '💳 اشترى', color: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300' },
            { id: 'completed', label: '✅ مكتملة', color: 'bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-300' },
            { id: 'bad_client', label: '❌ عميل خاطئ', color: 'bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-300' },
            { id: 'rated', label: '⭐ مقيّمة', color: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' },
          ].map(tag => (
            <button
              key={tag.id}
              onClick={() => setActiveTag(activeTag === tag.id ? null : tag.id)}
              className={cn(
                'px-2 py-0.5 rounded-full text-[10px] whitespace-nowrap border transition-all',
                activeTag === tag.id ? tag.color + ' border-current font-medium' : 'bg-transparent border-slate-200 dark:border-slate-700 text-muted-foreground hover:bg-slate-50 dark:hover:bg-slate-800'
              )}
            >
              {tag.label}
            </button>
          ))}
        </div>
      </div>

      {/* Conversation list */}
      <ScrollArea className="flex-1 [&>div>div]:!block">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <MessageSquare className="h-10 w-10 mb-2 opacity-40" />
            <p className="text-sm">
              {searchQuery ? 'لا توجد نتائج' : 'لا توجد محادثات'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/50">
            {filtered.map((conv) => {
              const chConfig = conv.channel ? CHANNELS[conv.channel] : null;
              return (
              <button
                key={conv.id + (conv.channel || '')}
                onClick={() => onSelect(conv)}
                className={cn(
                  'w-full flex items-start gap-3 p-3 text-start transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50 group',
                  selectedId === conv.id && 'bg-emerald-50 dark:bg-emerald-900/20 hover:bg-emerald-50 dark:hover:bg-emerald-900/20',
                  chConfig && `border-s-[3px] ${chConfig.borderColor}`
                )}
              >
                {/* Avatar */}
                <div className="relative shrink-0">
                  <Avatar className="h-10 w-10">
                    <AvatarFallback className={cn(
                      'text-xs font-medium',
                      (conv.serviceWindowExpiresAt && conv.serviceWindowExpiresAt.seconds * 1000 > Date.now())
                        ? conv.channel === 'promptmaster'
                          ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                    )}>
                      {getInitials(conv.clientName, conv.clientPhone)}
                    </AvatarFallback>
                  </Avatar>
                  <span className={cn(
                    'absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-white dark:border-slate-900',
                    conv.status === 'active' ? 'bg-green-500' :
                    conv.status === 'waiting' ? 'bg-amber-500' : 'bg-slate-400'
                  )} />
                </div>

                {/* Content */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className={cn(
                        'font-medium text-sm truncate',
                        conv.unreadCount > 0 && 'font-bold'
                      )}>
                        {conv.clientName || conv.clientPhone}
                      </span>
                      {chConfig && (
                        <span className={cn('px-1.5 py-0 rounded text-[9px] font-medium shrink-0', chConfig.badgeClass)}>
                          {chConfig.label}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {conv.unreadCount > 0 && (
                        <Badge
                          variant="default"
                          className="bg-emerald-500 text-white h-5 min-w-[20px] rounded-full flex items-center justify-center text-[11px] font-bold px-1.5"
                        >
                          {conv.unreadCount}
                        </Badge>
                      )}
                      <span className={cn(
                        'text-[11px] shrink-0',
                        conv.unreadCount > 0 ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-muted-foreground'
                      )}>
                        {formatTime(conv.lastMessageAt)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 mt-0.5">
                    <p className={cn(
                      'text-xs truncate',
                      conv.unreadCount > 0 ? 'text-foreground font-medium' : 'text-muted-foreground'
                    )}>
                      {conv.lastMessageDirection === 'outbound' && (
                        <span className="text-emerald-600 dark:text-emerald-400">← </span>
                      )}
                      {conv.lastMessage || '...'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 mt-0.5">
                    {conv.assignedModeratorName && (
                      <p className="text-[11px] text-blue-500 dark:text-blue-400 truncate">
                        ← {conv.assignedModeratorName}
                      </p>
                    )}
                    {conv.aiPaused && (
                      <span className="flex items-center gap-0.5 text-[10px] text-orange-500 dark:text-orange-400" title="AI متوقف">
                        <BotOff className="h-3 w-3" />
                      </span>
                    )}
                    {conv.hasPaymentScreenshot && (
                      <span className="flex items-center gap-0.5 text-[10px] text-green-600 dark:text-green-400" title={`إيصال دفع${conv.lastPaymentAmount ? ` — ${conv.lastPaymentAmount} ${conv.lastPaymentCurrency || 'EGP'}` : ''}`}>
                        <Banknote className="h-3 w-3" />
                        {conv.lastPaymentAmount && <span>{conv.lastPaymentAmount}</span>}
                      </span>
                    )}
                    {conv.tags && conv.tags.length > 0 && (
                      <div className="flex gap-0.5">
                        {conv.tags.slice(0, 3).map(t => (
                          <span key={t} className="text-[8px] px-1 rounded bg-slate-100 dark:bg-slate-800">
                            {t === 'vip' ? '⭐' : t === 'urgent' ? '🔥' : t === 'sales' ? '💰' : t === 'support' ? '🛟' : '❓'}
                          </span>
                        ))}
                      </div>
                    )}
                    {conv.clientClassification && conv.clientClassification !== 'unclassified' && (
                      <span className={cn('text-[8px] px-1 rounded font-medium',
                        conv.clientClassification === 'hot' && 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
                        conv.clientClassification === 'warm' && 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400',
                        conv.clientClassification === 'cold' && 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
                        conv.clientClassification === 'urgent' && 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400',
                      )}>
                        {conv.clientClassification === 'hot' ? '🔥 ساخن' : conv.clientClassification === 'warm' ? '🟡 دافئ' : conv.clientClassification === 'cold' ? '🔵 بارد' : '⚡ عاجل'}
                      </span>
                    )}
                  </div>
                </div>

                {/* Quick Reply Button */}
                {(() => {
                  const windowExpired = conv.serviceWindowExpiresAt
                    ? conv.serviceWindowExpiresAt.seconds * 1000 <= Date.now()
                    : true;
                  return (
                    <div className="shrink-0 self-center opacity-0 group-hover:opacity-100 transition-opacity">
                      <Popover
                        open={quickReplyTarget?.id === conv.id}
                        onOpenChange={(open) => {
                          if (open) setQuickReplyTarget(conv);
                          else { setQuickReplyTarget(null); setQuickReplyText(''); }
                        }}
                      >
                        <PopoverTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 text-blue-500 hover:text-blue-600 hover:bg-blue-100 dark:hover:bg-blue-900/30"
                            onClick={(e) => { e.stopPropagation(); }}
                            disabled={windowExpired}
                            title={windowExpired ? 'النافذة مغلقة — استخدم Template' : 'رد سريع'}
                          >
                            <Zap className="h-3 w-3" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-72 p-2" align="end" side="left" onClick={(e) => e.stopPropagation()}>
                          <div className="space-y-2">
                            <p className="text-xs font-medium text-muted-foreground">رد سريع على {conv.clientName || conv.clientPhone}</p>
                            {quickReplies.length > 0 && (
                              <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                                {quickReplies.map(qr => (
                                  <button
                                    key={qr.id}
                                    className="text-[10px] px-2 py-1 rounded-full bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors"
                                    onClick={() => handleQuickReplySend(qr.text)}
                                    disabled={quickReplySending}
                                  >
                                    {qr.title}
                                  </button>
                                ))}
                              </div>
                            )}
                            <div className="flex gap-1">
                              <Input
                                value={quickReplyText}
                                onChange={e => setQuickReplyText(e.target.value)}
                                placeholder="اكتب رد..."
                                className="h-7 text-xs"
                                onKeyDown={e => { if (e.key === 'Enter') handleQuickReplySend(quickReplyText); }}
                                disabled={quickReplySending}
                              />
                              <Button
                                size="icon"
                                className="h-7 w-7 shrink-0"
                                onClick={() => handleQuickReplySend(quickReplyText)}
                                disabled={!quickReplyText.trim() || quickReplySending}
                              >
                                <Send className="h-3 w-3" />
                              </Button>
                            </div>
                          </div>
                        </PopoverContent>
                      </Popover>
                    </div>
                  );
                })()}
              </button>
              );
            })}
          </div>
        )}
      </ScrollArea>

      {/* New Conversation Dialog */}
      {onNewConversation && (
        <NewConversationDialog
          open={newConvOpen}
          onOpenChange={setNewConvOpen}
          defaultChannel={currentChannel || 'cveeez'}
          userId={userId || ''}
          onConversationCreated={onNewConversation}
        />
      )}
    </div>
  );
}
