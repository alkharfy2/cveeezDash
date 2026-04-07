'use client';

import { useMemo } from 'react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { Search, ShoppingCart } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface SalesConversationItem {
  id: string;
  clientName?: string;
  clientPhone?: string;
  lastMessage?: string;
  lastMessageAt?: { seconds: number } | null;
  lastMessageDirection?: 'inbound' | 'outbound';
  unreadCount?: number;
  status?: string;
  messageCount?: number;
  channel?: string;
}

interface SalesConversationListProps {
  conversations: SalesConversationItem[];
  loading: boolean;
  selectedId: string | null;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onSelect: (conversation: SalesConversationItem) => void;
}

function getInitials(name?: string, phone?: string): string {
  if (name) {
    const parts = name.trim().split(/\s+/);
    return parts.length > 1
      ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
      : name.slice(0, 2).toUpperCase();
  }
  return (phone || '??').slice(-2);
}

function formatTime(ts: { seconds: number } | null | undefined): string {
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
  if (isYesterday) return 'أمس';
  return date.toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' });
}

export function SalesConversationList({
  conversations,
  loading,
  selectedId,
  searchQuery,
  onSearchChange,
  onSelect,
}: SalesConversationListProps) {
  const filtered = useMemo(() => {
    if (!searchQuery.trim()) return conversations;
    const q = searchQuery.toLowerCase();
    return conversations.filter(
      (c) =>
        c.clientName?.toLowerCase().includes(q) ||
        c.clientPhone?.includes(q) ||
        c.lastMessage?.toLowerCase().includes(q)
    );
  }, [conversations, searchQuery]);

  if (loading) {
    return (
      <div className="flex flex-col h-full">
        <div className="p-3 border-b border-emerald-200 dark:border-emerald-800">
          <Skeleton className="h-9 w-full rounded-md" />
        </div>
        <div className="p-3 space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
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
      {/* Header: label */}
      <div className="px-3 pt-3 pb-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
        <ShoppingCart className="h-3.5 w-3.5" />
        محادثات المبيعات
      </div>

      {/* Search */}
      <div className="px-3 pb-2 border-b border-emerald-100 dark:border-emerald-900">
        <div className="relative">
          <Search className="absolute top-1/2 -translate-y-1/2 start-3 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="بحث بالاسم أو الرقم..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="ps-9 h-9"
          />
        </div>
      </div>

      {/* List */}
      <ScrollArea className="flex-1 [&>div>div]:!block">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <ShoppingCart className="h-10 w-10 mb-2 opacity-40" />
            <p className="text-sm">
              {searchQuery ? 'لا توجد نتائج' : 'لا توجد محادثات مبيعات'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-emerald-50 dark:divide-emerald-900/50">
            {filtered.map((conv) => (
              <button
                key={conv.id}
                onClick={() => onSelect(conv)}
                className={cn(
                  'w-full flex items-start gap-3 p-3 text-start transition-colors hover:bg-emerald-50 dark:hover:bg-emerald-900/20',
                  selectedId === conv.id && 'bg-emerald-100 dark:bg-emerald-900/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/40'
                )}
              >
                <Avatar className="h-10 w-10 shrink-0">
                  <AvatarFallback className="bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300 text-xs font-medium">
                    {getInitials(conv.clientName, conv.clientPhone)}
                  </AvatarFallback>
                </Avatar>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className={cn(
                      'font-medium text-sm truncate',
                      (conv.unreadCount || 0) > 0 && 'font-bold'
                    )}>
                      {conv.clientName || conv.clientPhone || 'عميل جديد'}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {(conv.unreadCount || 0) > 0 && (
                        <Badge
                          variant="default"
                          className="bg-emerald-500 text-white h-5 min-w-[20px] rounded-full flex items-center justify-center text-[11px] font-bold px-1.5"
                        >
                          {conv.unreadCount}
                        </Badge>
                      )}
                      <span className={cn(
                        'text-[11px] shrink-0',
                        (conv.unreadCount || 0) > 0 ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-muted-foreground'
                      )}>
                        {formatTime(conv.lastMessageAt)}
                      </span>
                    </div>
                  </div>
                  <p className={cn(
                    'text-xs truncate mt-0.5',
                    (conv.unreadCount || 0) > 0 ? 'text-foreground font-medium' : 'text-muted-foreground'
                  )}>
                    {conv.lastMessageDirection === 'outbound' && (
                      <span className="text-emerald-600 dark:text-emerald-400">← </span>
                    )}
                    {conv.lastMessage || '...'}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
