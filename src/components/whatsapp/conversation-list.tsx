'use client';

import { useState, useMemo } from 'react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { Search, MessageSquare, BotOff } from 'lucide-react';
import { cn } from '@/lib/utils';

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
  messageCount: number;
  isInServiceWindow?: boolean;
  aiPaused?: boolean;
  tags?: string[];
  ctwaClid?: string;
  source?: string;
  feedbackRating?: number;
  feedbackLabel?: string;
  feedbackSent?: boolean;
}

interface ConversationListProps {
  conversations: ConversationItem[];
  loading: boolean;
  selectedId: string | null;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onSelect: (conversation: ConversationItem) => void;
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
}: ConversationListProps) {
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [activeStatus, setActiveStatus] = useState<string | null>(null);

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
        <div className="relative">
          <Search className="absolute top-1/2 -translate-y-1/2 start-3 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="بحث بالاسم أو الرقم..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="ps-9 h-9"
          />
        </div>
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
      <ScrollArea className="flex-1">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <MessageSquare className="h-10 w-10 mb-2 opacity-40" />
            <p className="text-sm">
              {searchQuery ? 'لا توجد نتائج' : 'لا توجد محادثات'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/50">
            {filtered.map((conv) => (
              <button
                key={conv.id}
                onClick={() => onSelect(conv)}
                className={cn(
                  'w-full flex items-start gap-3 p-3 text-start transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50',
                  selectedId === conv.id && 'bg-emerald-50 dark:bg-emerald-900/20 hover:bg-emerald-50 dark:hover:bg-emerald-900/20'
                )}
              >
                {/* Avatar */}
                <div className="relative shrink-0">
                  <Avatar className="h-10 w-10">
                    <AvatarFallback className={cn(
                      'text-xs font-medium',
                      conv.isInServiceWindow
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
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
                    <span className="font-medium text-sm truncate">
                      {conv.clientName || conv.clientPhone}
                    </span>
                    <span className="text-[11px] text-muted-foreground shrink-0">
                      {formatTime(conv.lastMessageAt)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-0.5">
                    <p className="text-xs text-muted-foreground truncate">
                      {conv.lastMessageDirection === 'outbound' && (
                        <span className="text-emerald-600 dark:text-emerald-400">← </span>
                      )}
                      {conv.lastMessage || '...'}
                    </p>
                    {conv.unreadCount > 0 && (
                      <Badge
                        variant="default"
                        className="bg-emerald-500 text-white h-5 min-w-[20px] flex items-center justify-center text-[10px] px-1.5 shrink-0"
                      >
                        {conv.unreadCount}
                      </Badge>
                    )}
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
                    {conv.tags && conv.tags.length > 0 && (
                      <div className="flex gap-0.5">
                        {conv.tags.slice(0, 3).map(t => (
                          <span key={t} className="text-[8px] px-1 rounded bg-slate-100 dark:bg-slate-800">
                            {t === 'vip' ? '⭐' : t === 'urgent' ? '🔥' : t === 'sales' ? '💰' : t === 'support' ? '🛟' : '❓'}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
