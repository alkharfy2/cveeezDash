'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import { useUser, useFirestore } from '@/firebase';
import { useRouter, useSearchParams } from 'next/navigation';
import { collection, query, orderBy, onSnapshot } from 'firebase/firestore';
import { Loader2, Sparkles, Settings2, Users, Clock, Plus, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ConversationList, type ConversationItem } from '@/components/whatsapp/conversation-list';
import { ChatPanel } from '@/components/whatsapp/chat-panel';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';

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

  // AI settings
  const [aiEnabled, setAiEnabled] = useState(false);
  const [autoSendEnabled, setAutoSendEnabled] = useState(false);
  const [distributionEnabled, setDistributionEnabled] = useState(false);
  const [distributionMode, setDistributionMode] = useState<'round_robin' | 'load_based'>('load_based');
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [customInstructions, setCustomInstructions] = useState('');

  // Follow-up settings
  const [followUpEnabled, setFollowUpEnabled] = useState(false);
  const [followUps, setFollowUps] = useState<Array<{ delayHours: number; message: string }>>([
    { delayHours: 72, message: '' },
    { delayHours: 96, message: '' },
  ]);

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

  // Keep ref in sync with selected conversation
  useEffect(() => {
    selectedConvRef.current = selectedConv?.id ?? null;
  }, [selectedConv?.id]);

  // Load AI settings
  useEffect(() => {
    if (userRole !== 'admin') return;
    fetch('/api/whatsapp/settings')
      .then((r) => r.json())
      .then((data) => {
        setAiEnabled(data.aiEnabled ?? false);
        setAutoSendEnabled(data.autoSendEnabled ?? false);
        setDistributionEnabled(data.distributionEnabled ?? false);
        setDistributionMode(data.distributionMode ?? 'load_based');
        setCustomInstructions(data.customInstructions ?? '');
        if (data.followUp) {
          setFollowUpEnabled(data.followUp.enabled ?? false);
          if (data.followUp.followUps?.length) setFollowUps(data.followUp.followUps);
        }
      })
      .catch(console.error);
  }, [userRole]);

  const toggleSetting = async (key: string, value: boolean | string) => {
    setSettingsLoading(true);
    const body = { [key]: value };
    try {
      await fetch('/api/whatsapp/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (key === 'aiEnabled') setAiEnabled(value as boolean);
      if (key === 'autoSendEnabled') setAutoSendEnabled(value as boolean);
      if (key === 'distributionEnabled') setDistributionEnabled(value as boolean);
      if (key === 'distributionMode') setDistributionMode(value as 'round_robin' | 'load_based');
    } catch (error) {
      console.error('Settings update error:', error);
    }
    setSettingsLoading(false);
  };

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
      {/* Header with AI settings (admin only) */}
      {userRole === 'admin' && (
        <div className="flex items-center justify-between px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 rounded-t-lg shrink-0">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-purple-500" />
            <span className="text-sm font-medium">واتساب CVeeez</span>
          </div>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" className="h-8 w-8">
                <Settings2 className="h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-80 max-h-[80vh] overflow-y-auto" align="end">
              <div className="space-y-4">
                <h4 className="font-medium text-sm">إعدادات الذكاء الاصطناعي</h4>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm">تفعيل AI</p>
                    <p className="text-xs text-muted-foreground">اقتراح ردود ذكية تلقائياً</p>
                  </div>
                  <Switch
                    checked={aiEnabled}
                    onCheckedChange={(v) => toggleSetting('aiEnabled', v)}
                    disabled={settingsLoading}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm">إرسال تلقائي</p>
                    <p className="text-xs text-muted-foreground">إرسال الردود عالية الثقة تلقائياً</p>
                  </div>
                  <Switch
                    checked={autoSendEnabled}
                    onCheckedChange={(v) => toggleSetting('autoSendEnabled', v)}
                    disabled={settingsLoading || !aiEnabled}
                  />
                </div>

                <div className="border-t pt-3">
                  <div className="flex items-center gap-2 mb-3">
                    <Users className="h-4 w-4 text-blue-500" />
                    <h4 className="font-medium text-sm">التوزيع الذكي</h4>
                  </div>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm">تفعيل التوزيع</p>
                      <p className="text-xs text-muted-foreground">توزيع المحادثات تلقائياً على المشرفين</p>
                    </div>
                    <Switch
                      checked={distributionEnabled}
                      onCheckedChange={(v) => toggleSetting('distributionEnabled', v)}
                      disabled={settingsLoading}
                    />
                  </div>
                  {distributionEnabled && (
                    <div className="mt-3">
                      <p className="text-sm mb-1">طريقة التوزيع</p>
                      <Select
                        value={distributionMode}
                        onValueChange={(v) => toggleSetting('distributionMode', v)}
                        disabled={settingsLoading}
                      >
                        <SelectTrigger className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="load_based">حسب الحمل (الأقل شغلاً)</SelectItem>
                          <SelectItem value="round_robin">بالتناوب</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>

                {/* Auto Follow-Up Settings */}
                <div className="border-t pt-3">
                  <div className="flex items-center gap-2 mb-3">
                    <Clock className="h-4 w-4 text-amber-500" />
                    <h4 className="font-medium text-sm">متابعة تلقائية (يفكر)</h4>
                  </div>
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <p className="text-sm">تفعيل المتابعة</p>
                      <p className="text-xs text-muted-foreground">إرسال رسائل تلقائية للعملاء في مرحلة "يفكر"</p>
                    </div>
                    <Switch
                      checked={followUpEnabled}
                      onCheckedChange={async (v) => {
                        setFollowUpEnabled(v);
                        setSettingsLoading(true);
                        try {
                          await fetch('/api/whatsapp/settings', {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ followUp: { enabled: v } }),
                          });
                        } catch (e) { console.error(e); }
                        setSettingsLoading(false);
                      }}
                      disabled={settingsLoading}
                    />
                  </div>
                  {followUpEnabled && (
                    <div className="space-y-3">
                      {followUps.map((fu, idx) => (
                        <div key={idx} className="border rounded-md p-2 space-y-2 bg-muted/30">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium">رسالة {idx + 1}</span>
                            {followUps.length > 1 && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6 text-red-500"
                                onClick={() => {
                                  const updated = followUps.filter((_, i) => i !== idx);
                                  setFollowUps(updated);
                                }}
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground shrink-0">بعد</span>
                            <Input
                              type="number"
                              min={1}
                              className="h-7 text-xs w-16"
                              value={fu.delayHours}
                              onChange={(e) => {
                                const updated = [...followUps];
                                updated[idx] = { ...fu, delayHours: Number(e.target.value) || 1 };
                                setFollowUps(updated);
                              }}
                            />
                            <span className="text-xs text-muted-foreground">ساعة</span>
                          </div>
                          <Textarea
                            className="text-xs min-h-[60px] resize-none"
                            placeholder="نص الرسالة..."
                            value={fu.message}
                            onChange={(e) => {
                              const updated = [...followUps];
                              updated[idx] = { ...fu, message: e.target.value };
                              setFollowUps(updated);
                            }}
                          />
                        </div>
                      ))}
                      {followUps.length < 5 && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="w-full h-7 text-xs"
                          onClick={() => setFollowUps([...followUps, { delayHours: 120, message: '' }])}
                        >
                          <Plus className="h-3 w-3 ml-1" /> إضافة رسالة
                        </Button>
                      )}
                      <Button
                        size="sm"
                        className="w-full h-8 text-xs"
                        disabled={settingsLoading}
                        onClick={async () => {
                          setSettingsLoading(true);
                          try {
                            await fetch('/api/whatsapp/settings', {
                              method: 'PATCH',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ followUp: { enabled: followUpEnabled, followUps } }),
                            });
                          } catch (e) {
                            console.error('Save follow-up settings error:', e);
                          }
                          setSettingsLoading(false);
                        }}
                      >
                        حفظ إعدادات المتابعة
                      </Button>
                    </div>
                  )}
                </div>

                {/* AI Custom Instructions / Memory */}
                <div className="border-t pt-3">
                  <div className="flex items-center gap-2 mb-3">
                    <Sparkles className="h-4 w-4 text-purple-500" />
                    <h4 className="font-medium text-sm">ذاكرة الـ AI</h4>
                  </div>
                  <p className="text-xs text-muted-foreground mb-2">
                    أضف معلومات ونعليمات إضافية للذكاء الاصطناعي (عروض، تفاصيل خدمات، سياسات...)
                  </p>
                  <Textarea
                    className="text-xs min-h-[120px] resize-none"
                    placeholder="مثال: حالياً بنقدم رصيد مجاني 100 جنيه لكل عميل جديد يسجل على الموقع..."
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                  />
                  <Button
                    size="sm"
                    className="w-full h-8 text-xs mt-2"
                    disabled={settingsLoading}
                    onClick={async () => {
                      setSettingsLoading(true);
                      try {
                        await fetch('/api/whatsapp/settings', {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ customInstructions }),
                        });
                      } catch (e) { console.error(e); }
                      setSettingsLoading(false);
                    }}
                  >
                    حفظ ذاكرة الـ AI
                  </Button>
                </div>
              </div>
            </PopoverContent>
          </Popover>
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
