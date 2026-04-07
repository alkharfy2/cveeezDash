'use client';

import { useState, useEffect, useRef } from 'react';
import { useUser, useFirestore } from '@/firebase';
import { useRouter } from 'next/navigation';
import { collection, query, orderBy, onSnapshot } from 'firebase/firestore';
import { Loader2, Settings2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SalesConversationList, type SalesConversationItem } from '@/components/whatsapp-sales/sales-conversation-list';
import { SalesChatPanel } from '@/components/whatsapp-sales/sales-chat-panel';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

const ALLOWED_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];

export default function WhatsAppSalesPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const firestore = useFirestore();

  const [conversations, setConversations] = useState<SalesConversationItem[]>([]);
  const [convsLoading, setConvsLoading] = useState(true);
  const [selectedConv, setSelectedConv] = useState<SalesConversationItem | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileShowChat, setMobileShowChat] = useState(false);
  const selectedConvRef = useRef<string | null>(null);

  // AI settings
  const [aiEnabled, setAiEnabled] = useState(true);
  const [autoSendEnabled, setAutoSendEnabled] = useState(false);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [customInstructions, setCustomInstructions] = useState('');

  const userRole = (user as { role?: string })?.role;
  const userId = (user as { uid?: string })?.uid || '';

  // Auth check
  useEffect(() => {
    if (!userLoading && (!user || !ALLOWED_ROLES.includes(userRole || ''))) {
      router.push('/dashboard');
    }
  }, [user, userLoading, userRole, router]);

  // Load conversations from sales_whatsapp_conversations
  useEffect(() => {
    if (!firestore || !user) return;

    const q = query(
      collection(firestore, 'sales_whatsapp_conversations'),
      orderBy('lastMessageAt', 'desc')
    );

    const unsub = onSnapshot(q, (snap) => {
      const convs: SalesConversationItem[] = snap.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
      })) as SalesConversationItem[];
      setConversations(convs);
      setConvsLoading(false);

      // Update selected conversation data if it's still selected
      if (selectedConvRef.current) {
        const updated = convs.find(c => c.id === selectedConvRef.current);
        if (updated) setSelectedConv(updated);
      }
    });

    return () => unsub();
  }, [firestore, user]);

  // Load AI settings
  useEffect(() => {
    if (!firestore) return;

    const unsub = onSnapshot(
      collection(firestore, 'whatsapp_settings'),
      (snap) => {
        snap.docs.forEach(doc => {
          if (doc.id === 'ai_sales') {
            const data = doc.data();
            setAiEnabled(data.aiEnabled ?? true);
            setAutoSendEnabled(data.autoSendEnabled ?? false);
            setCustomInstructions(data.customInstructions || '');
          }
        });
      }
    );
    return () => unsub();
  }, [firestore]);

  const handleSelectConversation = (conv: SalesConversationItem) => {
    setSelectedConv(conv);
    selectedConvRef.current = conv.id;
    setMobileShowChat(true);
  };

  const handleSaveSettings = async () => {
    if (!firestore) return;
    setSettingsLoading(true);
    try {
      const { doc, setDoc } = await import('firebase/firestore');
      await setDoc(doc(firestore, 'whatsapp_settings', 'ai_sales'), {
        aiEnabled,
        autoSendEnabled,
        customInstructions,
        updatedAt: new Date(),
      }, { merge: true });
    } catch (err) {
      console.error('Error saving sales AI settings:', err);
    }
    setSettingsLoading(false);
  };

  if (userLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin text-emerald-500" />
      </div>
    );
  }

  const filteredConvs = conversations.filter(c => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      c.clientName?.toLowerCase().includes(q) ||
      c.clientPhone?.includes(q) ||
      c.lastMessage?.toLowerCase().includes(q)
    );
  });

  return (
    <div className="flex flex-col h-[calc(100vh-8rem)]">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-bold text-emerald-700 dark:text-emerald-400">
            🛒 واتساب المبيعات — PromptMaster
          </h1>
        </div>

        {/* Settings Popover */}
        {userRole === 'admin' && (
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm">
                <Settings2 className="h-4 w-4 ml-1" />
                إعدادات AI
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-80" align="end">
              <div className="space-y-4">
                <h3 className="font-semibold">إعدادات Claude AI</h3>

                <div className="flex items-center justify-between">
                  <span className="text-sm">تفعيل AI (Claude Haiku)</span>
                  <Switch checked={aiEnabled} onCheckedChange={setAiEnabled} />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-sm">إرسال تلقائي</span>
                  <Switch checked={autoSendEnabled} onCheckedChange={setAutoSendEnabled} />
                </div>

                <div>
                  <label className="text-sm font-medium">تعليمات إضافية</label>
                  <Textarea
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    placeholder="أضف تعليمات خاصة للـ AI..."
                    className="mt-1"
                    rows={3}
                  />
                </div>

                <Button
                  onClick={handleSaveSettings}
                  disabled={settingsLoading}
                  className="w-full bg-emerald-600 hover:bg-emerald-700"
                  size="sm"
                >
                  {settingsLoading ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>

      {/* Main content */}
      <div className="flex flex-1 border rounded-lg overflow-hidden bg-background min-h-0">
        {/* Conversation list */}
        <div className={cn(
          'w-full md:w-80 lg:w-96 border-l flex-shrink-0',
          mobileShowChat && 'hidden md:block'
        )}>
          <SalesConversationList
            conversations={filteredConvs}
            loading={convsLoading}
            selectedId={selectedConv?.id || null}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onSelect={handleSelectConversation}
          />
        </div>

        {/* Chat panel */}
        <div className={cn(
          'flex-1 min-w-0',
          !mobileShowChat && 'hidden md:flex'
        )}>
          {selectedConv ? (
            <SalesChatPanel
              conversation={selectedConv}
              userId={userId}
              userName={(user as { name?: string })?.name || 'مودريتور'}
              onBack={() => setMobileShowChat(false)}
            />
          ) : (
            <div className="flex-1 flex items-center justify-center text-muted-foreground h-full">
              <div className="text-center">
                <p className="text-lg">🛒 واتساب المبيعات</p>
                <p className="text-sm mt-1">اختار محادثة من القائمة</p>
                <p className="text-xs mt-2 text-emerald-600">PromptMaster — AI by Claude Haiku</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
