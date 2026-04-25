'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import { useUser, useFirestore } from '@/firebase';
import { useRouter, useSearchParams } from 'next/navigation';
import { collection, query, orderBy, onSnapshot } from 'firebase/firestore';
import { Loader2, Sparkles, Settings2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ConversationList, type ConversationItem } from '@/components/whatsapp/conversation-list';
import { ChatPanel } from '@/components/whatsapp/chat-panel';
import { Button } from '@/components/ui/button';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';
import Link from 'next/link';

const ALLOWED_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];

export default function WhatsAppInboxPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const searchParams = useSearchParams();
  const firestore = useFirestore();
  const pendingConversationId = useRef(searchParams.get('conversation'));

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [salesConversations, setSalesConversations] = useState<ConversationItem[]>([]);
  const [convsLoading, setConvsLoading] = useState(true);
  const [salesConvsLoading, setSalesConvsLoading] = useState(true);
  const [selectedConv, setSelectedConv] = useState<ConversationItem | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileShowChat, setMobileShowChat] = useState(false);
  const [channelFilter, setChannelFilter] = useState<'all' | WhatsAppChannel>('all');
  const selectedConvRef = useRef<string | null>(null);
  const pendingNewConvRef = useRef<{ id: string; channel: WhatsAppChannel } | null>(null);

  const userRole = (user as { role?: string })?.role;
  const userId = (user as { uid?: string })?.uid || '';

  // Heartbeat: update lastSeenAt every 2 minutes so distribution knows who's online
  useEffect(() => {
    if (!userId || !ALLOWED_ROLES.includes(userRole || '')) return;

    const sendHeartbeat = () => {
      fetch('/api/whatsapp/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      }).catch(() => {});
    };

    sendHeartbeat(); // Send immediately on page load
    const interval = setInterval(sendHeartbeat, 2 * 60 * 1000); // Every 2 minutes
    return () => clearInterval(interval);
  }, [userId, userRole]);

  // Native push notifications (only on Capacitor mobile app)
  useEffect(() => {
    if (!userId || !ALLOWED_ROLES.includes(userRole || '')) return;
    import('@/lib/native/push').then(({ initPushNotifications }) => {
      initPushNotifications(userId).catch(() => {});
    }).catch(() => {});
  }, [userId, userRole]);

  // Keep ref in sync with selected conversation
  useEffect(() => {
    selectedConvRef.current = selectedConv?.id ?? null;
  }, [selectedConv?.id]);

  // Auth guard
  useEffect(() => {
    if (!userLoading && (!user || !ALLOWED_ROLES.includes(userRole || ''))) {
      router.push('/dashboard');
    }
  }, [user, userLoading, userRole, router]);

  // Real-time conversations listener (Cveeez)
  useEffect(() => {
    if (!firestore) return;

    const q = query(
      collection(firestore, 'whatsapp_conversations'),
      orderBy('lastMessageAt', 'desc')
    );

    const unsubscribe = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snapshot) => {
        const convs = snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
          channel: 'cveeez' as const,
        })) as ConversationItem[];
        setConversations(convs);
        setConvsLoading(false);

        // Auto-select conversation from URL query param (e.g., from follow-up page)
        if (pendingConversationId.current) {
          const target = convs.find((c) => c.id === pendingConversationId.current);
          if (target) {
            setSelectedConv(target);
            setMobileShowChat(true);
          }
          pendingConversationId.current = null;
          return;
        }

        // Update selected conversation data via ref (avoids stale closure)
        const currentId = selectedConvRef.current;
        if (currentId) {
          const updated = convs.find((c) => c.id === currentId);
          if (updated) setSelectedConv(updated);
        }

        // Auto-select new conversation created via NewConversationDialog
        if (pendingNewConvRef.current?.channel === 'cveeez') {
          const target = convs.find((c) => c.id === pendingNewConvRef.current!.id);
          if (target) {
            setSelectedConv(target);
            setMobileShowChat(true);
            selectedConvRef.current = target.id;
            pendingNewConvRef.current = null;
          }
        }
      },
      (error) => {
        console.error('Error listening to conversations:', error);
        setConvsLoading(false);
      }
    );

    return () => unsubscribe();
  }, [firestore]);

  // Real-time conversations listener (PromptMaster / Sales)
  useEffect(() => {
    if (!firestore) return;

    const q = query(
      collection(firestore, 'sales_whatsapp_conversations'),
      orderBy('lastMessageAt', 'desc')
    );

    const unsubscribe = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snapshot) => {
        const convs = snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
          channel: 'promptmaster' as const,
        })) as ConversationItem[];
        setSalesConversations(convs);
        setSalesConvsLoading(false);

        // Update selected conversation if it's a sales one
        const currentId = selectedConvRef.current;
        if (currentId) {
          const updated = convs.find((c) => c.id === currentId);
          if (updated) setSelectedConv(updated);
        }

        // Auto-select new conversation created via NewConversationDialog
        if (pendingNewConvRef.current?.channel === 'promptmaster') {
          const target = convs.find((c) => c.id === pendingNewConvRef.current!.id);
          if (target) {
            setSelectedConv(target);
            setMobileShowChat(true);
            selectedConvRef.current = target.id;
            pendingNewConvRef.current = null;
          }
        }
      },
      (error) => {
        console.error('Error listening to sales conversations:', error);
        setSalesConvsLoading(false);
      }
    );

    return () => unsubscribe();
  }, [firestore]);

  // Merge and sort conversations from both channels
  const allConversations = useMemo(() => {
    const merged = [...conversations, ...salesConversations];
    merged.sort((a, b) => (b.lastMessageAt?.seconds || 0) - (a.lastMessageAt?.seconds || 0));
    if (channelFilter !== 'all') {
      return merged.filter(c => c.channel === channelFilter);
    }
    return merged;
  }, [conversations, salesConversations, channelFilter]);

  const handleSelectConversation = (conv: ConversationItem) => {
    setSelectedConv(conv);
    setMobileShowChat(true);
  };

  const handleNewConversation = (conversationId: string, channel: WhatsAppChannel) => {
    // Switch filter to the target channel so it's visible
    setChannelFilter(channel);
    // Store pending selection — Firestore listener will auto-select when the doc appears
    pendingNewConvRef.current = { id: conversationId, channel };
    // Also try to select immediately if it already exists in the list
    const existing = [...conversations, ...salesConversations].find(
      (c) => c.id === conversationId && c.channel === channel
    );
    if (existing) {
      setSelectedConv(existing);
      setMobileShowChat(true);
      selectedConvRef.current = existing.id;
      pendingNewConvRef.current = null;
    }
  };

  const handleBack = () => {
    setMobileShowChat(false);
  };

  if (userLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (!user || !ALLOWED_ROLES.includes(userRole || '')) {
    return null;
  }

  return (
    <div className="flex flex-col h-[calc(100vh-8rem)] md:h-[calc(100vh-6rem)]">
      {/* Header with settings link (admin only) */}
      {userRole === 'admin' && (
        <div className="flex items-center justify-between px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 rounded-t-lg shrink-0">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-purple-500" />
            <span className="text-sm font-medium">واتساب CVeeez</span>
          </div>
          <Link href="/dashboard/whatsapp/settings">
            <Button variant="ghost" size="icon" className="h-8 w-8" title="الإعدادات">
              <Settings2 className="h-4 w-4" />
            </Button>
          </Link>
        </div>
      )}

      <div className="flex flex-1 min-h-0 rounded-b-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-950">
        {/* Conversation List — hidden on mobile when chat is open */}
      <div
        className={cn(
          'w-full md:w-[340px] lg:w-[380px] border-e border-slate-200 dark:border-slate-800 shrink-0',
          mobileShowChat ? 'hidden md:flex md:flex-col' : 'flex flex-col'
        )}
      >
        <ConversationList
          conversations={allConversations}
          loading={convsLoading && salesConvsLoading}
          selectedId={selectedConv?.id ?? null}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onSelect={handleSelectConversation}
          channelFilter={channelFilter}
          onChannelFilterChange={setChannelFilter}
          userId={userId}
          currentChannel={channelFilter !== 'all' ? channelFilter : 'cveeez'}
          onNewConversation={handleNewConversation}
        />
      </div>

      {/* Chat Panel — hidden on mobile when list is shown */}
      <div
        className={cn(
          'flex-1 min-w-0',
          !mobileShowChat ? 'hidden md:flex md:flex-col' : 'flex flex-col'
        )}
      >
        <ChatPanel
          conversation={selectedConv}
          userId={userId}
          onBack={handleBack}
          showBackButton={mobileShowChat}
          channel={selectedConv?.channel || 'cveeez'}
        />
      </div>
      </div>
    </div>
  );
}
