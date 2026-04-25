'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import data from '@emoji-mart/data';
import Picker from '@emoji-mart/react';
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
  CalendarClock,
  AlertCircle,
  FileText,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  UserSearch,
  X,
  BotOff,
  Bot,
  Paperclip,
  Play,
  Mic,
  MapPin,
  Video,
  Download,
  ChevronDown,
  Smile,
  Search,
  ChevronUp,
  Reply,
  Tag,
  ClipboardList,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Star,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { collection, query, where, orderBy, onSnapshot, getDocs } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import type { ConversationItem } from './conversation-list';
import { TemplateSendPicker } from './template-picker';
import { ClientInfoPanel } from './client-info-panel';
import { QuickReplies } from './quick-replies';
import { InternalNotes } from './internal-notes';
import { ListMessageBuilder } from './list-message-builder';
import { CtaUrlButton } from './cta-url-button';
import { TransferDialog } from './transfer-dialog';
import { VoiceRecorder } from './voice-recorder';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';
import { RegisterSaleDialog } from '@/components/whatsapp/register-sale-dialog';

interface MessageItem {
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
    reactionEmoji?: string;
    buttonReplyTitle?: string;
    replyToMessageId?: string;
    replyToPreview?: string;
    replyToDirection?: string;
    buttons?: string[];
  };
  status: string;
  sentBy?: string;
  timestamp: { seconds: number };
  metadata?: {
    profileName?: string;
    errorCode?: number;
    errorMessage?: string;
  };
}

interface ChatPanelProps {
  conversation: ConversationItem | null;
  userId: string;
  onBack: () => void;
  showBackButton: boolean;
  channel?: WhatsAppChannel;
}

interface AiSuggestion {
  reply: string;
  intent: string;
  confidence: number;
  suggestedAction?: string;
}

interface ExtractedInfo {
  name?: string;
  jobTitle?: string;
  education?: string;
  experience?: string;
  skills?: string;
  country?: string;
  email?: string;
  linkedIn?: string;
  requestedService?: string;
  language?: string;
  urgency?: string;
  summary: string;
}

const LEAD_STAGE_CONFIG: Record<string, { label: string; color: string; bgColor: string }> = {
  new: { label: 'جديد', color: 'text-blue-600 dark:text-blue-400', bgColor: 'bg-blue-100 dark:bg-blue-900/40' },
  in_conversation: { label: 'في محادثة', color: 'text-amber-600 dark:text-amber-400', bgColor: 'bg-amber-100 dark:bg-amber-900/40' },
  thinking: { label: 'يفكر', color: 'text-purple-600 dark:text-purple-400', bgColor: 'bg-purple-100 dark:bg-purple-900/40' },
  sold: { label: 'تم البيع', color: 'text-green-600 dark:text-green-400', bgColor: 'bg-green-100 dark:bg-green-900/40' },
  lost: { label: 'خسارة', color: 'text-red-600 dark:text-red-400', bgColor: 'bg-red-100 dark:bg-red-900/40' },
};

const LOST_REASONS = [
  'السعر مرتفع',
  'عدم الرد',
  'اختار منافس',
  'لم يعد مهتماً',
  'أخرى',
];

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
  return date.toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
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

function MessageContent({ msg }: { msg: MessageItem }) {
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
                      title="تحميل"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Download className="h-5 w-5" />
                    </a>
                    <button
                      className="bg-white/20 hover:bg-white/30 text-white rounded-full p-2 transition-colors"
                      onClick={() => setLightboxOpen(false)}
                      title="إغلاق"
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
          {msg.content.caption && (
            <p className="text-sm mt-1">{msg.content.caption}</p>
          )}
        </div>
      );
    case 'video':
      return (
        <div>
          {msg.content.mediaUrl ? (
            <div className="relative">
              <video
                src={msg.content.mediaUrl}
                controls
                className="rounded-md max-w-[280px]"
                preload="metadata"
              />
              <a
                href={msg.content.mediaUrl}
                download
                target="_blank"
                rel="noopener noreferrer"
                className="absolute top-2 left-2 bg-black/50 hover:bg-black/70 text-white rounded-full p-1.5 transition-colors"
                title="تحميل"
              >
                <Download className="h-3.5 w-3.5" />
              </a>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm opacity-70">
              <Video className="h-4 w-4" /> فيديو
            </div>
          )}
          {msg.content.caption && (
            <p className="text-sm mt-1">{msg.content.caption}</p>
          )}
        </div>
      );
    case 'audio':
      return (
        <div className="flex items-center gap-2 min-w-[200px]">
          {msg.content.mediaUrl ? (
            <div className="flex items-center gap-2 w-full">
              <audio src={msg.content.mediaUrl} controls className="w-full h-8" preload="metadata" />
              <a
                href={msg.content.mediaUrl}
                download
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 text-blue-500 hover:text-blue-600"
                title="تحميل"
              >
                <Download className="h-3.5 w-3.5" />
              </a>
            </div>
          ) : (
            <>
              <Mic className="h-4 w-4 shrink-0" />
              <span className="text-sm opacity-70">رسالة صوتية</span>
            </>
          )}
        </div>
      );
    case 'document':
      return (
        <div className="flex items-center gap-2 text-sm">
          <FileText className="h-4 w-4 shrink-0" />
          <span className="truncate">{msg.content.fileName || 'مستند'}</span>
          {msg.content.mediaUrl && (
            <a
              href={msg.content.mediaUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 text-blue-500 hover:text-blue-600"
              title="تحميل"
            >
              <Download className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      );
    case 'location':
      return (
        <div>
          <a
            href={`https://www.google.com/maps?q=${msg.content.latitude},${msg.content.longitude}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 text-sm text-blue-600 dark:text-blue-400 hover:underline"
          >
            <MapPin className="h-4 w-4 shrink-0" />
            <span>{msg.content.locationName || msg.content.address || 'موقع'}</span>
          </a>
        </div>
      );
    case 'sticker':
      return (
        <div>
          {msg.content.mediaUrl ? (
            <img src={msg.content.mediaUrl} alt="ملصق" className="max-w-[120px]" />
          ) : (
            <span className="text-sm opacity-70">ملصق</span>
          )}
        </div>
      );
    case 'template':
      return (
        <div className="text-sm">
          <Badge variant="outline" className="text-[10px] mb-1">قالب</Badge>
          <p className="font-medium text-xs opacity-70 mb-1">{msg.content.templateName}</p>
          {msg.content.mediaUrl && (
            <img src={msg.content.mediaUrl} alt="" className="max-w-[200px] rounded-lg mb-1" />
          )}
          {msg.content.text && (
            <p className="whitespace-pre-wrap break-words">{msg.content.text}</p>
          )}
          {!msg.content.text && !msg.content.mediaUrl && (
            <p>{msg.content.templateName || 'رسالة قالب'}</p>
          )}
          {msg.content.buttons && msg.content.buttons.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2 pt-2 border-t border-white/10">
              {msg.content.buttons.map((btn: string, i: number) => (
                <span key={i} className="px-3 py-1 rounded-full text-xs bg-white/10 border border-white/20">
                  {btn}
                </span>
              ))}
            </div>
          )}
        </div>
      );
    case 'reaction':
      return <p className="text-2xl">{msg.content.reactionEmoji || msg.content.text || '👍'}</p>;
    case 'interactive':
      return <p className="text-sm">🔘 {msg.content.buttonReplyTitle || msg.content.text || 'رد تفاعلي'}</p>;
    case 'button':
      return (
        <div className="text-sm">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-blue-500/20 border border-blue-400/30 text-blue-300">
            🔘 {msg.content.buttonReplyTitle || msg.content.text || 'رد سريع'}
          </span>
        </div>
      );
    case 'contacts':
      return <p className="text-sm opacity-70">📇 جهة اتصال</p>;
    default:
      return <p className="text-sm whitespace-pre-wrap break-words">{msg.content.text || '...'}</p>;
  }
}

export function ChatPanel({ conversation, userId, onBack, showBackButton, channel = 'cveeez' }: ChatPanelProps) {
  const firestore = useFirestore();
  const router = useRouter();
  const { toast } = useToast();
  const chConfig = CHANNELS[channel];
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesRef = useRef<MessageItem[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);

  // AI state
  const [aiSuggestion, setAiSuggestion] = useState<AiSuggestion | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [extractedInfo, setExtractedInfo] = useState<ExtractedInfo | null>(null);
  const [extractLoading, setExtractLoading] = useState(false);
  const [showExtracted, setShowExtracted] = useState(false);
  const [aiPaused, setAiPaused] = useState(false);
  const [pauseLoading, setPauseLoading] = useState(false);

  // Lead status state
  const [leadId, setLeadId] = useState<string | null>(null);
  const [leadStage, setLeadStage] = useState<string | null>(null);
  const [leadLoading, setLeadLoading] = useState(false);
  const [lostDialogOpen, setLostDialogOpen] = useState(false);
  const [lostReason, setLostReason] = useState('');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  // Search & Quote Reply state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MessageItem[]>([]);
  const [searchIndex, setSearchIndex] = useState(0);
  const [replyTo, setReplyTo] = useState<MessageItem | null>(null);

  // Starred replies state
  const [starredMessageIds, setStarredMessageIds] = useState<Set<string>>(new Set());

  // Schedule message state
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);
  const [scheduleDateTime, setScheduleDateTime] = useState('');
  const [scheduleSending, setScheduleSending] = useState(false);

  // Summary state
  const [conversationSummary, setConversationSummary] = useState<{
    summary: string;
    keyPoints: string[];
    clientMood: string;
    nextAction: string;
  } | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  // Translation state
  const [translations, setTranslations] = useState<Record<string, string>>({});

  // Linked task state
  const [linkedTaskId, setLinkedTaskId] = useState<string | null>(null);

  // Conversation QC state
  const [convQc, setConvQc] = useState<{
    score: number;
    responseTime: { passed: boolean; note: string };
    diagnosticQuestion: { passed: boolean; note: string };
    rightPackage: { passed: boolean; note: string };
    valueBeforePrice: { passed: boolean; note: string };
    downsell: { passed: boolean; note: string };
    followUp: { passed: boolean; note: string };
    summary: string;
  } | null>(null);
  const [convQcLoading, setConvQcLoading] = useState(false);
  const [convQcOpen, setConvQcOpen] = useState(false);

  // Delete conversation state
  const [deleteLoading, setDeleteLoading] = useState(false);

  // Transfer from AI state
  const [transferFromAiLoading, setTransferFromAiLoading] = useState(false);

  // Compute real service window status from serviceWindowExpiresAt
  const windowExpired = useMemo(() => {
    if (!conversation) return false;
    const expiresAt = conversation.serviceWindowExpiresAt;
    if (!expiresAt || !expiresAt.seconds) return true; // No expiry data = expired
    return Date.now() > expiresAt.seconds * 1000;
  }, [conversation]);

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
      osc.frequency.value = 800;
      osc.type = 'sine';
      gain.gain.value = 0.3;
      osc.start();
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
      osc.stop(ctx.currentTime + 0.3);
    } catch {
      // AudioContext not available
    }
  }, []);

  // Reset AI state and load existing suggestion when conversation changes
  useEffect(() => {
    setAiSuggestion(null);
    setConversationSummary(null);
    setTranslations({});
    setExtractedInfo(null);
    setShowExtracted(false);
    setAiPaused(conversation?.aiPaused ?? false);
    setLeadId(null);
    setLeadStage(null);

    // Auto-load pending AI suggestion from Firestore
    if (conversation?.id) {
      fetch(`${chConfig.aiSuggestionEndpoint}?conversationId=${conversation.id}`)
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

      // Load lead status for this conversation
      fetch(`${chConfig.leadStatusEndpoint}?conversationId=${conversation.id}`)
        .then((r) => r.json())
        .then((data) => {
          if (data.lead) {
            setLeadId(data.lead.id);
            setLeadStage(data.lead.stage);
          }
        })
        .catch(() => {});

      // Load starred message IDs
      fetch(`/api/whatsapp/starred-replies?channel=${channel}`)
        .then((r) => r.json())
        .then((data) => {
          if (data.replies) {
            setStarredMessageIds(new Set(data.replies.map((r: { messageId: string }) => r.messageId)));
          }
        })
        .catch(() => {});
    }
  }, [conversation?.id, channel]);

  // Real-time messages listener
  useEffect(() => {
    if (!firestore || !conversation) {
      setMessages([]);
      return;
    }

    setLoading(true);
    const q = query(
      collection(firestore, chConfig.messagesCollection),
      where('conversationId', '==', conversation.id),
      orderBy('timestamp', 'asc')
    );

    const unsubscribe = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snapshot) => {
        const msgs = snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        })) as MessageItem[];

        // Check if there's a new inbound message — reload AI suggestion
        const prevCount = messagesRef.current?.length ?? 0;
        const hasNewInbound = msgs.length > prevCount &&
          msgs[msgs.length - 1]?.direction === 'inbound';
        messagesRef.current = msgs;

        if (hasNewInbound && conversation) {
          // Play notification sound
          playNotificationSound();
          // Delay to give webhook time to generate AI suggestion
          setTimeout(() => {
            fetch(`${chConfig.aiSuggestionEndpoint}?conversationId=${conversation.id}`)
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
          }, 5000);
        }

        setMessages(msgs);
        setLoading(false);
      },
      (error) => {
        console.error('Error listening to messages:', error);
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [firestore, conversation?.id]);

  // Mark as read when conversation changes
  useEffect(() => {
    if (!conversation || conversation.unreadCount === 0) return;
    fetch(chConfig.conversationsEndpoint, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: conversation.id, action: 'markRead' }),
    }).catch(console.error);
  }, [conversation?.id]);

  // Auto-scroll to bottom
  const scrollToBottom = useCallback(() => {
    if (scrollRef.current) {
      const el = scrollRef.current.querySelector('[data-radix-scroll-area-viewport]');
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(scrollToBottom, 100);
    return () => clearTimeout(timer);
  }, [messages, scrollToBottom]);

  // Focus input when conversation changes
  useEffect(() => {
    if (conversation) inputRef.current?.focus();
  }, [conversation?.id]);

  // Look up linked task by phone number (only for channels with tasks enabled)
  useEffect(() => {
    setLinkedTaskId(null);
    if (!chConfig.enableTasks) return;
    if (!conversation?.clientPhone) return;
    const phone = conversation.clientPhone.replace(/[^0-9]/g, '');
    if (!phone) return;
    const variations: string[] = [phone, `+${phone}`];
    if (phone.startsWith('0')) variations.push(phone.substring(1));
    const stripped = phone.startsWith('0') ? phone.substring(1) : phone;
    if (!stripped.startsWith('20')) { variations.push(`20${stripped}`, `+20${stripped}`); }
    if (phone.length > 10) {
      const local = phone.substring(phone.length - 10);
      variations.push(local, `0${local}`);
    }
    const unique = [...new Set(variations)].slice(0, 10);
    const tasksRef = collection(firestore, 'tasks');
    const q = query(tasksRef, where('clientPhone', 'in', unique));
    getDocs(q).then((snap) => {
      if (!snap.empty) {
        setLinkedTaskId(snap.docs[0].id);
      } else {
        // Try clientWhatsapp field
        const q2 = query(tasksRef, where('clientWhatsapp', 'in', unique));
        getDocs(q2).then((snap2) => {
          if (!snap2.empty) setLinkedTaskId(snap2.docs[0].id);
        }).catch(() => {});
      }
    }).catch(() => {});
  }, [conversation?.clientPhone, firestore, chConfig.enableTasks]);

  // Click outside to close emoji picker
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (emojiPickerRef.current && !emojiPickerRef.current.contains(e.target as Node)) {
        setShowEmojiPicker(false);
      }
    };
    if (showEmojiPicker) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showEmojiPicker]);

  // Search: auto-scroll to active result
  useEffect(() => {
    if (searchResults.length > 0 && searchResults[searchIndex]) {
      const targetId = searchResults[searchIndex].id;
      const el = document.querySelector(`[data-msg-id="${CSS.escape(targetId)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [searchIndex, searchResults]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // Ctrl+K → toggle search
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setSearchOpen(prev => !prev);
        return;
      }
      // Ctrl+Shift+E → toggle emoji picker
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'E') {
        e.preventDefault();
        setShowEmojiPicker(prev => !prev);
        return;
      }
      // Esc → close panels
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setShowEmojiPicker(false);
        setReplyTo(null);
        setConversationSummary(null);
      }
    };
    document.addEventListener('keydown', handleGlobalKeyDown);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  // Create lead for this conversation (stage: new)
  const handleCreateLead = async () => {
    if (!conversation || leadLoading) return;
    setLeadLoading(true);
    try {
      const res = await fetch(chConfig.leadStatusEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: conversation.id,
          clientName: conversation.clientName || conversation.clientPhone,
          clientPhone: conversation.clientPhone,
        }),
      });
      const data = await res.json();
      if (data.lead) {
        setLeadId(data.lead.id);
        setLeadStage(data.lead.stage);
      }
    } catch (error) {
      console.error('Create lead error:', error);
    }
    setLeadLoading(false);
  };

  // Change lead stage
  const handleChangeLeadStage = async (newStage: string) => {
    if (!leadId || leadLoading) return;
    if (newStage === 'lost') {
      setLostDialogOpen(true);
      return;
    }
    setLeadLoading(true);
    try {
      const res = await fetch(chConfig.leadStatusEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leadId, stage: newStage }),
      });
      if (res.ok) {
        setLeadStage(newStage);
      }
    } catch (error) {
      console.error('Change lead stage error:', error);
    }
    setLeadLoading(false);
  };

  // Confirm lost with reason
  const handleConfirmLost = async () => {
    if (!leadId || leadLoading) return;
    setLeadLoading(true);
    try {
      const res = await fetch(chConfig.leadStatusEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leadId, stage: 'lost', lostReason: lostReason || 'غير محدد' }),
      });
      if (res.ok) {
        setLeadStage('lost');
      }
    } catch (error) {
      console.error('Confirm lost error:', error);
    }
    setLeadLoading(false);
    setLostDialogOpen(false);
    setLostReason('');
  };

  // Emoji select handler
  const handleEmojiSelect = (emoji: { native: string }) => {
    const input = inputRef.current;
    if (!input) return;
    const start = input.selectionStart || 0;
    const end = input.selectionEnd || 0;
    const newText = text.slice(0, start) + emoji.native + text.slice(end);
    setText(newText);
    setShowEmojiPicker(false);
    setTimeout(() => {
      input.focus();
      input.setSelectionRange(start + emoji.native.length, start + emoji.native.length);
    }, 0);
  };

  // Typing indicator
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const sendTyping = useCallback(async () => {
    if (!conversation || !messages.length) return;
    const lastInbound = [...messages].reverse().find(m => m.direction === 'inbound');
    if (!lastInbound) return;
    try {
      await fetch(chConfig.sendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: conversation.clientPhone.replace(/\+/g, ''),
          type: 'typing',
          content: { messageId: lastInbound.id },
          sentBy: userId,
        }),
      });
    } catch { /* silent — typing is best-effort */ }
  }, [conversation, messages, userId]);

  // Reaction handler
  const handleReaction = async (msg: MessageItem, emoji: string) => {
    if (!conversation) return;
    const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
    try {
      await fetch(chConfig.sendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: phoneDigits,
          type: 'reaction',
          content: { messageId: msg.id, emoji },
          sentBy: userId,
        }),
      });
    } catch (error) {
      console.error('Reaction error:', error);
    }
  };

  // Star/unstar a moderator reply for AI few-shot learning
  const handleStar = async (msg: MessageItem) => {
    if (!conversation) return;
    const isStarred = starredMessageIds.has(msg.id);

    try {
      if (isStarred) {
        await fetch(`/api/whatsapp/starred-replies?messageId=${encodeURIComponent(msg.id)}&channel=${channel}`, { method: 'DELETE' });
        setStarredMessageIds(prev => { const next = new Set(prev); next.delete(msg.id); return next; });
      } else {
        // Find the preceding inbound message (the client message this is a reply to)
        const msgIndex = messages.findIndex(m => m.id === msg.id);
        let clientMessage = '';
        for (let i = msgIndex + 1; i < messages.length; i++) {
          if (messages[i].direction === 'inbound' && messages[i].content.text) {
            clientMessage = messages[i].content.text!;
            break;
          }
        }
        // Messages are newest-first in state, so search backwards
        if (!clientMessage) {
          // Try searching forward (messages might be oldest-first)
          for (let i = msgIndex - 1; i >= 0; i--) {
            if (messages[i].direction === 'inbound' && messages[i].content.text) {
              clientMessage = messages[i].content.text!;
              break;
            }
          }
        }
        if (!clientMessage) clientMessage = '(رسالة العميل غير متوفرة)';

        await fetch('/api/whatsapp/starred-replies', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: msg.conversationId,
            messageId: msg.id,
            clientMessage,
            moderatorReply: msg.content.text,
            channel,
          }),
        });
        setStarredMessageIds(prev => new Set(prev).add(msg.id));
      }
    } catch (error) {
      console.error('Star error:', error);
    }
  };

  // Send message
  const handleSend = async (overrideText?: string) => {
    const trimmed = (overrideText || text).trim();
    if (!trimmed || !conversation || sending || windowExpired) return;

    setSending(true);
    const phoneDigits = conversation.clientPhone.replace(/\+/g, '');

    try {
      const res = await fetch(chConfig.sendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: phoneDigits,
          type: 'text',
          content: { text: trimmed },
          sentBy: userId,
          replyToMessageId: replyTo?.id || undefined,
        }),
      });

      if (res.ok) {
        setText('');
        setAiSuggestion(null);
        setReplyTo(null);
        if (inputRef.current) {
          inputRef.current.style.height = 'auto';
        }
        // Auto-move lead from "new" to "in_conversation" on moderator reply
        if (leadStage === 'new' && leadId) {
          setLeadStage('in_conversation');
        }
      }
    } catch (error) {
      console.error('Send error:', error);
    }
    setSending(false);
    // Re-focus after sending is done and textarea is re-enabled
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  // Schedule message for later
  const handleScheduleMessage = async () => {
    const trimmed = text.trim();
    if (!trimmed || !conversation || scheduleSending) return;
    if (!scheduleDateTime) {
      toast({ title: 'اختر وقت الإرسال', variant: 'destructive' });
      return;
    }
    setScheduleSending(true);
    try {
      const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
      const res = await fetch('/api/whatsapp/scheduled', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: conversation.id,
          to: phoneDigits,
          type: 'text',
          content: { text: trimmed },
          scheduledAt: new Date(scheduleDateTime).toISOString(),
          createdBy: userId,
        }),
      });
      if (res.ok) {
        toast({ title: 'تم جدولة الرسالة بنجاح' });
        setText('');
        setScheduleDialogOpen(false);
        setScheduleDateTime('');
      } else {
        const err = await res.json();
        toast({ title: err.error || 'فشل في الجدولة', variant: 'destructive' });
      }
    } catch (error) {
      console.error('Schedule error:', error);
      toast({ title: 'خطأ في الجدولة', variant: 'destructive' });
    }
    setScheduleSending(false);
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
      const res = await fetch(chConfig.aiEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'suggest-reply',
          conversationId: conversation.id,
          clientName: conversation.clientName,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setAiSuggestion(data.data);
      } else {
        console.error('AI suggest error response:', data);
        alert(`خطأ AI: ${data.error}\n${data.detail || ''}`);
      }
    } catch (error) {
      console.error('AI suggest error:', error);
    }
    setAiLoading(false);
  };

  // AI: Extract client info
  const handleExtractInfo = async () => {
    if (!conversation || extractLoading) return;
    setExtractLoading(true);
    try {
      const res = await fetch(chConfig.aiEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'extract',
          conversationId: conversation.id,
          clientName: conversation.clientName,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setExtractedInfo(data.data);
        setShowExtracted(true);
      }
    } catch (error) {
      console.error('AI extract error:', error);
    }
    setExtractLoading(false);
  };

  // AI: Summarize conversation
  const handleSummarize = async () => {
    if (!conversation || summaryLoading) return;
    setSummaryLoading(true);
    try {
      const res = await fetch(chConfig.aiEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'summarize',
          conversationId: conversation.id,
          clientName: conversation.clientName,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setConversationSummary(data.data);
      }
    } catch (error) {
      console.error('AI summarize error:', error);
    }
    setSummaryLoading(false);
  };

  // Delete conversation
  const handleDeleteConversation = async () => {
    if (!conversation || deleteLoading) return;
    if (!confirm('هل أنت متأكد من حذف هذه المحادثة وجميع رسائلها؟')) return;
    setDeleteLoading(true);
    try {
      const res = await fetch('/api/whatsapp/delete-conversation', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: conversation.id, channel }),
      });
      const data = await res.json();
      if (data.success) {
        toast({ title: `تم حذف المحادثة (${data.deletedMessages} رسالة)` });
        onBack();
      } else {
        toast({ variant: 'destructive', title: 'فشل الحذف', description: data.error });
      }
    } catch (error) {
      console.error('Delete conversation error:', error);
      toast({ variant: 'destructive', title: 'خطأ', description: 'فشل حذف المحادثة' });
    } finally {
      setDeleteLoading(false);
    }
  };

  // Transfer conversation from AI to moderator
  const handleTransferFromAi = async () => {
    if (!conversation || transferFromAiLoading) return;
    setTransferFromAiLoading(true);
    try {
      const res = await fetch(chConfig.conversationsEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: conversation.id,
          action: 'transferFromAi',
        }),
      });
      const data = await res.json();
      if (data.success) {
        toast({ title: data.newModerator ? `تم التحويل لـ ${data.newModerator.name}` : 'تم إلغاء تعيين AI' });
      } else {
        toast({ variant: 'destructive', title: 'خطأ', description: data.error });
      }
    } catch (error) {
      console.error('Transfer from AI error:', error);
      toast({ variant: 'destructive', title: 'خطأ', description: 'فشل التحويل من AI' });
    }
    setTransferFromAiLoading(false);
  };

  // AI: Translate message
  const handleTranslate = async (msgId: string, text: string) => {
    if (translations[msgId]) return; // already translated
    try {
      const res = await fetch(chConfig.aiEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'translate',
          conversationId: conversation?.id || '',
          text,
          targetLanguage: 'ar',
        }),
      });
      const data = await res.json();
      if (data.success) {
        setTranslations(prev => ({ ...prev, [msgId]: data.data.translatedText }));
      }
    } catch (error) {
      console.error('Translate error:', error);
    }
  };

  // Use AI suggestion
  const handleUseSuggestion = () => {
    if (aiSuggestion) {
      setText(aiSuggestion.reply);
      inputRef.current?.focus();
    }
  };

  // Send AI suggestion directly
  const handleSendSuggestion = () => {
    if (aiSuggestion) {
      handleSend(aiSuggestion.reply);
    }
  };

  // Toggle AI pause for this conversation
  const handleToggleAiPause = async () => {
    if (!conversation || pauseLoading) return;
    setPauseLoading(true);
    const newPaused = !aiPaused;
    try {
      await fetch(chConfig.conversationsEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: conversation.id,
          action: 'toggleAiPause',
          paused: newPaused,
        }),
      });
      setAiPaused(newPaused);
    } catch (error) {
      console.error('Toggle AI pause error:', error);
    }
    setPauseLoading(false);
  };

  // Send template message
  const handleSendTemplate = async (templateName: string, languageCode: string, components?: { type: string; parameters: { type: string; text: string }[] }[]) => {
    if (!conversation || sending) return;
    setSending(true);
    const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
    try {
      const res = await fetch(chConfig.sendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: phoneDigits,
          type: 'template',
          content: { templateName, languageCode, components },
          sentBy: userId,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        console.error('Template send error:', data.error);
      }
    } catch (error) {
      console.error('Template send error:', error);
    }
    setSending(false);
  };

  // Send interactive list
  const handleSendList = async (data: { header: string; body: string; footer: string; buttonText: string; sections: Array<{ title: string; rows: Array<{ id: string; title: string; description?: string }> }> }) => {
    if (!conversation || windowExpired) return;
    const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
    await fetch(chConfig.sendEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: phoneDigits,
        type: 'interactive_list',
        content: data,
        sentBy: userId,
      }),
    });
  };

  // Send CTA URL button
  const handleSendCtaUrl = async (data: { text: string; buttonText: string; url: string; header?: string; footer?: string }) => {
    if (!conversation || windowExpired) return;
    const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
    await fetch(chConfig.sendEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: phoneDigits,
        type: 'cta_url',
        content: data,
        sentBy: userId,
      }),
    });
  };

  // Send voice message
  const handleVoiceMessage = async (audioBlob: Blob) => {
    if (!conversation || sending || windowExpired) return;
    setSending(true);
    const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
    const formData = new FormData();
    formData.append('file', new File([audioBlob], 'voice.ogg', { type: audioBlob.type }));
    formData.append('to', phoneDigits);
    formData.append('mediaType', 'audio');
    formData.append('sentBy', userId);
    try {
      await fetch(chConfig.uploadEndpoint, { method: 'POST', body: formData });
    } catch (error) {
      console.error('Voice send error:', error);
    }
    setSending(false);
  };

  // Send image via URL
  const handleSendImage = async (imageUrl: string, caption?: string) => {
    if (!conversation || sending || windowExpired) return;
    setSending(true);
    const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
    try {
      await fetch(chConfig.sendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: phoneDigits,
          type: 'image',
          content: { imageUrl, caption },
          sentBy: userId,
        }),
      });
    } catch (error) {
      console.error('Image send error:', error);
    }
    setSending(false);
  };

  // Send document via URL
  const handleSendDocument = async (documentUrl: string, fileName: string, caption?: string) => {
    if (!conversation || sending || windowExpired) return;
    setSending(true);
    const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
    try {
      await fetch(chConfig.sendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: phoneDigits,
          type: 'document',
          content: { documentUrl, fileName, caption },
          sentBy: userId,
        }),
      });
    } catch (error) {
      console.error('Document send error:', error);
    }
    setSending(false);
  };

  // Upload and send file
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !conversation || sending || windowExpired) return;
    
    // Reset file input
    if (fileInputRef.current) fileInputRef.current.value = '';

    // Determine media type
    let mediaType: string;
    if (file.type.startsWith('image/')) mediaType = 'image';
    else if (file.type.startsWith('video/')) mediaType = 'video';
    else if (file.type.startsWith('audio/')) mediaType = 'audio';
    else mediaType = 'document';

    // Size limit: 16MB for WhatsApp media
    if (file.size > 16 * 1024 * 1024) {
      alert('حجم الملف أكبر من 16 ميجابايت — الحد الأقصى لواتساب');
      return;
    }

    setSending(true);
    const phoneDigits = conversation.clientPhone.replace(/\+/g, '');

    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('to', phoneDigits);
      formData.append('mediaType', mediaType);
      formData.append('sentBy', userId);

      const res = await fetch(chConfig.uploadEndpoint, {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const data = await res.json();
        console.error('File upload error:', data.error);
        alert(`خطأ في إرسال الملف: ${data.error}`);
      }
    } catch (error) {
      console.error('File upload error:', error);
    }
    setSending(false);
  };

  // Empty state
  if (!conversation) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground bg-slate-50/50 dark:bg-slate-900/50">
        <div className="bg-emerald-100 dark:bg-emerald-900/30 rounded-full p-6 mb-4">
          <Send className="h-10 w-10 text-emerald-600 dark:text-emerald-400" />
        </div>
        <h3 className="text-lg font-medium text-foreground mb-1">واتساب CVeeez</h3>
        <p className="text-sm">اختر محادثة للبدء</p>
      </div>
    );
  }

  // Group messages by date
  const groupedMessages: { date: string; messages: MessageItem[] }[] = [];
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
      <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shrink-0 space-y-1.5">
        {/* Row 1: Back + Avatar + Name + Lead */}
        <div className="flex items-center gap-2">
          {showBackButton && (
            <Button variant="ghost" size="icon" className="shrink-0 h-8 w-8" onClick={onBack}>
              <ArrowRight className="h-4 w-4" />
            </Button>
          )}
          <Avatar className="h-9 w-9 shrink-0">
            <AvatarFallback className={cn(
              'text-xs',
              channel === 'promptmaster'
                ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300'
                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
            )}>
              {conversation.clientName
                ? conversation.clientName.slice(0, 2).toUpperCase()
                : conversation.clientPhone.slice(-2)}
            </AvatarFallback>
          </Avatar>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="font-medium text-sm truncate">
                {conversation.clientName || conversation.clientPhone}
              </h3>
              {channel !== 'cveeez' && (
                <span className={cn('px-1.5 py-0 rounded text-[9px] font-medium shrink-0', chConfig.badgeClass)}>
                  {chConfig.label}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Phone className="h-3 w-3 shrink-0" />
              <span dir="ltr" className="truncate">{conversation.clientPhone}</span>
            </div>
          </div>
          {/* Lead Stage Dropdown */}
          <div className="shrink-0">
            {leadStage ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className={cn(
                      'h-7 text-xs gap-1 border',
                      LEAD_STAGE_CONFIG[leadStage]?.bgColor,
                      LEAD_STAGE_CONFIG[leadStage]?.color
                    )}
                    disabled={leadLoading}
                  >
                    {leadLoading ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <>
                        {LEAD_STAGE_CONFIG[leadStage]?.label || leadStage}
                        <ChevronDown className="h-3 w-3" />
                      </>
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {Object.entries(LEAD_STAGE_CONFIG).map(([key, config]) => (
                    <DropdownMenuItem
                      key={key}
                      onClick={() => handleChangeLeadStage(key)}
                      className={cn(
                        'text-xs',
                        key === leadStage && 'font-bold',
                        config.color
                      )}
                      disabled={key === leadStage}
                    >
                      {config.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20"
                onClick={handleCreateLead}
                disabled={leadLoading}
              >
                {leadLoading ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  '+ عميل محتمل'
                )}
              </Button>
            )}
          </div>
        </div>
        {/* Row 2: Service badge + Action buttons */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            {!windowExpired ? (
              <Badge variant="outline" className="text-[10px] h-4 bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800">
                نافذة مفتوحة
              </Badge>
            ) : (
              <Badge variant="outline" className="text-[10px] h-4 bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400 border-red-200 dark:border-red-800">
                النافذة مغلقة
              </Badge>
            )}
            {conversation.feedbackRating && (
              <Badge variant="outline" className={`text-[10px] h-4 ${
                conversation.feedbackRating >= 5 ? 'bg-green-50 text-green-600 dark:bg-green-900/20 dark:text-green-400 border-green-200 dark:border-green-800' :
                conversation.feedbackRating >= 3 ? 'bg-amber-50 text-amber-600 dark:bg-amber-900/20 dark:text-amber-400 border-amber-200 dark:border-amber-800' :
                'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400 border-red-200 dark:border-red-800'
              }`}>
                {conversation.feedbackRating >= 5 ? '⭐ ممتاز' : conversation.feedbackRating >= 3 ? '👍 جيد' : '👎 ضعيف'}
              </Badge>
            )}
            {conversation.clientClassification && conversation.clientClassification !== 'unclassified' && (
              <Badge variant="outline" className={`text-[10px] h-4 ${
                conversation.clientClassification === 'hot' ? 'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400 border-red-200 dark:border-red-800' :
                conversation.clientClassification === 'warm' ? 'bg-yellow-50 text-yellow-600 dark:bg-yellow-900/20 dark:text-yellow-400 border-yellow-200 dark:border-yellow-800' :
                conversation.clientClassification === 'cold' ? 'bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border-slate-200 dark:border-slate-800' :
                'bg-purple-50 text-purple-600 dark:bg-purple-900/20 dark:text-purple-400 border-purple-200 dark:border-purple-800'
              }`} title={conversation.classificationReason || ''}>
                {conversation.clientClassification === 'hot' ? '🔥 ساخن' : conversation.clientClassification === 'warm' ? '🟡 دافئ' : conversation.clientClassification === 'cold' ? '🔵 بارد' : '⚡ عاجل'}
              </Badge>
            )}
            {chConfig.enableTasks && linkedTaskId && (
              <Button
                variant="outline"
                size="sm"
                className="h-4 px-2 text-[10px] gap-1 text-violet-600 dark:text-violet-400 border-violet-200 dark:border-violet-800 bg-violet-50 dark:bg-violet-900/20"
                onClick={() => router.push(`/dashboard/tasks/${linkedTaskId}`)}
              >
                <ClipboardList className="h-3 w-3" />
                المهمة
              </Button>
            )}
            {/* Conversation QC Badge */}
            {convQc && (
              <Button
                variant="outline"
                size="sm"
                className={`h-4 px-2 text-[10px] gap-1 cursor-pointer ${
                  convQc.score >= 5 ? 'text-green-600 dark:text-green-400 border-green-200 dark:border-green-800 bg-green-50 dark:bg-green-900/20' :
                  convQc.score >= 3 ? 'text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20' :
                  'text-red-600 dark:text-red-400 border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20'
                }`}
                onClick={() => setConvQcOpen(true)}
              >
                <ShieldCheck className="h-3 w-3" />
                QC {convQc.score}/6
              </Button>
            )}
            {/* Conversation QC Trigger Button */}
            <Button
              variant="outline"
              size="sm"
              className="h-4 px-2 text-[10px] gap-1 text-indigo-600 dark:text-indigo-400 border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-900/20"
              disabled={convQcLoading || messages.length < 2}
              onClick={async () => {
                setConvQcLoading(true);
                try {
                  const textMsgs = messages
                    .filter(m => m.content?.text && m.type === 'text')
                    .map(m => ({
                      direction: m.direction,
                      text: m.content.text!,
                      timestamp: new Date(m.timestamp.seconds * 1000).toISOString(),
                    }));
                  const res = await fetch('/api/conversation-qc', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      messages: textMsgs,
                      moderatorName: conversation?.assignedModeratorName || 'غير محدد',
                      channel,
                    }),
                  });
                  const data = await res.json();
                  if (data.result) {
                    setConvQc(data.result);
                    setConvQcOpen(true);
                  } else {
                    toast({ variant: 'destructive', title: 'خطأ', description: data.error || 'فشل تحليل المحادثة' });
                  }
                } catch {
                  toast({ variant: 'destructive', title: 'خطأ', description: 'فشل الاتصال بخدمة التحليل' });
                } finally {
                  setConvQcLoading(false);
                }
              }}
            >
              {convQcLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
              {convQcLoading ? 'جاري التحليل...' : 'تقييم المحادثة'}
            </Button>
          </div>
          <div className="flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                'h-7 w-7',
                aiPaused
                  ? 'text-orange-500 dark:text-orange-400 bg-orange-50 dark:bg-orange-900/20'
                  : 'text-emerald-600 dark:text-emerald-400'
              )}
              onClick={handleToggleAiPause}
              disabled={pauseLoading}
              title={aiPaused ? 'تشغيل AI لهذه المحادثة' : 'إيقاف AI لهذه المحادثة'}
            >
              {pauseLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : aiPaused ? (
                <BotOff className="h-3.5 w-3.5" />
              ) : (
                <Bot className="h-3.5 w-3.5" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={handleExtractInfo}
              disabled={extractLoading}
              title="استخراج بيانات العميل"
            >
              {extractLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserSearch className="h-3.5 w-3.5" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-purple-600 dark:text-purple-400"
              onClick={handleAiSuggest}
              disabled={aiLoading}
              title="اقتراح رد ذكي"
            >
              {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-indigo-500"
              onClick={handleSummarize}
              disabled={summaryLoading || !messages.length}
              title="ملخص المحادثة"
            >
              {summaryLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
            </Button>
            <ClientInfoPanel conversationId={conversation.id} channel={channel} />
            <InternalNotes conversationId={conversation.id} userId={userId} channel={channel} />
            <TransferDialog
              conversationId={conversation.id}
              currentModeratorId={conversation.assignedModeratorId}
              channel={channel}
            />
            {chConfig.enableRegisterSale && (
              <RegisterSaleDialog
                clientName={conversation.clientName || 'غير معروف'}
                clientPhone={conversation.clientPhone || ''}
                conversationId={conversation.id}
                userId={userId}
                userName={conversation.assignedModeratorName || 'مشرف'}
                policySentAt={conversation.policySentAt}
              />
            )}
            {/* Transfer from AI button — only visible when conversation is AI-assigned */}
            {conversation.assignedToAi && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-violet-600 dark:text-violet-400 bg-violet-50 dark:bg-violet-900/20 hover:bg-violet-100 dark:hover:bg-violet-900/40"
                onClick={handleTransferFromAi}
                disabled={transferFromAiLoading}
                title="نقل المحادثة من AI لمودريتور"
              >
                {transferFromAiLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <span className="text-xs">🙋</span>
                )}
              </Button>
            )}
            {/* Tag Popover */}
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="ghost" size="icon" className="h-7 w-7" title="تاغات">
                  <Tag className="h-3.5 w-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-48 p-2">
                <p className="text-xs font-medium mb-2">تصنيف المحادثة</p>
                {[
                  { id: 'vip', label: '⭐ VIP' },
                  { id: 'urgent', label: '🔥 عاجل' },
                  { id: 'sales', label: '💰 مبيعات' },
                  { id: 'support', label: '🛟 دعم' },
                  { id: 'inquiry', label: '❓ استفسار' },
                  { id: 'purchased', label: '💳 اشترى' },
                  { id: 'completed', label: '✅ مكتملة' },
                  { id: 'bad_client', label: '❌ عميل خاطئ' },
                ].map(tag => (
                  <button
                    key={tag.id}
                    onClick={async () => {
                      const current = conversation?.tags || [];
                      const next = current.includes(tag.id) ? current.filter((t: string) => t !== tag.id) : [...current, tag.id];
                      const res = await fetch(chConfig.conversationsEndpoint, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ conversationId: conversation?.id, action: 'updateTags', tags: next }),
                      });
                      const result = await res.json();
                      if (result.feedbackSent) {
                        toast({ title: 'تم إرسال طلب تقييم للعميل ⭐' });
                      } else if (result.feedbackReason === 'already_sent') {
                        toast({ title: 'طلب التقييم تم إرساله مسبقاً ✅', description: 'شيل تاغ مكتملة وارجعه لو عايز تبعت تاني' });
                      } else if (result.feedbackReason === 'error') {
                        toast({ title: 'فشل إرسال طلب التقييم ⚠️', variant: 'destructive' });
                      }
                      if (result.capiEvent === 'Lead' && result.capiSent === true) {
                        toast({ title: 'تم إرسال Lead event لفيسبوك 💳' });
                      } else if (result.capiEvent === 'Purchase' && result.capiSent === true) {
                        toast({ title: 'تم إرسال Purchase event كامل لفيسبوك ✅' });
                      } else if (result.capiSent === false) {
                        toast({ title: 'تم حفظ الـ tag — لكن إرسال فيسبوك فشل', variant: 'destructive' });
                      }
                    }}
                    className={cn('w-full text-left text-xs px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2',
                      conversation?.tags?.includes(tag.id) && 'bg-slate-100 dark:bg-slate-800 font-medium'
                    )}
                  >
                    {tag.label}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
            {/* Status Selector */}
            <Select
              value={conversation?.status || 'active'}
              onValueChange={async (val) => {
                await fetch(chConfig.conversationsEndpoint, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ conversationId: conversation?.id, action: 'updateStatus', status: val }),
                });
              }}
            >
              <SelectTrigger className="h-7 w-auto text-[10px] border-none shadow-none gap-1 px-2">
                <span className={cn(
                  'w-2 h-2 rounded-full',
                  conversation?.status === 'active' ? 'bg-green-500' :
                  conversation?.status === 'waiting' ? 'bg-amber-500' : 'bg-slate-400'
                )} />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active"><span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-green-500" /> مفتوحة</span></SelectItem>
                <SelectItem value="waiting"><span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-500" /> في انتظار</span></SelectItem>
                <SelectItem value="resolved"><span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-slate-400" /> محلولة</span></SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20"
              onClick={handleDeleteConversation}
              disabled={deleteLoading}
              title="حذف المحادثة"
            >
              {deleteLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => setSearchOpen(!searchOpen)}
              title="بحث في الرسائل"
            >
              <Search className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>

      {/* AI Suggestion Bar */}
      {aiSuggestion && (
        <div className="flex items-start gap-2 px-3 py-2 border-b border-purple-200 dark:border-purple-800/50 bg-purple-50 dark:bg-purple-900/20 shrink-0">
          <Sparkles className="h-4 w-4 text-purple-500 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-purple-900 dark:text-purple-100 leading-relaxed">{aiSuggestion.reply}</p>
            <div className="flex items-center gap-2 mt-1">
              <Badge variant="outline" className="text-[10px] h-4">
                {aiSuggestion.intent === 'greeting' ? 'تحية' :
                 aiSuggestion.intent === 'inquiry' ? 'استفسار' :
                 aiSuggestion.intent === 'pricing' ? 'أسعار' :
                 aiSuggestion.intent === 'service_request' ? 'طلب خدمة' :
                 aiSuggestion.intent === 'complaint' ? 'شكوى' :
                 aiSuggestion.intent}
              </Badge>
              <span className="text-[10px] text-muted-foreground">
                ثقة: {Math.round(aiSuggestion.confidence * 100)}%
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={handleUseSuggestion}>
              تعديل
            </Button>
            <Button size="sm" className="h-7 text-xs bg-purple-600 hover:bg-purple-700" onClick={handleSendSuggestion}>
              إرسال
            </Button>
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setAiSuggestion(null)}>
              <X className="h-3 w-3" />
            </Button>
          </div>
        </div>
      )}

      {/* Extracted Info Panel */}
      {showExtracted && extractedInfo && (
        <div className="border-b border-blue-200 dark:border-blue-800/50 bg-blue-50 dark:bg-blue-900/20 shrink-0 px-3 py-2">
          <div className="flex items-center justify-between mb-1.5">
            <div className="flex items-center gap-1.5">
              <UserSearch className="h-4 w-4 text-blue-500" />
              <span className="text-xs font-medium text-blue-900 dark:text-blue-100">بيانات مستخرجة</span>
            </div>
            <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setShowExtracted(false)}>
              <X className="h-3 w-3" />
            </Button>
          </div>
          <p className="text-sm text-blue-800 dark:text-blue-200 mb-1.5">{extractedInfo.summary}</p>
          <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[11px]">
            {extractedInfo.name && <span><b>الاسم:</b> {extractedInfo.name}</span>}
            {extractedInfo.jobTitle && <span><b>المسمى:</b> {extractedInfo.jobTitle}</span>}
            {extractedInfo.requestedService && extractedInfo.requestedService !== 'غير محدد' && <span><b>الخدمة:</b> {extractedInfo.requestedService}</span>}
            {extractedInfo.experience && <span><b>الخبرة:</b> {extractedInfo.experience}</span>}
            {extractedInfo.education && <span><b>التعليم:</b> {extractedInfo.education}</span>}
            {extractedInfo.skills && <span><b>المهارات:</b> {extractedInfo.skills}</span>}
            {extractedInfo.country && <span><b>الدولة:</b> {extractedInfo.country}</span>}
            {extractedInfo.email && <span><b>الإيميل:</b> {extractedInfo.email}</span>}
            {extractedInfo.language && extractedInfo.language !== 'غير محدد' && <span><b>لغة الـ CV:</b> {extractedInfo.language}</span>}
            {extractedInfo.urgency && extractedInfo.urgency !== 'عادي' && <span className="text-red-600"><b>استعجال:</b> {extractedInfo.urgency}</span>}
          </div>
        </div>
      )}

      {/* Conversation Summary Panel */}
      {conversationSummary && (
        <div className="mx-3 my-2 p-3 bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-lg text-sm animate-in fade-in slide-in-from-top-2 shrink-0">
          <div className="flex items-center justify-between mb-2">
            <span className="font-medium text-indigo-700 dark:text-indigo-300 text-xs">📋 ملخص المحادثة</span>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-[10px]">
                {conversationSummary.clientMood === 'إيجابي' ? '😊' : conversationSummary.clientMood === 'سلبي' ? '😠' : conversationSummary.clientMood === 'مستعجل' ? '⚡' : '😐'} {conversationSummary.clientMood}
              </Badge>
              <button onClick={() => setConversationSummary(null)} className="text-muted-foreground hover:text-foreground">
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>
          <p className="text-xs text-slate-700 dark:text-slate-300 mb-2">{conversationSummary.summary}</p>
          <ul className="space-y-0.5 mb-2">
            {conversationSummary.keyPoints.map((point, i) => (
              <li key={i} className="text-[11px] text-slate-600 dark:text-slate-400 flex gap-1">
                <span className="text-indigo-500">•</span> {point}
              </li>
            ))}
          </ul>
          <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-medium">
            ⚡ الإجراء القادم: {conversationSummary.nextAction}
          </div>
        </div>
      )}

      {/* Message Search Bar */}
      {searchOpen && (
        <div className="flex items-center gap-2 px-3 py-2 border-b bg-slate-50 dark:bg-slate-900 shrink-0 animate-in slide-in-from-top-2">
          <Search className="h-4 w-4 text-muted-foreground shrink-0" />
          <input
            type="text"
            placeholder="بحث في الرسائل..."
            value={searchQuery}
            onChange={(e) => {
              const q = e.target.value;
              setSearchQuery(q);
              if (!q.trim()) {
                setSearchResults([]);
                setSearchIndex(0);
                return;
              }
              const lower = q.toLowerCase();
              const results = messages.filter(m =>
                m.content.text?.toLowerCase().includes(lower) ||
                m.content.caption?.toLowerCase().includes(lower) ||
                m.content.fileName?.toLowerCase().includes(lower)
              );
              setSearchResults(results);
              setSearchIndex(0);
            }}
            autoFocus
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {searchQuery && (
            <span className="text-[10px] text-muted-foreground whitespace-nowrap">
              {searchResults.length > 0 ? `${searchIndex + 1}/${searchResults.length}` : '0 نتائج'}
            </span>
          )}
          <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0"
            disabled={searchResults.length === 0}
            onClick={() => setSearchIndex(Math.max(0, searchIndex - 1))}>
            <ChevronUp className="h-3 w-3" />
          </Button>
          <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0"
            disabled={searchResults.length === 0}
            onClick={() => setSearchIndex(Math.min(searchResults.length - 1, searchIndex + 1))}>
            <ChevronDown className="h-3 w-3" />
          </Button>
          <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0"
            onClick={() => { setSearchOpen(false); setSearchQuery(''); setSearchResults([]); setSearchIndex(0); }}>
            <X className="h-3 w-3" />
          </Button>
        </div>
      )}

      {/* Messages */}
      <ScrollArea ref={scrollRef} className="flex-1 bg-[#efeae2] dark:bg-slate-900/80">
        {loading ? (
          <div className="p-4 space-y-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className={cn('flex', i % 2 === 0 ? 'justify-start' : 'justify-end')}>
                <Skeleton className="h-12 w-48 rounded-lg" />
              </div>
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex items-center justify-center h-full text-muted-foreground text-sm py-20">
            لا توجد رسائل
          </div>
        ) : (
          <div className="p-3 space-y-1 overflow-x-hidden">
            {groupedMessages.map((group) => (
              <div key={group.date}>
                {/* Date separator */}
                <div className="flex justify-center my-3">
                  <span className="text-[11px] bg-white/80 dark:bg-slate-800/80 text-muted-foreground px-3 py-1 rounded-md shadow-sm">
                    {group.date}
                  </span>
                </div>
                {/* Messages */}
                {group.messages.map((msg, msgIdx) => {
                  const showAvatar = msg.direction === 'inbound' && (
                    msgIdx === 0 ||
                    group.messages[msgIdx - 1]?.direction !== 'inbound'
                  );
                  return (
                    <div
                      key={msg.id}
                      data-msg-id={msg.id}
                      className={cn(
                        'flex mb-1 items-end gap-1.5 group/msg relative',
                        msg.direction === 'inbound' ? 'justify-start' : 'justify-end'
                      )}
                    >
                      {msg.direction === 'inbound' && (
                        <div className="shrink-0 w-7 mb-0.5">
                          {showAvatar ? (
                            <Avatar className="h-7 w-7">
                              <AvatarFallback className="bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-[10px]">
                                {conversation.clientName
                                  ? conversation.clientName.slice(0, 2).toUpperCase()
                                  : conversation.clientPhone.slice(-2)}
                              </AvatarFallback>
                            </Avatar>
                          ) : null}
                        </div>
                      )}
                      <div
                        className={cn(
                          'rounded-lg px-3 py-1.5 shadow-sm max-w-[70%] break-words overflow-hidden',
                          msg.direction === 'outbound'
                            ? (msg.sentBy === 'ai-auto-reply' || msg.sentBy === 'ai-hybrid-reply')
                              ? 'bg-violet-100 dark:bg-violet-900/40 text-violet-950 dark:text-violet-50 border border-violet-300 dark:border-violet-700'
                              : msg.sentBy === 'escalation-system'
                                ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-950 dark:text-amber-50 border border-amber-300 dark:border-amber-700'
                                : channel === 'promptmaster'
                                  ? 'bg-[#ffe4c9] dark:bg-orange-900/40 text-slate-900 dark:text-slate-100'
                                  : 'bg-[#d9fdd3] dark:bg-emerald-900/40 text-slate-900 dark:text-slate-100'
                            : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100',
                          searchResults.some(r => r.id === msg.id) && 'ring-2 ring-amber-400/50',
                          searchResults[searchIndex]?.id === msg.id && 'ring-2 ring-amber-500 bg-amber-50/30 dark:bg-amber-900/20',
                        )}
                        style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}
                      >
                        {/* AI message badge */}
                        {msg.direction === 'outbound' && (msg.sentBy === 'ai-auto-reply' || msg.sentBy === 'ai-hybrid-reply') && (
                          <div className="flex items-center gap-1 mb-0.5 text-[10px] text-violet-600 dark:text-violet-400 font-medium">
                            <Bot className="w-3 h-3" />
                            <span>{msg.sentBy === 'ai-hybrid-reply' ? 'رد AI هجين' : 'رد AI تلقائي'}</span>
                          </div>
                        )}
                        {/* System message badge */}
                        {msg.direction === 'outbound' && msg.sentBy === 'escalation-system' && (
                          <div className="flex items-center gap-1 mb-0.5 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                            <span>🔄 رسالة نظام</span>
                          </div>
                        )}
                        {msg.direction === 'inbound' && msg.metadata?.profileName && (
                          <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400 mb-0.5">
                            {msg.metadata.profileName}
                          </p>
                        )}
                        {msg.content.replyToMessageId && (
                          <div
                            className="bg-black/5 dark:bg-white/5 rounded px-2 py-1 mb-1 border-r-2 border-emerald-500 text-[11px] cursor-pointer hover:bg-black/10"
                            onClick={() => {
                              const el = document.querySelector(`[data-msg-id="${msg.content.replyToMessageId}"]`);
                              el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            }}
                          >
                            <span className="font-medium text-emerald-600 dark:text-emerald-400">
                              {msg.content.replyToDirection === 'inbound' ? conversation.clientName : 'أنت'}
                            </span>
                            <p className="truncate text-muted-foreground">{msg.content.replyToPreview || '...'}</p>
                          </div>
                        )}
                        <MessageContent msg={msg} />
                        {/* Translate button for inbound messages with non-Arabic text */}
                        {msg.direction === 'inbound' && msg.content.text && /[a-zA-Z]{3,}/.test(msg.content.text) && !translations[msg.id] && (
                          <button
                            onClick={() => handleTranslate(msg.id, msg.content.text!)}
                            className="text-[9px] text-blue-500 hover:text-blue-700 mt-0.5"
                          >
                            🌍 ترجم
                          </button>
                        )}
                        {translations[msg.id] && (
                          <p className="text-[10px] text-blue-600 dark:text-blue-400 mt-1 border-t border-blue-100 dark:border-blue-800 pt-1 italic">
                            {translations[msg.id]}
                          </p>
                        )}
                        <div className="flex items-center justify-end gap-1 mt-0.5">
                          <span className="text-[10px] text-slate-500 dark:text-slate-400">
                            {formatMessageTime(msg.timestamp)}
                          </span>
                          {starredMessageIds.has(msg.id) && <Star className="h-2.5 w-2.5 fill-amber-500 text-amber-500" />}
                          {msg.direction === 'outbound' && <StatusIcon status={msg.status} />}
                        </div>
                        {msg.status === 'failed' && msg.metadata?.errorMessage && (
                          <div className="text-[10px] text-red-500 dark:text-red-400 mt-0.5 flex items-center gap-1">
                            <AlertCircle className="h-2.5 w-2.5 shrink-0" />
                            <span>{msg.metadata.errorCode}: {msg.metadata.errorMessage}</span>
                          </div>
                        )}
                      </div>
                      {/* Reply & Reaction buttons — visible on hover */}
                      <div className={cn(
                        'opacity-0 group-hover/msg:opacity-100 transition-opacity absolute top-0 z-10 flex items-center gap-0.5 bg-white dark:bg-slate-800 rounded-full shadow-md px-1 py-0.5',
                        msg.direction === 'inbound' ? 'right-2' : 'left-2'
                      )}>
                        <button
                          onClick={() => setReplyTo(msg)}
                          className="hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full p-1"
                          title="رد على هذه الرسالة"
                        >
                          <Reply className="h-3 w-3 text-slate-500" />
                        </button>
                        <button
                          onClick={() => handleReaction(msg, '👍')}
                          className="hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full p-1 text-xs"
                          title="إعجاب"
                        >
                          👍
                        </button>
                        {msg.direction === 'outbound' && msg.content.text && (
                          <button
                            onClick={() => handleStar(msg)}
                            className={cn(
                              'hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full p-1',
                              starredMessageIds.has(msg.id) && 'text-amber-500'
                            )}
                            title={starredMessageIds.has(msg.id) ? 'إلغاء التعلم من هذا الرد' : 'علّم الـ AI يتعلم من هذا الرد'}
                          >
                            <Star className={cn('h-3 w-3', starredMessageIds.has(msg.id) ? 'fill-amber-500 text-amber-500' : 'text-slate-500')} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </ScrollArea>

      {/* Compose */}
      <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shrink-0">
        {/* Reply preview bar */}
        {replyTo && (
          <div className="flex items-center gap-2 px-3 py-2 border-b bg-emerald-50/50 dark:bg-emerald-900/10 animate-in slide-in-from-bottom-2">
            <div className="w-1 h-8 bg-emerald-500 rounded-full shrink-0" />
            <div className="flex-1 min-w-0">
              <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                {replyTo.direction === 'inbound' ? conversation.clientName : 'أنت'}
              </span>
              <p className="text-xs text-muted-foreground truncate">
                {replyTo.content.text || replyTo.content.caption || (replyTo.type === 'image' ? '📷 صورة' : replyTo.type === 'document' ? '📄 مستند' : replyTo.type === 'audio' ? '🎤 رسالة صوتية' : '...')}
              </p>
            </div>
            <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" onClick={() => setReplyTo(null)}>
              <X className="h-3 w-3" />
            </Button>
          </div>
        )}
        {/* Window expired warning */}
        {windowExpired && (
          <div className="flex items-center gap-2 px-3 py-2 bg-amber-50 dark:bg-amber-900/20 border-b border-amber-200 dark:border-amber-800">
            <AlertCircle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="text-xs text-amber-700 dark:text-amber-300">
              نافذة الـ 24 ساعة انتهت — لا يمكن إرسال رسائل نصية. استخدم قالب (Template) للتواصل مع العميل.
            </span>
          </div>
        )}
        {/* Floating toolbar */}
        <div className="flex items-center justify-center gap-1 px-3 pt-2 pb-1">
          <div className="flex items-center gap-0.5 bg-slate-100 dark:bg-slate-800 rounded-full px-1.5 py-0.5 shadow-sm">
            <TemplateSendPicker onSendTemplate={handleSendTemplate} disabled={sending} channel={channel} />
            <div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
            {/* Emoji Picker */}
            <div className="relative" ref={emojiPickerRef}>
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0 h-8 w-8 rounded-full text-amber-500 hover:text-amber-600 hover:bg-amber-100 dark:hover:bg-amber-900/30"
                onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                disabled={sending || windowExpired}
                title="إيموجي"
              >
                <Smile className="h-4 w-4" />
              </Button>
              {showEmojiPicker && (
                <div className="absolute bottom-full mb-2 right-0 z-50">
                  <Picker data={data} onEmojiSelect={handleEmojiSelect} theme="light" locale="ar" previewPosition="none" skinTonePosition="search" maxFrequentRows={2} set="native" />
                </div>
              )}
            </div>
            <div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 h-8 w-8 rounded-full text-slate-500 hover:text-slate-600 hover:bg-slate-200 dark:hover:bg-slate-700"
              onClick={() => fileInputRef.current?.click()}
              disabled={sending || windowExpired}
              title="إرسال ملف / صورة / فيديو"
            >
              <Paperclip className="h-4 w-4" />
            </Button>
            <div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
            <QuickReplies
              onSelect={(t) => setText(t)}
              onSend={(t) => handleSend(t)}
              disabled={sending || windowExpired}
            />
            <div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
            <ListMessageBuilder onSend={handleSendList} disabled={sending || windowExpired} />
            <div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
            <CtaUrlButton onSend={handleSendCtaUrl} disabled={sending || windowExpired} />
            <div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 h-8 w-8 rounded-full text-purple-500 hover:text-purple-600 hover:bg-purple-100 dark:hover:bg-purple-900/30"
              onClick={handleAiSuggest}
              disabled={aiLoading}
              title="اقتراح رد ذكي (AI)"
            >
              {aiLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            </Button>
          </div>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,.rar"
          onChange={handleFileUpload}
          className="hidden"
        />
        {/* Input row */}
        <div className="flex items-end gap-2 px-3 pb-3 pt-1">
          <textarea
            ref={inputRef}
            placeholder={windowExpired ? "النافذة مغلقة — استخدم قالب Template ↑" : "اكتب رسالة..."}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              // Auto-resize
              e.target.style.height = 'auto';
              e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px';
              // Typing indicator — throttle to once per 5 seconds
              if (!typingTimeoutRef.current) {
                sendTyping();
                typingTimeoutRef.current = setTimeout(() => {
                  typingTimeoutRef.current = null;
                }, 5000);
              }
            }}
            onKeyDown={handleKeyDown}
            disabled={sending || windowExpired}
            rows={1}
            className="flex-1 resize-none rounded-full border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-4 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-0 disabled:cursor-not-allowed disabled:opacity-50 max-h-[120px] min-h-[40px]"
          />
          {text.trim() ? (
            <>
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setScheduleDialogOpen(true)}
                disabled={!text.trim() || sending || windowExpired}
                className="shrink-0 h-10 w-10 rounded-full text-amber-600 hover:bg-amber-100 dark:hover:bg-amber-900/30"
                title="جدولة الرسالة"
              >
                <CalendarClock className="h-4 w-4" />
              </Button>
              <Button
                size="icon"
                onClick={() => handleSend()}
                disabled={!text.trim() || sending || windowExpired}
                className="bg-emerald-600 hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-700 shrink-0 h-10 w-10 rounded-full shadow-md"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </Button>
            </>
          ) : (
            <VoiceRecorder
              onSend={handleVoiceMessage}
              disabled={sending || windowExpired}
            />
          )}
        </div>
      </div>

      {/* Schedule Message Dialog */}
      <Dialog open={scheduleDialogOpen} onOpenChange={setScheduleDialogOpen}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>جدولة الرسالة</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="p-3 bg-slate-100 dark:bg-slate-800 rounded-lg text-sm">
              <p className="text-muted-foreground mb-1">الرسالة:</p>
              <p className="line-clamp-3">{text}</p>
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">وقت الإرسال</label>
              <input
                type="datetime-local"
                value={scheduleDateTime}
                onChange={(e) => setScheduleDateTime(e.target.value)}
                min={new Date(Date.now() + 5 * 60 * 1000).toISOString().slice(0, 16)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setScheduleDialogOpen(false)}>إلغاء</Button>
            <Button
              onClick={handleScheduleMessage}
              disabled={!scheduleDateTime || scheduleSending}
              className="bg-amber-600 hover:bg-amber-700"
            >
              {scheduleSending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <CalendarClock className="h-4 w-4 mr-2" />}
              جدولة
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Lost Reason Dialog */}
      <Dialog open={lostDialogOpen} onOpenChange={setLostDialogOpen}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>سبب الخسارة</DialogTitle>
          </DialogHeader>
          <Select value={lostReason} onValueChange={setLostReason}>
            <SelectTrigger>
              <SelectValue placeholder="اختر السبب..." />
            </SelectTrigger>
            <SelectContent>
              {LOST_REASONS.map((reason) => (
                <SelectItem key={reason} value={reason}>
                  {reason}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setLostDialogOpen(false); setLostReason(''); }}>
              إلغاء
            </Button>
            <Button
              variant="destructive"
              onClick={handleConfirmLost}
              disabled={!lostReason || leadLoading}
            >
              {leadLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'تأكيد'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Conversation QC Details Dialog */}
      <Dialog open={convQcOpen} onOpenChange={setConvQcOpen}>
        <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <ShieldCheck className="h-5 w-5" />
              تقييم جودة المحادثة
            </DialogTitle>
          </DialogHeader>
          {convQc && (
            <div className="space-y-4">
              {/* Overall Score */}
              <div className={`text-center p-4 rounded-lg ${
                convQc.score >= 5 ? 'bg-green-50 dark:bg-green-900/20' :
                convQc.score >= 3 ? 'bg-amber-50 dark:bg-amber-900/20' :
                'bg-red-50 dark:bg-red-900/20'
              }`}>
                <p className="text-3xl font-bold">{convQc.score}/6</p>
                <p className="text-sm text-muted-foreground mt-1">
                  {convQc.score >= 5 ? 'أداء ممتاز 🌟' : convQc.score >= 3 ? 'أداء مقبول 👍' : 'يحتاج تحسين ⚠️'}
                </p>
              </div>

              {/* Criteria List */}
              <div className="space-y-3">
                {[
                  { key: 'responseTime', label: 'سرعة الرد (خلال 2 دقيقة)', data: convQc.responseTime },
                  { key: 'diagnosticQuestion', label: 'السؤال التشخيصي', data: convQc.diagnosticQuestion },
                  { key: 'rightPackage', label: 'عرض الباقة المناسبة', data: convQc.rightPackage },
                  { key: 'valueBeforePrice', label: 'شرح القيمة قبل السعر', data: convQc.valueBeforePrice },
                  { key: 'downsell', label: 'Downsell عند اعتراض السعر', data: convQc.downsell },
                  { key: 'followUp', label: 'تسجيل المتابعة', data: convQc.followUp },
                ].map(({ key, label, data }) => (
                  <div key={key} className="flex items-start gap-3 p-2 rounded-lg border">
                    {data.passed ? (
                      <CheckCircle2 className="h-5 w-5 text-green-500 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="h-5 w-5 text-red-500 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{label}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{data.note}</p>
                    </div>
                  </div>
                ))}
              </div>

              {/* AI Summary */}
              <div className="p-3 rounded-lg bg-muted/50 border">
                <p className="text-xs font-medium text-muted-foreground mb-1">ملخص AI</p>
                <p className="text-sm">{convQc.summary}</p>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
