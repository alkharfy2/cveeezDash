'use client';
import { resolveRegistryBrand, resolveChatFeatures } from '@/lib/brands/registry';
import { conversationBrand, ownsConversation } from '@/lib/whatsapp/brand-access';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiFetch } from '@/lib/api-client';
import { meterSnapshot } from '@/lib/read-meter-client';

import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, memo } from 'react';
import { createPortal } from 'react-dom';
import dynamic from 'next/dynamic';
import { useCustomer360Slots } from '@/components/inbox/customer-360-slots';
import { SideControlsCard, SideControlsRail, type SideControlsProps } from './chat-panel/side-controls';
import { SanadControl, useSanadControl } from './chat-panel/sanad-controls';
import { useRouter } from 'next/navigation';
import { LazyEmojiPicker } from './emoji-picker-lazy';
import { FunnelUnlockBanner } from './funnel-unlock-banner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Send,
  ArrowRight,
  Phone,
  CalendarClock,
  FileText,
  Loader2,
  Sparkles,
  UserSearch,
  X,
  BotOff,
  Bot,
  Paperclip,
  ChevronDown,
  Smile,
  Search,
  ChevronUp,
  Reply,
  Tag,
  ClipboardList,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Star,
  Trash2,
  MoreVertical,
  Plus,
  Download,
  Link2,
  Banknote,
  Copy,
  UserCheck,
} from 'lucide-react';
import { getBubbleClasses } from '@/lib/inbox/bubble-styles';
import { currentOwnerLabel } from '@/lib/inbox/current-owner';
import { cn } from '@/lib/utils';
import { collection, query, where, orderBy, onSnapshot, getDocs, limitToLast } from 'firebase/firestore';
import { useFirestore, useUser } from '@/firebase';
import { ModeratorActivityHelpers } from '@/lib/activity-logger';
import { pipelineStage } from '@/lib/whatsapp/pipeline-stage';
import { setActiveConversation } from '@/lib/active-conversation-signal';
import { validateModeratorMessage } from '@/lib/moderator-message-validation';
import { TemplateSendPicker } from './template-picker';
import { QuickReplies } from './quick-replies';
import { cachedGet, invalidateCache } from '@/lib/client-cache';

// Both lists are small, channel/brand-wide and edited rarely. The acting tab invalidates its own
// entry on every mutation, so the TTL only bounds how long OTHER tabs keep a stale copy.
const STARRED_TTL_MS = 2 * 60_000;
const QUICK_REPLIES_TTL_MS = 5 * 60_000;
import { MediaLibrary } from './media-library';
// Heavy sub-components: lazy-loaded to keep initial chat-panel bundle small
const ClientInfoPanel = dynamic(() => import('./client-info-panel').then((m) => m.ClientInfoPanel), { ssr: false });
const InternalNotes = dynamic(() => import('./internal-notes').then((m) => m.InternalNotes), { ssr: false });
const ListMessageBuilder = dynamic(() => import('./list-message-builder').then((m) => m.ListMessageBuilder), { ssr: false });
const CtaUrlButton = dynamic(() => import('./cta-url-button').then((m) => m.CtaUrlButton), { ssr: false });
const TransferDialog = dynamic(() => import('./transfer-dialog').then((m) => m.TransferDialog), { ssr: false });
const UnlockOwnershipButton = dynamic(() => import('./unlock-ownership-button').then((m) => m.UnlockOwnershipButton), { ssr: false });
const VoiceRecorder = dynamic(() => import('./voice-recorder').then((m) => m.VoiceRecorder), { ssr: false });
const CopilotSuggestButton = dynamic(() => import('./copilot-panel').then((m) => m.CopilotSuggestButton), { ssr: false });
const MistakeGuardBanner = dynamic(() => import('./copilot-panel').then((m) => m.MistakeGuardBanner), { ssr: false });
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
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuSeparator,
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
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetClose,
} from '@/components/ui/sheet';
import { useToast } from '@/hooks/use-toast';
import { CHANNELS } from '@/lib/channel-config';
import { avatarColor } from '@/lib/whatsapp/avatar-color';
import { resolveBrand } from '@/lib/gateway/brands';
import { providerMessageKey } from '@/lib/gateway/quote';
import { useGatewayBrands } from '@/lib/gateway/use-gateway-brands';
const RegisterSaleDialog = dynamic(() => import('@/components/orders/chat-sale-dialog').then((m) => m.ChatSaleDialog), { ssr: false });
const TaskLinkDialog = dynamic(() => import('@/components/whatsapp/TaskLinkDialog').then((m) => m.TaskLinkDialog), { ssr: false });

import type { MessageItem, ChatPanelProps, AiSuggestion, ExtractedInfo } from './chat-panel/types';
import { LEAD_STAGE_CONFIG, LOST_REASONS, formatMessageTime, formatDate } from './chat-panel/helpers';

import { StatusIcon, MessageContent } from './chat-panel/message-content';
import { officialSendAddress } from '@/lib/whatsapp/identity';

function replyPreview(target?: MessageItem): string {
  return target?.content?.text || target?.content?.caption ||
    (target?.type === 'image' ? '📷 صورة' : target?.type === 'document' ? '📄 مستند' : target?.type === 'audio' ? '🎤 رسالة صوتية' : '...');
}

// Friendly names for the AI engine that produced a reply — shown as a small internal badge so staff
// can see which model is answering (Gemini when healthy, a fallback when Gemini is out).
const AI_PROVIDER_LABELS: Record<string, string> = {
  gemini: 'Gemini',
  'diffgemma-fallback': 'DiffusionGemma',
  'minimax-fallback': 'MiniMax',
  'zen-fallback': 'Zen',
  'groq-fallback': 'Groq',
  'nvidia-fallback': 'NVIDIA',
  'claude-fallback': 'Claude',
  deterministic: 'رد جاهز',
};

// Conversation tags. These are NOT decorative: `completed` fires the enriched CAPI Purchase
// (sale_<id>, ad-attributed) AND the automatic feedback request to the client, and removing it
// resets feedbackSent so it can be re-sent. Keep the ids in sync with TAG_EMOJI in
// conversation-list.tsx and the `updateTags` case in the conversations routes.
// «التصنيف» (owner decision Oct-11 2026): the four stages + «عاجل». VIP/مبيعات/دعم/استفسار/اشترى/مكتملة/عميل خاطئ
// were on 5% of gateway threads in two months (three never used) — they are only hidden; stored tags stay.
// «اشترى» opens «سجّل بيع» (sales + Meta Purchase + ownership lock); «مكتملة» lives on as the official line's
// «اتسلّم — ابعت طلب تقييم» action because it is the only trigger of the client feedback request.
const CLASSIFY_STAGES = ['in_conversation', 'thinking', 'sold', 'lost'] as const;
const URGENT_TAG = { id: 'urgent', label: '🔥 عاجل' };
const DELIVERED_TAG = { id: 'completed', label: '✅ اتسلّم — ابعت طلب تقييم' };

// ─── Composer drafts ────────────────────────────────────────────────────────
// Kept outside React because the panel remounts on every conversation switch.
const DRAFT_PREFIX = 'wa_draft_';
const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function readDraft(key: string): string {
  if (!key || typeof window === 'undefined') return '';
  try {
    const raw = window.localStorage.getItem(DRAFT_PREFIX + key);
    if (!raw) return '';
    const { text, at } = JSON.parse(raw) as { text: string; at: number };
    // Drop anything stale so a draft from last week doesn't reappear mid-conversation.
    if (!text || Date.now() - at > DRAFT_MAX_AGE_MS) {
      window.localStorage.removeItem(DRAFT_PREFIX + key);
      return '';
    }
    return text;
  } catch {
    return '';
  }
}

function writeDraft(key: string, text: string): void {
  if (!key || typeof window === 'undefined') return;
  try {
    if (text.trim()) {
      window.localStorage.setItem(DRAFT_PREFIX + key, JSON.stringify({ text, at: Date.now() }));
    } else {
      window.localStorage.removeItem(DRAFT_PREFIX + key);
    }
  } catch {
    /* quota or private mode — a lost draft is not worth breaking the composer over */
  }
}

function ChatPanelImpl({ conversation, userId, onBack, showBackButton, channel = 'cveeez' }: ChatPanelProps) {
  const { t } = useLanguage();
  const firestore = useFirestore();
  // دور المستخدم — بيتحكم في ظهور زرار «فك الحصرية» (الإدارة بس). الفرض
  // الحقيقي في الـAPI؛ الإخفاء هنا راحة واجهة مش حماية.
  const { user: currentUser } = useUser();
  const canUnlockOwnership = ['admin', 'team_leader', 'moderator_manager']
    .includes((currentUser as { role?: string } | null)?.role ?? '');
  const router = useRouter();
  const { toast } = useToast();
  const chConfig = CHANNELS[channel];
  // «ملف العميل» is showing (xl+, open or folded) → the conversation controls live there and the
  // desktop header keeps only who the client is. Below xl the header keeps everything.
  const c360Slots = useCustomer360Slots();
  const sanadControl = useSanadControl(conversation?.id, channel, conversation?.sanad, conversation?.channelNumberId);
  const inPanel = !!(c360Slots.card || c360Slots.rail);

  const gatewayBrands = useGatewayBrands(); // seeds + owner-added, so runtime brands resolve
  const saleBrand = resolveBrand(conversationBrand(channel, conversation?.brandId, gatewayBrands), gatewayBrands);
  // Their own customer stays workable in a brand taken away from them (owner decision Oct-2026).
  const ownsThisConversation = ownsConversation(userId, conversation as Parameters<typeof ownsConversation>[1]);
  const chatFeatures = resolveChatFeatures(resolveRegistryBrand(saleBrand.id, gatewayBrands), channel, currentUser, ownsThisConversation);
  const canRegisterBrandSale = chatFeatures.registerSale && saleBrand.status !== 'stopped' && saleBrand.features?.registerSale !== false && (chConfig.enableRegisterSale || (channel === 'messenger' && !!conversation?.brandId && conversation.brandId !== 'cveeez'));
  // Gateway (WAHA) bubbles are tinted by the conversation's BRAND (cyan/amber/emerald/pink…)
  // so they read as a "different color" inline vs the official green/orange channels (R4).
  const gatewayBrand = channel === 'gateway' ? resolveBrand(conversation?.brandId || 'unknown', gatewayBrands) : null;
  // Messenger is multi-page — name the page's brand when it isn't Cveeez («ماسنجر · مكة ستور»).
  const channelLabel = channel === 'messenger' && conversation?.brandId && conversation.brandId !== 'cveeez'
    ? `${chConfig.label} · ${resolveBrand(conversation.brandId, gatewayBrands).label}`
    : chConfig.label;
  // Which brand's media library / catalog + quick replies the composer uses: a gateway number → its
  // brand; a Messenger page of another brand (e.g. مكة ستور) → that brand; everything else (official
  // lines, the Cveeez page) → the shared 'global' set.
  const brandScope = gatewayBrand?.id
    || (channel === 'messenger' && conversation?.brandId && conversation.brandId !== 'cveeez' ? conversation.brandId : 'global');
  const [messages, setMessages] = useState<MessageItem[]>([]);
  // Phase 1 perf: only the most recent N messages are subscribed/rendered.
  // "Load older" raises this in steps instead of loading the whole history.
  const [messageLimit, setMessageLimit] = useState(40);
  const [importingHistory, setImportingHistory] = useState(false);
  const importLimitRef = useRef(200); // grows if a pull hits the cap → next click reaches further back
  // Tracks the newest message id we've seen, so auto-scroll fires only when the
  // bottom actually changes (new message / send / initial load) — not when older
  // messages are prepended or a metadata-only snapshot repeats.
  const lastMessageIdRef = useRef<string | null>(null);
  // On "load older", capture the viewport's scrollHeight just before older
  // messages are prepended, so we can restore the exact visual position after
  // they render (otherwise the inserted-above content shifts the view down).
  const pendingScrollRestoreRef = useRef<number | null>(null);
  // a11y: short text announced to screen readers when a NEW inbound message
  // arrives (only the latest one, so SR users aren't spammed with the whole list).
  const [srAnnouncement, setSrAnnouncement] = useState('');
  const [loading, setLoading] = useState(false);
  // The messages listener failed (missing index, denied rules…). Rendered instead of the
  // «لا توجد رسائل» empty state: a missing (conversationId, timestamp DESC) index on
  // sales_whatsapp_messages once made every PromptMaster thread look empty while the
  // messages sat in Firestore, because the error was only console-logged.
  const [loadError, setLoadError] = useState<string | null>(null);
  // Draft is keyed by conversation and restored on mount. The panel is remounted on
  // every conversation switch (the `key` on <ChatPanel>, which stops two conversations
  // that share a phone number across channels from bleeding into each other), so
  // component state alone meant a half-typed reply was destroyed the moment a moderator
  // clicked away to check something. Persisted rather than kept in memory so it also
  // survives a reload or a crash — that is when losing work actually hurts.
  const draftKey = conversation ? `${channel}:${conversation.id}` : '';
  const [text, setText] = useState(() => readDraft(draftKey));

  // Debounced so typing doesn't do a synchronous localStorage write per keystroke.
  // Also flushed on unmount, which is exactly the case that matters: clicking to
  // another conversation unmounts this panel immediately.
  const draftKeyRef = useRef(draftKey);
  const textRef = useRef(text);
  draftKeyRef.current = draftKey;
  textRef.current = text;
  useEffect(() => {
    const t = setTimeout(() => writeDraft(draftKey, text), 400);
    return () => clearTimeout(t);
  }, [text, draftKey]);
  useEffect(() => () => { writeDraft(draftKeyRef.current, textRef.current); }, []);
  const [sending, setSending] = useState(false);
  // Locally-echoed outbound text messages, shown until the real one arrives from
  // Firestore (or the send fails). See groupedMessages.
  const [pendingSends, setPendingSends] = useState<Array<{ tempId: string; text: string; at: number }>>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesRef = useRef<MessageItem[]>([]);
  // Which conversation messagesRef currently holds — lets the listener treat the
  // first snapshot after a conversation switch as a baseline (no false "new
  // inbound" sound/announcement). Load-older keeps the same id, so it's unaffected.
  const messagesConvIdRef = useRef<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  // Delayed AI-suggestion fetch after a new inbound message — tracked so a
  // conversation switch can cancel it instead of leaking the old suggestion.
  const aiSuggestTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Synchronous re-entrancy guard for handleSend: `sending` state updates async,
  // so a double Enter (or key auto-repeat) during the Mistake-Guard validate
  // round-trip used to send the same message twice.
  const sendingRef = useRef(false);

  // AI state
  const [aiSuggestion, setAiSuggestion] = useState<AiSuggestion | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [extractedInfo, setExtractedInfo] = useState<ExtractedInfo | null>(null);
  const [extractLoading, setExtractLoading] = useState(false);
  const [showExtracted, setShowExtracted] = useState(false);
  const [aiPaused, setAiPaused] = useState(false);
  const [pauseLoading, setPauseLoading] = useState(false);

  // ── مرحلة العميل ──────────────────────────────────────────────────────────
  //
  // ⚠️ **مشتقّة، مش مخزّنة.** كانت `useState` بتتحط مرة واحدة في إفكت معلّق على
  // `conversation?.id` — يعني بتتحسب وقت فتح المحادثة وبس. النتيجة اللي المالك
  // شافها: يسجّل بيع، `ownerLocked` بيبقى true في قاعدة البيانات، والشارة تفضل
  // «جديد» لحد ما يقفل المحادثة ويفتحها تاني.
  //
  // دلوقتي `useMemo` على المحادثة نفسها: أي تغيير في المستند (والـlistener
  // بيوصله لأن `convSignature` فيها `ownerLocked`) بيعيد الحساب فورًا.
  //
  // `stageOptimistic` للتعديل اليدوي بس: بيوري النتيجة قبل ما السيرفر يرد،
  // وبيتصفّر مع كل محادثة جديدة وبعد ما الاشتقاق يلحق.
  const [leadId, setLeadId] = useState<string | null>(null);
  const [stageOptimistic, setStageOptimistic] = useState<string | null>(null);
  const derivedStage = useMemo(
    () => (conversation ? pipelineStage(conversation as Parameters<typeof pipelineStage>[0]) : null),
    [conversation],
  );
  const leadStage = stageOptimistic ?? derivedStage;
  const setLeadStage = setStageOptimistic;
  // أول ما البيانات الحقيقية توصل (الاشتقاق اتغيّر)، بنسيب التفاؤل. من غير ده،
  // تعديل يدوي فشل على السيرفر كان هيفضل معروض صح على الشاشة للأبد.
  useEffect(() => { setStageOptimistic(null); }, [derivedStage]);
  const [leadLoading, setLeadLoading] = useState(false);
  const [lostDialogOpen, setLostDialogOpen] = useState(false);
  // Auto-opened register-sale dialog when the lead stage is set to "تم البيع"
  // (so the moderator enters the amount → the Purchase actually fires).
  const [saleDialogOpen, setSaleDialogOpen] = useState(false);
  // id of the tag currently being written (blocks concurrent toggles — each PATCH sends the
  // WHOLE array, so two in flight would race and one would clobber the other's change)
  const [tagSaving, setTagSaving] = useState<string | null>(null);
  const [lostReason, setLostReason] = useState('');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  // Two refs: the emoji button+popup exists twice in the DOM (mobile `sm:hidden`
  // toolbar and desktop `hidden sm:flex` toolbar). Sharing one ref left it
  // pointing at the desktop node only, so on mobile every tap INSIDE the visible
  // picker counted as "outside" and closed it before the emoji could be picked.
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  const emojiPickerMobileRef = useRef<HTMLDivElement>(null);

  // Quick replies loaded once for the inline "/shortcut" expander in the composer.
  const [quickReplyList, setQuickReplyList] = useState<{ id: string; title: string; text: string; shortcut: string }[]>([]);

  // Bottom sheet for "more" actions
  const [moreOpen, setMoreOpen] = useState(false);
  // Bottom sheet for composer tools on mobile
  const [composerToolsOpen, setComposerToolsOpen] = useState(false);
  // Bottom sheet for Co-Pilot on mobile (replaces inline panel — saves screen space)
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
  // "Download conversation" → fetches the full history once and builds a PDF
  const [downloadLoading, setDownloadLoading] = useState(false);

  // Translation state
  const [translations, setTranslations] = useState<Record<string, string>>({});

  // Linked task state
  const [linkedTaskId, setLinkedTaskId] = useState<string | null>(null);
  // "ربط بمهمة موجودة" picker dialog
  const [taskLinkOpen, setTaskLinkOpen] = useState(false);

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

  // Co-Pilot Mistake Guard state
  const [guardWarnings, setGuardWarnings] = useState<string[]>([]);
  const [guardBlocking, setGuardBlocking] = useState(false);
  const [guardPendingText, setGuardPendingText] = useState<string | null>(null);

  // Compute real service window status from serviceWindowExpiresAt
  const windowExpired = useMemo(() => {
    if (!conversation) return false;
    // Gateway (unofficial WAHA protocol) has NO 24h service window — always sendable (Phase 2).
    if (channel === 'gateway') return false;
    const expiresAt = conversation.serviceWindowExpiresAt;
    if (!expiresAt || !expiresAt.seconds) return true; // No expiry data = expired
    return Date.now() > expiresAt.seconds * 1000;
  }, [conversation, channel]);
  // Whole hours left in the window, for «ملف العميل». Refreshes with the conversation doc.
  const windowHoursLeft = useMemo(() => {
    const s = conversation?.serviceWindowExpiresAt?.seconds;
    return s ? Math.max(0, Math.floor((s * 1000 - Date.now()) / 3_600_000)) : null;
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
    // The component is never remounted on switch (no key prop), so everything
    // conversation-scoped must be reset here or it leaks to the next client:
    // a quoted reply / pending Mistake-Guard draft / typed draft could be sent
    // to the wrong person, and the QC badge + search results would lie.
    setReplyTo(null);
    setGuardWarnings([]);
    setGuardBlocking(false);
    setGuardPendingText(null);
    setConvQc(null);
    setConvQcOpen(false);
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
    setSearchIndex(0);
    setText('');
    if (inputRef.current) inputRef.current.style.height = 'auto';

    // Clear or set the active-conversation signal for the heartbeat.
    setActiveConversation(conversation?.id || null);

    // Auto-load pending AI suggestion from Firestore.
    // `cancelled` guards the async responses: rapid A→B switching could resolve
    // A's suggestion/lead AFTER B's, showing A's reply under B and — worse —
    // pointing leadId at the wrong lead so stage changes PATCH the wrong doc.
    let cancelled = false;
    if (conversation?.id) {
      // Log conversation_opened for attendance/engagement tracking.
      // Fire-and-forget; we don't want to block the UI.
      (async () => {
        try {
          const { getAuth } = await import('firebase/auth');
          const u = getAuth().currentUser;
          if (!u) return;
          const userName = u.displayName || u.email || 'مشرف';
          ModeratorActivityHelpers.conversationOpened(
            userId,
            userName,
            conversation.id,
            conversation.clientName || conversation.clientPhone || undefined,
          );
        } catch { /* ignore */ }
      })();

      apiFetch(`${chConfig.aiSuggestionEndpoint}?conversationId=${conversation.id}`)
        .then((r) => r.json())
        .then((data) => {
          if (cancelled) return;
          if (data.suggestion) {
            setAiSuggestion({
              reply: data.suggestion.suggestedReply,
              intent: data.suggestion.intent,
              confidence: data.suggestion.confidence,
              suggestedAction: data.suggestion.suggestedAction,
            });
          } else {
            setAiSuggestion(null);
          }
        })
        .catch(() => {});

      // مرحلة العميل بتتشتق **محليًا** من المحادثة اللي إحنا فاتحينها أصلاً.
      //
      // قبل كده كان فيه نداء شبكة لكل فتح محادثة عشان يجيب مستند `lead`
      // منفصل — ومجموعة `leads` اتشالت (شوف pipeline-stage.ts). النتيجة: نداء
      // أقل لكل فتحة، ومرحلة موجودة **دايمًا** بدل ما تكون فاضية لـ86% من
      // العملاء اللي محدش ضغط لهم زرار «+ عميل محتمل».
      // القيمة الحقيقية بتتحسب في `derivedStage` تحت (useMemo) عشان تتحدّث لما
      // المحادثة نفسها تتغيّر. السطر ده بيصفّر أي تعديل متفائل من محادثة فاتت.
      setStageOptimistic(null);

      // Load starred message IDs. Cached per CHANNEL: this list is channel-wide, but the effect is
      // keyed on the open conversation, so without the cache every conversation switch re-fetched
      // a byte-identical payload.
      cachedGet(
        `starred:${channel}`,
        STARRED_TTL_MS,
        () => apiFetch(`/api/whatsapp/starred-replies?channel=${channel}`).then((r) => r.json()),
      )
        .then((data: { replies?: { messageId: string }[] }) => {
          if (cancelled) return;
          if (data.replies) {
            setStarredMessageIds(new Set(data.replies.map((r) => r.messageId)));
          }
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [conversation?.id, channel]);

  // Real-time messages listener
  useEffect(() => {
    if (!firestore || !conversation) {
      setMessages([]);
      return;
    }

    setLoading(true);
    // limitToLast keeps the newest `messageLimit` docs in timestamp-asc order
    // (oldest→newest for display) without ever loading the full history.
    const q = query(
      collection(firestore, chConfig.messagesCollection),
      where('conversationId', '==', conversation.id),
      orderBy('timestamp', 'asc'),
      limitToLast(messageLimit)
    );

    // No includeMetadataChanges: `snapshot.metadata` is never read here (the
    // `msg.metadata` references below are a document field, not snapshot metadata),
    // and the flag doubled every write into a pending + acknowledged snapshot —
    // each one re-mapping the whole message window and re-rendering this component.
    // The page listeners dropped it for exactly this reason.
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        meterSnapshot(chConfig.messagesCollection, snapshot);
        const msgs = snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        })) as MessageItem[];

        // Check if there's a new inbound message — reload AI suggestion.
        // Compare the last message id (not count): with limitToLast the window
        // size is fixed, so an incoming message keeps length constant. Skip the
        // FIRST snapshot after a conversation switch (baseline) so opening a chat
        // whose last message is inbound doesn't fire a false sound/announcement.
        const isNewConversation = messagesConvIdRef.current !== conversation.id;
        const prevLast = messagesRef.current[messagesRef.current.length - 1];
        const newLast = msgs[msgs.length - 1];
        const hasNewInbound = !isNewConversation &&
          !!newLast &&
          newLast.id !== prevLast?.id &&
          newLast.direction === 'inbound';
        messagesRef.current = msgs;
        messagesConvIdRef.current = conversation.id;

        if (hasNewInbound && conversation) {
          // Play notification sound
          playNotificationSound();
          // a11y: announce the new message to screen readers (text preview, or
          // a generic label for media). Cleared+reset so repeats are re-read.
          const senderName = conversation.clientName || 'العميل';
          const preview = newLast.content.text?.slice(0, 120) || 'رسالة جديدة';
          setSrAnnouncement('');
          setSrAnnouncement(`رسالة جديدة من ${senderName}: ${preview}`);
          setAiSuggestion(null);
          // Delay to give webhook time to generate AI suggestion. The timer is
          // tracked + cleared on cleanup, and the response is dropped if the
          // moderator switched conversations meanwhile — otherwise the PREVIOUS
          // conversation's suggestion appears under the new client.
          const convIdAtSchedule = conversation.id;
          if (aiSuggestTimerRef.current) clearTimeout(aiSuggestTimerRef.current);
          aiSuggestTimerRef.current = setTimeout(() => {
            aiSuggestTimerRef.current = null;
            apiFetch(`${chConfig.aiSuggestionEndpoint}?conversationId=${convIdAtSchedule}`)
              .then((r) => r.json())
              .then((data) => {
                if (messagesConvIdRef.current !== convIdAtSchedule) return;
                if (data.suggestion) {
                  setAiSuggestion({
                    reply: data.suggestion.suggestedReply,
                    intent: data.suggestion.intent,
                    confidence: data.suggestion.confidence,
                    suggestedAction: data.suggestion.suggestedAction,
                  });
                } else {
                  setAiSuggestion(null);
                }
              })
              .catch(() => {});
          }, 5000);
        }

        setMessages(msgs);
        setLoadError(null);
        setLoading(false);
      },
      (error) => {
        console.error('Error listening to messages:', error);
        setLoadError(
          error.code === 'failed-precondition'
            ? 'فهرس قاعدة البيانات ناقص لهذه القناة — بلّغ الإدارة'
            : error.code === 'permission-denied'
              ? 'ليس لديك صلاحية لعرض رسائل هذه المحادثة'
              : 'تعذّر تحميل الرسائل — أعد تحميل الصفحة',
        );
        setLoading(false);
      }
    );

    return () => {
      unsubscribe();
      if (aiSuggestTimerRef.current) {
        clearTimeout(aiSuggestTimerRef.current);
        aiSuggestTimerRef.current = null;
      }
    };
  }, [firestore, conversation?.id, messageLimit]);

  // Reset the window back to the newest page whenever the conversation changes.
  // Also reset the import depth so a thread deep-imported earlier doesn't make the NEXT
  // conversation's first pull start at 300 (ChatPanel isn't keyed, so refs persist).
  useEffect(() => {
    setMessageLimit(40);
    importLimitRef.current = 200;
  }, [conversation?.id]);

  // Load an older page of messages (raises the subscription window). Older
  // messages are prepended, so the newest id is unchanged → no auto-scroll;
  // we capture scrollHeight now and restore the position once they render.
  const loadOlderMessages = useCallback(() => {
    const el = scrollRef.current?.querySelector('[data-radix-scroll-area-viewport]');
    pendingScrollRestoreRef.current = el ? el.scrollHeight : null;
    setMessageLimit((n) => n + 40);
  }, []);

  // On-demand: pull THIS gateway conversation's older history straight from WhatsApp (WAHA),
  // for when the paced backfill cron hasn't reached it yet. Server derives session/phone/brand
  // from the conversation doc (auth anchor) + dedups, so re-clicking is safe. Imported messages
  // are OLDER than the live window, so we widen messageLimit to reveal them (scroll pinned).
  const handleImportHistory = useCallback(async () => {
    if (!conversation || importingHistory) return;
    const convIdAtStart = conversation.id; // guard against a mid-import conversation switch
    setImportingHistory(true);
    try {
      const res = await apiFetch('/api/waha/import-conversation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: convIdAtStart, limit: importLimitRef.current }),
      });
      const data = await res.json().catch(() => ({} as Record<string, unknown>));
      // The panel may have switched conversations during the (slow) import — drop stale results
      // so we never widen the window / toast / bump depth against the wrong thread.
      if (messagesConvIdRef.current !== convIdAtStart) return;
      if (!res.ok) {
        toast({ title: (data.error as string) || 'تعذّر استيراد المحادثة', variant: 'destructive' });
        return;
      }
      const saved = Number(data.saved) || 0;
      if (saved > 0) {
        const el = scrollRef.current?.querySelector('[data-radix-scroll-area-viewport]');
        pendingScrollRestoreRef.current = el ? el.scrollHeight : null;
        setMessageLimit((n) => n + saved + (Number(data.duplicate) || 0) + 40);
        toast({ title: data.partial ? `تم استيراد ${saved} رسالة — اضغط تاني لجلب المزيد` : `تم استيراد ${saved} رسالة قديمة` });
      } else if (!Number(data.fetched)) {
        toast({ title: (data.note as string) || 'لا توجد رسائل لاستيرادها' });
      } else if (data.atCeiling) {
        toast({ title: 'تم الوصول لأقدم الرسائل المتاحة في واتساب' });
      } else {
        toast({ title: 'المحادثة محدّثة — لا رسائل قديمة جديدة' });
      }
      // Deepen the next pull only when we finished THIS page (not a mid-loop partial) AND the fetch
      // hit the requested cap (older messages may lie beyond the recent tail). Bounded to MAX_LIMIT.
      if (data.reachedCap && !data.partial) importLimitRef.current = Math.min(300, importLimitRef.current + 200);
    } catch {
      if (messagesConvIdRef.current === convIdAtStart) toast({ title: 'خطأ في الاتصال', variant: 'destructive' });
    } finally {
      setImportingHistory(false);
    }
  }, [conversation, importingHistory, toast]);

  // After older messages render, pin the viewport: add the height that was
  // inserted above so the reader stays on the same message instead of jumping.
  useLayoutEffect(() => {
    const saved = pendingScrollRestoreRef.current;
    if (saved == null) return;
    pendingScrollRestoreRef.current = null;
    const el = scrollRef.current?.querySelector('[data-radix-scroll-area-viewport]');
    if (el) el.scrollTop += el.scrollHeight - saved;
  }, [messages]);

  // Mark as read when conversation changes
  useEffect(() => {
    if (!conversation || conversation.unreadCount === 0) return;
    apiFetch(chConfig.conversationsEndpoint, {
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

  // Auto-scroll to bottom ONLY when the newest message changes (initial load, a
  // new inbound, or our own send). Prepending older messages (load-older) or a
  // metadata-only snapshot keeps the last id the same → no scroll, so the
  // reader's position is preserved. Replaces a one-shot flag that the duplicate
  // includeMetadataChanges snapshots could defeat and yank the view to bottom.
  useEffect(() => {
    const lastId = messages.length ? messages[messages.length - 1].id : null;
    const lastChanged = lastId !== lastMessageIdRef.current;
    lastMessageIdRef.current = lastId;
    // Don't scroll to bottom during a load-older restore (the layout effect pins
    // the position instead).
    if (!lastChanged || pendingScrollRestoreRef.current != null) return;
    const timer = setTimeout(scrollToBottom, 100);
    return () => clearTimeout(timer);
  }, [messages, scrollToBottom]);

  // Focus input when conversation changes
  useEffect(() => {
    if (conversation) inputRef.current?.focus();
  }, [conversation?.id]);

  // Look up the task linked to THIS conversation (only for channels with tasks enabled).
  // Precedence: a task EXPLICITLY linked to this conversation (task.conversationId ==
  // conversation.id, set via the "ربط بمهمة موجودة" picker or at task creation) wins
  // over a phone-based guess — otherwise a manual link could be shadowed by a different
  // task that happens to share the phone. Mirrors tasks/[id] page precedence.
  useEffect(() => {
    setLinkedTaskId(null);
    if (!chConfig.enableTasks) return;
    const convId = conversation?.id;
    if (!conversation?.clientPhone && !convId) return;
    let alive = true;
    const tasksRef = collection(firestore, 'tasks');

    // All three lookups fire AT ONCE. They used to be chained — conversationId, then
    // clientPhone if that was empty, then clientWhatsapp if that was empty too — so
    // opening a conversation with no linked task (the common case) cost three
    // sequential Firestore round-trips before the panel settled. Moderators described
    // this as the chat "opening with difficulty". Precedence is preserved by picking
    // from the results in order, not by waiting.
    const phoneVariations = (): string[] => {
      const raw = conversation?.clientPhone;
      if (!raw) return [];
      const phone = raw.replace(/[^0-9]/g, '');
      if (!phone) return [];
      const variations: string[] = [phone, `+${phone}`];
      if (phone.startsWith('0')) variations.push(phone.substring(1));
      const stripped = phone.startsWith('0') ? phone.substring(1) : phone;
      if (!stripped.startsWith('20')) { variations.push(`20${stripped}`, `+20${stripped}`); }
      if (phone.length > 10) {
        const local = phone.substring(phone.length - 10);
        variations.push(local, `0${local}`);
      }
      return [...new Set(variations)].slice(0, 10);
    };

    const unique = phoneVariations();
    const byConv = convId
      ? getDocs(query(tasksRef, where('conversationId', '==', convId))).catch(() => null)
      : Promise.resolve(null);
    const byPhone = unique.length
      ? getDocs(query(tasksRef, where('clientPhone', 'in', unique))).catch(() => null)
      : Promise.resolve(null);
    const byWhatsapp = unique.length
      ? getDocs(query(tasksRef, where('clientWhatsapp', 'in', unique))).catch(() => null)
      : Promise.resolve(null);

    Promise.all([byConv, byPhone, byWhatsapp]).then(([c, p, w]) => {
      if (!alive) return;
      // An explicit conversation link always wins over a phone guess — otherwise a
      // deliberate link could be shadowed by an unrelated task sharing the number.
      const hit = (c && !c.empty && c) || (p && !p.empty && p) || (w && !w.empty && w) || null;
      if (hit) setLinkedTaskId(hit.docs[0].id);
    });

    return () => { alive = false; };
  }, [conversation?.id, conversation?.clientPhone, firestore, chConfig.enableTasks]);

  // Click outside to close emoji picker
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      const insideDesktop = emojiPickerRef.current?.contains(target);
      const insideMobile = emojiPickerMobileRef.current?.contains(target);
      if (!insideDesktop && !insideMobile) {
        setShowEmojiPicker(false);
      }
    };
    if (showEmojiPicker) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showEmojiPicker]);

  // Auto-grow the composer for ANY text change, including programmatic inserts
  // (Co-Pilot "تعديل", quick replies, emoji). The onChange handler only fires on
  // typing, so inserted multi-line drafts used to stay crammed in the 40px box.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }, [text]);

  // Load quick replies for the inline "/shortcut" composer expander — scoped to the current brand
  // on gateway (each brand its own set), 'global' elsewhere. Re-fetches when the brand changes.
  useEffect(() => {
    let cancelled = false;
    const scope = gatewayBrand?.id || 'global';
    cachedGet(
      `quickReplies:${scope}`,
      QUICK_REPLIES_TTL_MS,
      () => apiFetch(`/api/whatsapp/quick-replies?scope=${encodeURIComponent(scope)}`).then((r) => r.json()),
    )
      .then((data: { replies?: { id: string; title: string; text: string; shortcut: string }[] }) => {
        if (!cancelled && data.replies) setQuickReplyList(data.replies);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [gatewayBrand?.id]);

  // When the composer holds a single "/token", surface matching quick replies.
  // Matches by shortcut first, then title — capped to keep the strip compact.
  const slashMatches = useMemo(() => {
    const m = /^\/(\S*)$/.exec(text);
    if (!m) return [];
    const q = m[1].toLowerCase();
    return quickReplyList
      .filter((r) =>
        r.shortcut?.toLowerCase().includes(q) ||
        r.title?.toLowerCase().includes(q)
      )
      .slice(0, 5);
  }, [text, quickReplyList]);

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

  /**
   * تغيير مرحلة العميل — بيكتب `stageOverride` على **المحادثة**.
   *
   * مجموعة `leads` اتشالت (أغسطس 2026): كانت تمثيل تاني لنفس العميل، و86% من
   * العملاء عمرهم ما دخلوها لأن إنشاء الـlead كان محتاج ضغطة زرار. دلوقتي
   * المرحلة بتتشتق من المحادثة تلقائيًا، والدالة دي هي التصحيح اليدوي فوقها.
   *
   * مفيش خطوة «إنشاء» خلاص — كل محادثة موجودة في المسار بحكم وجودها.
   */
  const handleChangeLeadStage = async (newStage: string) => {
    if (!conversation || leadLoading) return;
    if (newStage === 'lost') {
      setLostDialogOpen(true);
      return;
    }
    if (newStage === 'sold') {
      // «تم البيع» بيتسجّل من نافذة البيع بس — هي اللي بتكتب في `sales`،
      // وبتبعت Purchase لميتا، وبتقفل المحادثة على البايع. المرحلة نفسها
      // بتتشتق من `ownerLocked` بعدها لوحدها، فمفيش داعي نكتبها هنا.
      setSaleDialogOpen(true);
      return;
    }
    setLeadLoading(true);
    try {
      // The channel's own route: a gateway/Messenger stage used to be posted to the official line and never saved.
      const res = await apiFetch(chConfig.conversationsEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: conversation.id, action: 'setStage', stage: newStage, channel }),
      });
      if (res.ok) {
        setLeadStage(newStage);
      } else {
        // Was a silent no-op: the dropdown snapped back to the old stage with no
        // explanation, so moderators re-tried the same click thinking they misclicked.
        toast({ title: 'فشل تحديث مرحلة العميل — حاول تاني', variant: 'destructive' });
      }
    } catch (error) {
      console.error('Change lead stage error:', error);
      toast({ title: 'فشل تحديث مرحلة العميل — حاول تاني', variant: 'destructive' });
    }
    setLeadLoading(false);
  };

  // Confirm lost with reason
  const handleConfirmLost = async () => {
    if (!conversation || leadLoading) return;
    setLeadLoading(true);
    try {
      const res = await apiFetch(chConfig.conversationsEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: conversation.id,
          action: 'setStage',
          stage: 'lost',
          channel,
          lostReason: lostReason || 'غير محدد',
        }),
      });
      if (res.ok) {
        setLeadStage('lost');
      } else {
        toast({ title: 'فشل تسجيل العميل كخسارة — حاول تاني', variant: 'destructive' });
      }
    } catch (error) {
      console.error('Confirm lost error:', error);
      toast({ title: 'فشل تسجيل العميل كخسارة — حاول تاني', variant: 'destructive' });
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
      await apiFetch(chConfig.sendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: officialSendAddress(conversation),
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
    const phoneDigits = officialSendAddress(conversation);
    try {
      await apiFetch(chConfig.sendEndpoint, {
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
        await apiFetch(`/api/whatsapp/starred-replies?messageId=${encodeURIComponent(msg.id)}&channel=${channel}`, { method: 'DELETE' });
        // Drop the cached list so a later remount re-reads it instead of resurrecting this entry.
        invalidateCache(`starred:${channel}`);
        setStarredMessageIds(prev => { const next = new Set(prev); next.delete(msg.id); return next; });
      } else {
        // Find the preceding inbound message (the client message this reply
        // answered). Messages are ordered oldest→newest (orderBy timestamp asc),
        // so scan BACKWARD from the starred reply — the old forward-first scan
        // paired replies with the client's NEXT message, corrupting the AI
        // few-shot training pairs.
        const msgIndex = messages.findIndex(m => m.id === msg.id);
        let clientMessage = '';
        for (let i = msgIndex - 1; i >= 0; i--) {
          if (messages[i].direction === 'inbound' && messages[i].content.text) {
            clientMessage = messages[i].content.text!;
            break;
          }
        }
        if (!clientMessage) clientMessage = '(رسالة العميل غير متوفرة)';

        await apiFetch('/api/whatsapp/starred-replies', {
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
        invalidateCache(`starred:${channel}`);
        setStarredMessageIds(prev => new Set(prev).add(msg.id));
      }
    } catch (error) {
      console.error('Star error:', error);
    }
  };

  // Send message — runs Co-Pilot Mistake Guard before actually sending
  const handleSend = async (overrideText?: string, options?: { bypassGuard?: boolean }) => {
    const trimmed = (overrideText || text).trim();
    // sendingRef blocks re-entry synchronously: setSending(true) only happens
    // after the awaited validate round-trip, during which a second Enter press
    // used to pass the `sending` check and double-send the message.
    if (!trimmed || !conversation || sending || sendingRef.current) return;
    sendingRef.current = true;
    if (windowExpired) {
      sendingRef.current = false;
      toast({
        variant: 'destructive',
        title: 'النافذة مغلقة',
        description: 'مر أكتر من 24 ساعة على آخر رسالة من العميل. استخدم Template (📋) للتواصل تاني.',
      });
      return;
    }

    // Mistake Guard — validate moderator-typed message before sending.
    // Runs LOCALLY: it is pure synchronous string work with zero I/O. It used to
    // cost a full serverless round-trip to /api/whatsapp/copilot on every single
    // send, which was a large part of why sending felt slow.
    let softHints: string[] = [];
    if (!options?.bypassGuard) {
      const isFirstReplyInConversation = !messagesRef.current.some(
        (m) => m.direction === 'outbound'
      );
      const validation = validateModeratorMessage(trimmed, {
        isFirstReplyInConversation,
        clientName: conversation.clientName || undefined,
        conversationStage: undefined,
      });
      // Only a HARD block stops the send. Cosmetic 💡 hints (message a bit long,
      // no closing question, …) used to abort the send too, forcing a second
      // click and a second round-trip — 6 of the 8 built-in quick replies trip
      // one of them. They are now surfaced as a passive banner after sending.
      if (validation.blocking) {
        setGuardWarnings(validation.warnings);
        setGuardBlocking(true);
        setGuardPendingText(trimmed);
        sendingRef.current = false;
        return; // wait for the user to confirm or edit
      }
      softHints = validation.warnings;
    }

    setGuardWarnings([]);
    setGuardBlocking(false);
    setGuardPendingText(null);

    setSending(true);
    const phoneDigits = officialSendAddress(conversation);
    // Measure response time vs last inbound — fed into the activity log on success.
    const lastInbound = messagesRef.current.slice().reverse().find((m) => m.direction === 'inbound');
    const responseTimeSec = lastInbound?.timestamp ? (() => {
      const ts = lastInbound.timestamp as unknown;
      let ms = 0;
      if (ts && typeof (ts as { toDate?: () => Date }).toDate === 'function') {
        ms = (ts as { toDate: () => Date }).toDate().getTime();
      } else if (ts && typeof (ts as { seconds?: number }).seconds === 'number') {
        ms = (ts as { seconds: number }).seconds * 1000;
      } else if (typeof ts === 'string' || typeof ts === 'number') {
        ms = new Date(ts).getTime();
      }
      return ms > 0 ? Math.max(0, Math.round((Date.now() - ms) / 1000)) : undefined;
    })() : undefined;

    // Clear the composer BEFORE the round-trip, not after. Cairo → iad1 plus a possible
    // cold start, several Firestore writes and the Meta Graph call add up to roughly
    // 0.6-1.2s warm and worse cold — and for all of it the textarea sat disabled with
    // the message still in it, which is exactly what "sending is slow" describes.
    //
    // ONLY when the text came from the composer. handleSend also serves quick replies,
    // AI suggestions and the mistake-guard confirm, which pass their own text — clearing
    // then would throw away a draft the moderator is part-way through typing, and
    // restoring on failure would paste the quick reply over it.
    const isFromComposer = !overrideText;
    const sentReplyTo = replyTo;
    if (isFromComposer) {
      setText('');
      setReplyTo(null);
      if (inputRef.current) inputRef.current.style.height = 'auto';
    }
    setAiSuggestion(null);

    // Echo the message into the thread immediately, whatever it was sent from.
    const tempId = `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setPendingSends((p) => [...p, { tempId, text: trimmed, at: Date.now() }]);
    const dropEcho = () => setPendingSends((p) => p.filter((x) => x.tempId !== tempId));

    try {
      const res = await apiFetch(chConfig.sendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: phoneDigits,
          type: 'text',
          content: { text: trimmed },
          sentBy: userId,
          replyToMessageId: sentReplyTo?.id || undefined,
          // Gateway needs to know WHICH of our numbers to send from (session lives in the
          // conversation id `${session}__${phone}`). Harmless for the official routes.
          conversationId: conversation?.id,
          // Idempotency: a network retry reuses this key so the gateway sends exactly once.
          idempotencyKey: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
        }),
      });

      if (res.ok) {
        // Composer was already cleared before the request.
        // Auto-move lead from "new" to "in_conversation" on moderator reply
        if (leadStage === 'new' && leadId) {
          setLeadStage('in_conversation');
        }
        // Log moderator_reply_sent for attendance/engagement.
        (async () => {
          try {
            const { getAuth } = await import('firebase/auth');
            const u = getAuth().currentUser;
            const userName = u?.displayName || u?.email || 'مشرف';
            ModeratorActivityHelpers.replySent(
              userId,
              userName,
              conversation.id,
              conversation.clientName || conversation.clientPhone || undefined,
              { responseTimeSec, messageType: 'text' },
            );
          } catch { /* ignore */ }
        })();
        // Soft coaching hints — shown AFTER the message is on its way, so they
        // never cost the moderator an extra click or delay the send.
        if (softHints.length > 0) {
          toast({
            title: 'تم الإرسال — ملاحظة للمرة الجاية',
            description: softHints.join(' · '),
          });
        }
      } else {
        // Show actual error to moderator instead of swallowing silently
        let errMsg = 'الرسالة لم تُرسل';
        try {
          const errData = await res.json();
          errMsg = errData.error || errMsg;
        } catch { /* response not JSON */ }
        // Give the moderator their text back — but only if it was theirs. A failed quick
        // reply must not paste itself over a draft it never touched.
        dropEcho();
        if (isFromComposer) { setText(trimmed); setReplyTo(sentReplyTo); }
        toast({
          variant: 'destructive',
          title: '⚠️ فشل إرسال الرسالة',
          description: errMsg,
        });
        console.error('Send failed:', res.status, errMsg);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'خطأ في الاتصال';
      dropEcho();
      if (isFromComposer) { setText(trimmed); setReplyTo(sentReplyTo); }
      toast({
        variant: 'destructive',
        title: '⚠️ خطأ في الاتصال',
        description: msg,
      });
      console.error('Send error:', error);
    }
    setSending(false);
    sendingRef.current = false;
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
      const phoneDigits = officialSendAddress(conversation);
      const res = await apiFetch('/api/whatsapp/scheduled', {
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
    // When the "/shortcut" suggestion strip is open, Enter inserts the top match
    // (expanding the quick reply) and Escape dismisses it — neither sends.
    if (slashMatches.length > 0) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        setText(slashMatches[0].text);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setText('');
        return;
      }
    }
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
      const res = await apiFetch(chConfig.aiEndpoint, {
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
        toast({
          variant: 'destructive',
          title: 'تعذر توليد اقتراح AI',
          description: data.details
            ? `${data.error || 'الخدمة مشغولة'} — ${String(data.details).slice(0, 200)}`
            : data.error || 'الخدمة مشغولة حاليًا. جرّب بعد دقيقة أو حوّل لخدمة العملاء.',
        });
      }
    } catch (error) {
      console.error('AI suggest error:', error);
      toast({
        variant: 'destructive',
        title: 'خطأ اتصال',
        description: 'لم نقدر نتواصل مع خدمة AI حاليًا.',
      });
    }
    setAiLoading(false);
  };

  // AI: Extract client info
  const handleExtractInfo = async () => {
    if (!conversation || extractLoading) return;
    setExtractLoading(true);
    try {
      const res = await apiFetch(chConfig.aiEndpoint, {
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
      const res = await apiFetch(chConfig.aiEndpoint, {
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

  // Download the FULL conversation as a tidy WhatsApp-style PDF. Unlike the live
  // view (which only subscribes to the newest window), this reads the entire
  // history once via getDocs, then renders it client-side.
  const handleDownloadConversation = async () => {
    if (!firestore || !conversation || downloadLoading) return;
    setDownloadLoading(true);
    // One persistent toast we keep updating with live progress.
    const progress = toast({ title: 'تحميل المحادثة', description: 'جاري جلب الرسائل…', duration: 1000000 });
    try {
      const q = query(
        collection(firestore, chConfig.messagesCollection),
        where('conversationId', '==', conversation.id),
        orderBy('timestamp', 'asc')
      );
      const snap = await getDocs(q);
      const all = snap.docs.map((d) => ({ id: d.id, ...d.data() })) as MessageItem[];
      if (!all.length) {
        progress.dismiss();
        toast({ title: 'لا توجد رسائل', description: 'هذه المحادثة لا تحتوي على رسائل للتحميل.' });
        return;
      }
      const { downloadConversationPdf } = await import('@/lib/whatsapp-chat-pdf');
      await downloadConversationPdf({
        // محادثة البوابة بلا رقم: النوع بتاع الـPDF بيقبل undefined مش null.
        conversation: { ...conversation, clientPhone: conversation.clientPhone ?? undefined },
        messages: all,
        channelLabel,
        brandColor: chConfig.color,
        onProgress: (p) => {
          const label =
            p.stage === 'images'
              ? `جاري تجهيز الصور… (${p.done}/${p.total})`
              : `جاري الرسم… (${p.done}/${p.total})`;
          progress.update({ id: progress.id, title: 'تحميل المحادثة', description: label });
        },
      });
      progress.dismiss();
      toast({ title: 'تم تحميل المحادثة', description: `تم تصدير ${all.length} رسالة كملف PDF.` });
    } catch (error) {
      console.error('Download conversation error:', error);
      progress.dismiss();
      toast({ title: 'تعذّر تحميل المحادثة', description: 'حدث خطأ أثناء إنشاء الملف. حاول مرة أخرى.', variant: 'destructive' });
    } finally {
      setDownloadLoading(false);
    }
  };

  // Archive conversation (never deletes — owner rule, Oct 2026). It leaves the inbox until the
  // customer writes again; messages stay and search still finds it (src/lib/whatsapp/archive.ts).
  const handleDeleteConversation = async () => {
    if (!conversation || deleteLoading) return;
    if (!confirm('أرشفة المحادثة؟ مش هتتمسح — هتختفي من القايمة لحد ما العميل يبعت تاني، والبحث بيلاقيها.')) return;
    setDeleteLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/delete-conversation', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: conversation.id, channel }),
      });
      const data = await res.json();
      if (data.success) {
        toast({ title: 'اتأرشفت المحادثة' });
        onBack();
      } else {
        toast({ variant: 'destructive', title: 'فشل الحذف', description: data.error });
      }
    } catch (error) {
      console.error('Delete conversation error:', error);
      toast({ variant: 'destructive', title: 'خطأ', description: 'فشلت أرشفة المحادثة' });
    } finally {
      setDeleteLoading(false);
    }
  };

  // Transfer conversation from AI to moderator
  const handleTransferFromAi = async () => {
    if (!conversation || transferFromAiLoading) return;
    setTransferFromAiLoading(true);
    try {
      const res = await apiFetch(chConfig.conversationsEndpoint, {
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

  // Conversation QC evaluation
  const handleConvQc = async () => {
    if (convQcLoading || messages.length < 2) return;
    setConvQcLoading(true);
    try {
      const textMsgs = messages
        .filter(m => m.content?.text && m.type === 'text')
        .map(m => ({
          direction: m.direction,
          text: m.content.text!,
          timestamp: new Date(m.timestamp.seconds * 1000).toISOString(),
        }));
      const res = await apiFetch('/api/conversation-qc', {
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
  };

  // Toggle a conversation tag. Extracted verbatim from the old header popover (which the UI
  // revamp deleted outright, silently killing the only caller of `updateTags` — and with it the
  // CAPI Purchase event and the automatic client feedback request that the route fires on
  // `completed`). Shared now by the desktop kebab submenu and the mobile bottom sheet.
  const handleToggleTag = async (tagId: string) => {
    if (tagSaving) return;
    setTagSaving(tagId);
    try {
      const current = conversation?.tags || [];
      const next = current.includes(tagId)
        ? current.filter((t: string) => t !== tagId)
        : [...current, tagId];
      const res = await apiFetch(chConfig.conversationsEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: conversation?.id, action: 'updateTags', tags: next }),
      }).catch(() => null);
      const result = res ? await res.json().catch(() => ({})) : {};
      if (!res || !res.ok) {
        toast({ title: 'فشل حفظ التصنيف ⚠️', description: 'تأكد من الاتصال وحاول مرة أخرى', variant: 'destructive' });
        return;
      }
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
        const skipped = typeof result.capiError === 'string' && /skip|value/i.test(result.capiError);
        toast(skipped ? {
          title: 'تم حفظ الحالة ✅',
          description: 'مفيش مبلغ بيع مسجّل للمحادثة — فما اتبعتش عملية شراء لفيسبوك. سجّل البيع (المبلغ) عشان يتبعت ويتحسب في الإعلانات.',
        } : {
          title: 'تم حفظ الـ tag — لكن إرسال فيسبوك فشل',
          description: result.capiError || 'تأكد من صلاحية CAPI_ACCESS_TOKEN في إعدادات Vercel',
          variant: 'destructive',
        });
      }
    } finally {
      setTagSaving(null);
    }
  };

  // AI: Translate message
  const handleTranslate = async (msgId: string, text: string) => {
    if (translations[msgId]) return; // already translated
    try {
      const res = await apiFetch(chConfig.aiEndpoint, {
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
      await apiFetch(chConfig.conversationsEndpoint, {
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
    if (channel === 'gateway') { toast({ title: 'القوالب غير مدعومة على البوابة — نص فقط', variant: 'destructive' }); return; }
    setSending(true);
    const phoneDigits = officialSendAddress(conversation);
    try {
      const res = await apiFetch(chConfig.sendEndpoint, {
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
    if (channel === 'gateway') { toast({ title: 'القوائم غير مدعومة على البوابة — نص فقط', variant: 'destructive' }); return; }
    const phoneDigits = officialSendAddress(conversation);
    await apiFetch(chConfig.sendEndpoint, {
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
    if (channel === 'gateway') { toast({ title: 'أزرار الروابط غير مدعومة على البوابة — نص فقط', variant: 'destructive' }); return; }
    const phoneDigits = officialSendAddress(conversation);
    await apiFetch(chConfig.sendEndpoint, {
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
    if (channel === 'gateway') { toast({ title: 'الرسائل الصوتية غير مدعومة على البوابة — نص فقط', variant: 'destructive' }); return; }
    setSending(true);
    const phoneDigits = officialSendAddress(conversation);
    const formData = new FormData();
    formData.append('file', new File([audioBlob], 'voice.ogg', { type: audioBlob.type }));
    formData.append('to', phoneDigits);
    formData.append('mediaType', 'audio');
    formData.append('sentBy', userId);
    try {
      await apiFetch(chConfig.uploadEndpoint, { method: 'POST', body: formData });
    } catch (error) {
      console.error('Voice send error:', error);
      // Never fail silently: `sending` flips back exactly as it does on success, so
      // without this the moderator sees the spinner stop and moves on believing the
      // voice note went out. On a phone with weak signal that is the common case.
      toast({ title: 'فشل إرسال الرسالة الصوتية — حاول تاني', variant: 'destructive' });
    }
    setSending(false);
  };

  // Upload and send file
  // Core upload path — shared by the file input, drag-&-drop, and paste-image.
  const uploadAndSendFile = async (file: File) => {
    if (!file || !conversation || sending || windowExpired) return;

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
    const phoneDigits = officialSendAddress(conversation);

    try {
      // Compress images >1MB client-side to stay under Vercel's 4.5MB body limit.
      // Mobile WhatsApp already compresses; desktop sends full-resolution → 413 without this.
      let uploadFile: File | Blob = file;
      if (mediaType === 'image' && file.size > 1 * 1024 * 1024) {
        try {
          uploadFile = await new Promise<Blob>((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
              const canvas = document.createElement('canvas');
              let { width, height } = img;
              const MAX = 1200;
              if (width > MAX) { height = (height * MAX) / width; width = MAX; }
              canvas.width = width;
              canvas.height = height;
              const ctx = canvas.getContext('2d');
              if (!ctx) return reject(new Error('canvas ctx unavailable'));
              ctx.drawImage(img, 0, 0, width, height);
              canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('toBlob failed')), 'image/jpeg', 0.85);
            };
            img.onerror = () => reject(new Error('image load failed'));
            img.src = URL.createObjectURL(file);
          });
        } catch (compErr) {
          console.warn('image compress failed, sending original:', compErr);
        }
      }

      if (channel === 'gateway') {
        // Gateway: our route stores to R2 + WAHA-sends, deriving session/brand from the conversation
        // doc server-side (never trusting the client). idempotencyKey → exactly-once on a retry.
        const fd = new FormData();
        fd.append('file', uploadFile, file.name);
        fd.append('conversationId', conversation.id);
        fd.append('idempotencyKey', `${conversation.id}:media:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`);
        const res = await apiFetch('/api/waha/send-media', { method: 'POST', body: fd });
        if (!res.ok) {
          const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          console.error('gateway media send error:', data.error);
          toast({ variant: 'destructive', title: t('inbox.file_send_error'), description: data.error });
        }
      } else {
        const formData = new FormData();
        formData.append('file', uploadFile, file.name);
        formData.append('to', phoneDigits);
        formData.append('mediaType', mediaType);
        formData.append('sentBy', userId);

        const res = await apiFetch(chConfig.uploadEndpoint, {
          method: 'POST',
          body: formData,
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          console.error('File upload error:', data.error);
          toast({ variant: 'destructive', title: t('inbox.file_send_error'), description: data.error });
        }
      }
    } catch (error) {
      console.error('File upload error:', error);
      toast({ variant: 'destructive', title: t('inbox.file_send_error'), description: error instanceof Error ? error.message : String(error) });
    }
    setSending(false);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = ''; // allow re-picking the same file
    if (file) uploadAndSendFile(file);
  };

  // Drag-&-drop and clipboard-paste of files/images onto the chat.
  const [dragActive, setDragActive] = useState(false);
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    if (sending || windowExpired) return;
    const file = e.dataTransfer.files?.[0];
    if (file) uploadAndSendFile(file);
  };
  const handlePaste = (e: React.ClipboardEvent) => {
    if (sending || windowExpired) return;
    const file = Array.from(e.clipboardData.files || [])[0];
    // Only intercept real files (pasted images/screenshots); plain text falls through.
    if (file) { e.preventDefault(); uploadAndSendFile(file); }
  };

  // Keep document ids and bare WAHA keys distinct in a single lookup.
  const replyTargets = useMemo(() => {
    const targets = new Map<string, MessageItem>();
    for (const m of messages) {
      targets.set(`id:${m.id}`, m);
      if (typeof m.providerMessageId === 'string') {
        targets.set(`key:${providerMessageKey(m.providerMessageId)}`, m);
      }
    }
    return targets;
  }, [messages]);

  // Map reactions onto their target messages (WhatsApp-style); the latest
  // reaction per target wins. Empty emoji = reaction removed. Memoized so it
  // only recomputes when the message list actually changes.
  const reactionsByMsgId = useMemo(() => {
    const map: Record<string, string> = {};
    for (const m of messages) {
      if (m.type === 'reaction' && m.content?.reactionMessageId) {
        const emo = m.content.reactionEmoji || '';
        if (emo) map[m.content.reactionMessageId] = emo;
        else delete map[m.content.reactionMessageId];
      }
    }
    return map;
  }, [messages]);

  // Group messages by date (reaction events excluded — they render as badges).
  // Retire an echo once the real message lands, and sweep any that never matched (the
  // server can normalise the text) so a ghost bubble can't outlive the conversation.
  useEffect(() => {
    if (pendingSends.length === 0) return;
    setPendingSends((prev) => {
      const cutoff = Date.now() - 60_000;
      const next = prev.filter((p) =>
        p.at > cutoff &&
        !messages.some((m) => m.direction === 'outbound' && (m.content?.text ?? '') === p.text)
      );
      return next.length === prev.length ? prev : next;
    });
  }, [messages, pendingSends.length]);

  const groupedMessages = useMemo(() => {
    const groups: { date: string; messages: MessageItem[] }[] = [];
    let lastDate = '';
    // Locally-echoed sends are appended so the moderator sees the bubble the instant
    // they press send. Clearing the composer early made the INPUT feel fast, but the
    // message itself still only appeared once the server had written it and Firestore
    // had pushed the snapshot back — which is what "الرسالة بتطول ع ما تتبعت" describes.
    const withPending: MessageItem[] = pendingSends.length
      ? [
          ...messages,
          ...pendingSends.map((p) => ({
            id: p.tempId,
            direction: 'outbound',
            type: 'text',
            content: { text: p.text },
            timestamp: { seconds: Math.floor(p.at / 1000), nanoseconds: 0 },
            status: 'pending',
            sentBy: userId,
          } as unknown as MessageItem)),
        ]
      : messages;
    for (const msg of withPending) {
      if (msg.type === 'reaction') continue;
      const d = formatDate(msg.timestamp);
      if (d !== lastDate) {
        groups.push({ date: d, messages: [msg] });
        lastDate = d;
      } else {
        groups[groups.length - 1].messages.push(msg);
      }
    }
    return groups;
  }, [messages, pendingSends, userId]);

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

  // Header chips, shared by the desktop header and «ملف العميل».
  const lineChip = gatewayBrand ? (
    <span
      className={cn('px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 shadow-sm', gatewayBrand.isSeed && gatewayBrand.badgeClass)}
      style={!gatewayBrand.isSeed ? { backgroundColor: `${gatewayBrand.color}22`, color: gatewayBrand.color } : undefined}
    >
      {gatewayBrand.label} 🔗{conversation.channelNumberDisplay ? ` · ${conversation.channelNumberDisplay}` : ''}
    </span>
  ) : (
    <span className={cn('px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 shadow-sm', chConfig.badgeClass)}>
      {channelLabel}
    </span>
  );
  const classification = conversation.clientClassification;
  const classificationBadge = classification && classification !== 'unclassified' ? (
    <Badge variant="outline" className={cn('shrink-0', inPanel ? 'text-[11px] h-5' : 'text-[10px] h-4',
      classification === 'hot' ? 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300 border-red-200 dark:border-red-800' :
      classification === 'warm' ? 'bg-yellow-50 text-yellow-700 dark:bg-yellow-950/50 dark:text-yellow-300 border-yellow-200 dark:border-yellow-800' :
      classification === 'cold' ? 'bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border-slate-200 dark:border-slate-700' :
      'bg-purple-50 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300 border-purple-200 dark:border-purple-800'
    )} title={conversation.classificationReason || ''}>
      {classification === 'hot' ? '🔥 ساخن' : classification === 'warm' ? '🟡 دافئ' : classification === 'cold' ? '🔵 بارد' : '⚡ عاجل'}
    </Badge>
  ) : null;
  const ratingBadge = conversation.feedbackRating ? (
    <Badge variant="outline" className={cn('text-[10px] h-4 shrink-0',
      conversation.feedbackRating >= 5 ? 'bg-green-50 text-green-700 dark:bg-green-950/50 dark:text-green-300 border-green-200 dark:border-green-800' :
      conversation.feedbackRating >= 3 ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200 dark:border-amber-800' :
      'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300 border-red-200 dark:border-red-800'
    )}>
      {conversation.feedbackRating >= 5 ? '⭐ ممتاز' : conversation.feedbackRating >= 3 ? '👍 جيد' : '👎 ضعيف'}
    </Badge>
  ) : null;
  const qcBadge = convQc ? (
    <button
      type="button"
      onClick={() => setConvQcOpen(true)}
      className={cn('shrink-0 inline-flex items-center gap-1 h-4 px-1.5 rounded border text-[10px]',
        convQc.score >= 5 ? 'bg-green-50 text-green-700 border-green-200 dark:bg-green-950/50 dark:text-green-300 dark:border-green-800' :
        convQc.score >= 3 ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' :
        'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800'
      )}
      title="افتح تفاصيل تقييم المحادثة"
    >
      <ShieldCheck className="h-3 w-3" />
      QC {convQc.score}/6
    </button>
  ) : null;
  const sideControls: SideControlsProps | null = inPanel ? {
    conversationId: conversation.id,
    channel,
    userId,
    aiPaused,
    aiLoading: pauseLoading,
    onToggleAi: handleToggleAiPause,
    stage: leadStage,
    stageLoading: leadLoading,
    onChangeStage: handleChangeLeadStage,
    canRegisterSale: canRegisterBrandSale,
    onRegisterSale: () => setSaleDialogOpen(true),
    line: lineChip,
    serviceWindow: channel === 'gateway' ? { kind: 'none' } : windowExpired ? { kind: 'closed' } : { kind: 'open', hoursLeft: windowHoursLeft },
    // Owner 2-أ (Dec 14): while Sanad handles the conversation the owner shown is «سند», not the activating admin;
    // this card had kept the raw field (final test, Dec 16). The sale lock itself is unchanged.
    ownerName: currentOwnerLabel(conversation),
    ownerLocked: !!conversation.ownerLocked,
    lockedOwnerName: conversation.ownerModeratorName,
    assignedModeratorId: conversation.assignedModeratorId,
    canManageOwnership: canUnlockOwnership,
    signals: ratingBadge || qcBadge ? <>{ratingBadge}{qcBadge}</> : undefined,
    sanadControl: <SanadControl control={sanadControl} />,
    sanadRail: <SanadControl control={sanadControl} compact />,
  } : null;

  return (
    <div
      className="flex flex-col h-full relative"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files') && !windowExpired) { e.preventDefault(); setDragActive(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragActive(false); }}
      onDrop={handleDrop}
    >
      {/* Drag-to-upload overlay */}
      {dragActive && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-emerald-500/10 border-2 border-dashed border-emerald-500 rounded-lg pointer-events-none">
          <div className="bg-white dark:bg-slate-900 px-4 py-2 rounded-full shadow text-sm font-medium text-emerald-700 dark:text-emerald-300">
            أفلت الملف هنا لإرساله 📎
          </div>
        </div>
      )}
      {/* Header */}
      {/* Beside «ملف العميل» the header is one row — pinned to the pane header's 56px so the two
          bottom borders meet in one line. */}
      <div className={cn('wa-chat-header px-2 sm:px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shrink-0 md:space-y-1', inPanel && 'md:h-14 md:py-0 md:flex md:flex-col md:justify-center')}>
        {/* Row 1 — Mobile compact: Back + Avatar + Name(+phone) + Lead chip + Kebab — single row */}
        <div className="flex md:hidden items-center gap-1.5">
          {showBackButton && (
            <Button variant="ghost" size="icon" className="shrink-0 h-8 w-8 -ms-1" onClick={onBack} title="رجوع" aria-label="رجوع لقائمة المحادثات">
              <ArrowRight className="h-4 w-4" />
            </Button>
          )}
          <div className="relative shrink-0">
            <Avatar className="h-8 w-8">
              <AvatarFallback
                className="text-[10px] font-semibold"
                style={avatarColor({ brandColor: gatewayBrand?.color, channel, seed: conversation.clientPhone || conversation.clientName || conversation.id })}
              >
                {conversation.clientName
                  ? conversation.clientName.slice(0, 2).toUpperCase()
                  : (conversation.clientPhone || '').slice(-2)}
              </AvatarFallback>
            </Avatar>
            {/* Window status indicator — small dot on avatar instead of full badge */}
            <span className={cn(
              'absolute -bottom-0.5 -end-0.5 w-2.5 h-2.5 rounded-full border-2 border-white dark:border-slate-950',
              !windowExpired ? 'bg-emerald-500' : 'bg-red-500'
            )} title={!windowExpired ? 'نافذة مفتوحة' : 'النافذة مغلقة'} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1">
              <h3 className="font-medium text-[13px] truncate leading-tight">
                {conversation.clientName || conversation.clientPhone}
              </h3>
              {channel !== 'cveeez' && (
                <span className={cn('px-1 py-0 rounded text-[8px] font-medium shrink-0', chConfig.badgeClass)}>
                  {channelLabel}
                </span>
              )}
            </div>
            <span dir="ltr" className="text-[10px] text-muted-foreground truncate block leading-tight">
              {conversation.clientPhone || (conversation.clientUsername ? `@${conversation.clientUsername}` : (conversation.phonePending ? 'بدون رقم' : ''))}
            </span>
          </div>
          {/* Lead Stage chip — icon only on mobile */}
          <div className="shrink-0">
            {leadStage ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className={cn(
                      'h-6 px-1.5 text-[10px] gap-0.5 border',
                      LEAD_STAGE_CONFIG[leadStage]?.bgColor,
                      LEAD_STAGE_CONFIG[leadStage]?.color
                    )}
                    disabled={leadLoading}
                    title={LEAD_STAGE_CONFIG[leadStage]?.label || leadStage}
                  >
                    {leadLoading ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <>
                        <span className="max-w-[55px] truncate">{LEAD_STAGE_CONFIG[leadStage]?.label || leadStage}</span>
                        <ChevronDown className="h-2.5 w-2.5 shrink-0" />
                      </>
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {Object.entries(LEAD_STAGE_CONFIG).filter(([key]) => key !== 'new').map(([key, config]) => (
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
            ) : null}
          </div>
          {/* ربط المحادثة بمهمة موجودة */}
          {chConfig.enableTasks && (
            <div className="shrink-0">
              <Button
                variant="outline"
                size="icon"
                className="h-6 w-6 text-violet-600 dark:text-violet-400 border-violet-200 dark:border-violet-800 bg-violet-50 dark:bg-violet-900/20"
                onClick={() => setTaskLinkOpen(true)}
                title="ربط بمهمة موجودة"
              >
                <Link2 className="h-3 w-3" />
              </Button>
            </div>
          )}
          {/* Suggest reply (✨) */}
          <CopilotSuggestButton
            conversationId={conversation.id}
            clientName={conversation.clientName || undefined}
            onUseReply={(t) => { setText(t); inputRef.current?.focus(); }}
            onSendReply={(t) => handleSend(t)}
            compact
          />
          {/* AI toggle */}
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              'h-7 w-7 shrink-0',
              aiPaused
                ? 'text-orange-500 dark:text-orange-400 bg-orange-50 dark:bg-orange-900/20'
                : 'text-emerald-600 dark:text-emerald-400'
            )}
            onClick={handleToggleAiPause}
            disabled={pauseLoading}
            title={aiPaused ? 'تشغيل AI' : 'إيقاف AI'}
          >
            {pauseLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : aiPaused ? <BotOff className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
          </Button>
          {/* Kebab — opens bottom sheet with all secondary actions (tag, transfer, register sale, ...) */}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 -me-1"
            onClick={() => setMoreOpen(true)}
            title="المزيد"
          >
            <MoreVertical className="h-4 w-4" />
          </Button>
        </div>

        {/* Desktop header. Always allowed to wrap: the chat pane's width depends on the panes
            around it (list + «ملف العميل» on xl leave it ~600px), not on the viewport, so a
            viewport-based `lg:flex-nowrap` crushed the identity cluster and its badges spilled
            over the buttons (owner screenshot, Oct-10). When it fits, it is still one row. */}
        <div className="hidden md:flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 min-w-0">
          {/* Left Cluster: Client identity, Avatar, Phone copy, 24h & Brand badge */}
          <div className="flex items-center gap-2.5 min-w-0">
            {showBackButton && (
              <Button variant="ghost" size="icon" className="shrink-0 h-8 w-8" onClick={onBack} title="رجوع" aria-label="رجوع لقائمة المحادثات">
                <ArrowRight className="h-4 w-4" />
              </Button>
            )}
            <div className="relative shrink-0">
              <Avatar className={cn(
                'h-10 w-10',
                !windowExpired && 'ring-2 ring-emerald-500/60 ring-offset-1 ring-offset-background'
              )}>
                <AvatarFallback
                  className="text-xs font-semibold"
                  style={avatarColor({ brandColor: gatewayBrand?.color, channel, seed: conversation.clientPhone || conversation.clientName || conversation.id })}
                >
                  {conversation.clientName
                    ? conversation.clientName.slice(0, 2).toUpperCase()
                    : (conversation.clientPhone || '').slice(-2)}
                </AvatarFallback>
              </Avatar>
              <span className={cn(
                'absolute -bottom-0.5 -end-0.5 w-3 h-3 rounded-full border-2 border-white dark:border-slate-950',
                conversation.status === 'active' ? 'bg-emerald-500' :
                conversation.status === 'waiting' ? 'bg-amber-500' : 'bg-slate-400'
              )} title={conversation.status === 'active' ? 'مفتوحة' : conversation.status === 'waiting' ? 'في انتظار' : 'محلولة'} />
            </div>

            {/* name over phone; the status badges are a separate header item (below) so the
                identity stays as narrow as its longest line. */}
            <div className="min-w-0 flex flex-col">
              <div className="flex items-center gap-1.5 min-w-0">
                <h3 className="font-semibold text-sm truncate text-foreground leading-tight max-w-full">
                  {conversation.clientName || conversation.clientPhone}
                </h3>
                {inPanel && classificationBadge}
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    if (conversation.clientPhone) {
                      navigator.clipboard.writeText(conversation.clientPhone);
                      toast({ title: 'تم نسخ الرقم 📋', description: conversation.clientPhone });
                    }
                  }}
                  // min-h-0: the global 44px button rule made this one line 44px tall and the
                  // whole header 83px (the panel beside it is 56px).
                  className="flex items-center gap-1 min-h-0 hover:text-foreground transition-colors group/copy"
                  title="اضغط لنسخ رقم الهاتف"
                >
                  <Phone className="h-3 w-3 shrink-0 text-slate-400 group-hover/copy:text-emerald-500" />
                  <span dir="ltr" className="font-mono text-[11px]">{conversation.clientPhone || (conversation.clientUsername ? `@${conversation.clientUsername}` : 'بدون رقم')}</span>
                  <Copy className="h-2.5 w-2.5 opacity-0 group-hover/copy:opacity-100 transition-opacity" />
                </button>
                {!inPanel && conversation.assignedModeratorName && (
                  <span className="text-[11px] text-slate-400">· 👤 {conversation.assignedModeratorName}</span>
                )}
              </div>
            </div>
          </div>

          {/* Status badges as their own header item: beside the identity when the row has room,
              never stacked under the name (that cost a whole line of chat height). */}
              {!inPanel && <div className="flex flex-wrap items-center gap-1 min-w-0">
                {(gatewayBrand || channel !== 'cveeez') && lineChip}
                {!windowExpired ? (
                  <Badge variant="outline" className="text-[10px] h-4 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800">
                    24h ✓
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-[10px] h-4 bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300 border-red-200 dark:border-red-800">
                    النافذة مغلقة
                  </Badge>
                )}
                {/* Signals the revamp dropped from the header. They decide how the moderator
                    opens the conversation, so they belong on screen, not behind a menu. */}
                {classificationBadge}
                {ratingBadge}
                {qcBadge}
              </div>}

          {/* AI pill + actions move as ONE block: when the pane is narrow the header becomes
              exactly two rows (identity / controls) instead of three. */}
          <div className="flex shrink-0 items-center gap-1">
          {/* Middle Cluster: Copilot & AI Toggle Pill.
              `flex` (not `lg:flex`) on purpose: the mobile header is md:hidden, so gating this
              at lg left tablets (768–1023px) with NO AI on/off switch and no Co-Pilot at all. */}
          {!inPanel && <div className="flex shrink-0 items-center gap-1 bg-slate-100/80 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-800/80 rounded-full px-2 py-0.5">
            <CopilotSuggestButton
              conversationId={conversation.id}
              clientName={conversation.clientName || undefined}
              onUseReply={(t) => { setText(t); inputRef.current?.focus(); }}
              onSendReply={(t) => handleSend(t)}
            />
            <div className="w-px h-4 bg-slate-300 dark:bg-slate-700" />
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                'h-7 px-2 text-xs gap-1.5 rounded-full transition-all',
                aiPaused
                  ? 'text-orange-600 dark:text-orange-400 hover:bg-orange-100 dark:hover:bg-orange-950/40'
                  : 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-950/40'
              )}
              onClick={handleToggleAiPause}
              disabled={pauseLoading}
              title={aiPaused ? 'تشغيل الـ AI' : 'إيقاف الـ AI مؤقتاً'}
            >
              {pauseLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : aiPaused ? (
                <>
                  <BotOff className="h-3.5 w-3.5" />
                  <span className="hidden min-[1700px]:inline text-[11px]">AI موقوف</span>
                </>
              ) : (
                <>
                  <Bot className="h-3.5 w-3.5" />
                  <span className="hidden min-[1700px]:inline text-[11px]">AI نشط</span>
                </>
              )}
            </Button>
          </div>}

          {/* Right Cluster: Lead Stage, Register Sale, Client Info, More Actions */}
          <div className="flex items-center gap-1 shrink-0">
            {!inPanel && leadStage ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className={cn(
                      'h-8 px-2.5 text-xs gap-1.5 font-medium border rounded-lg transition-all',
                      LEAD_STAGE_CONFIG[leadStage]?.bgColor,
                      LEAD_STAGE_CONFIG[leadStage]?.color
                    )}
                    disabled={leadLoading}
                  >
                    {leadLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <>
                        <span className="h-2 w-2 rounded-full bg-current" />
                        <span>{LEAD_STAGE_CONFIG[leadStage]?.label || leadStage}</span>
                        <ChevronDown className="h-3 w-3 opacity-60" />
                      </>
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  {Object.entries(LEAD_STAGE_CONFIG).filter(([key]) => key !== 'new').map(([key, config]) => (
                    <DropdownMenuItem
                      key={key}
                      onClick={() => handleChangeLeadStage(key)}
                      className={cn('text-xs flex items-center justify-between cursor-pointer', key === leadStage && 'font-bold bg-muted', config.color)}
                      disabled={key === leadStage}
                    >
                      <span>{config.label}</span>
                      {key === leadStage && <CheckCircle2 className="h-3.5 w-3.5" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}

            {!inPanel && canRegisterBrandSale && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSaleDialogOpen(true)}
                className="h-8 px-2.5 text-xs gap-1.5 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 rounded-lg font-medium"
              >
                <Banknote className="h-3.5 w-3.5 text-emerald-600" />
                <span>تسجيل بيع</span>
              </Button>
            )}

            {canRegisterBrandSale && (
              <RegisterSaleDialog
                ownsConversation={ownsThisConversation}
                clientName={conversation.clientName || 'غير معروف'}
                clientPhone={conversation.clientPhone || officialSendAddress(conversation)}
                conversationId={conversation.id}
                userId={userId}
                userName={conversation.assignedModeratorName || 'مشرف'}
                policySentAt={conversation.policySentAt}
                channel={channel}
                brandId={conversation.brandId}
                open={saleDialogOpen}
                onOpenChange={setSaleDialogOpen}
                hideTrigger
              />
            )}

            {/* On xl+ these live in «ملف العميل» (portaled below), so the header keeps only the client. */}
            {!inPanel && (
              <ClientInfoPanel
                userId={userId}
                currentOwner={currentOwnerLabel(conversation)}
                conversationId={conversation.id}
                channel={channel}
                linkedTaskId={linkedTaskId}
                qcScore={convQc?.score ?? null}
                source={conversation.source}
                fromAd={!!conversation.ctwaClid}
              />
            )}

            {!inPanel && <InternalNotes conversationId={conversation.id} userId={userId} channel={channel} />}

            {!inPanel && canUnlockOwnership && (
              <TransferDialog
                conversationId={conversation.id}
                currentModeratorId={conversation.assignedModeratorId}
                channel={channel}
              />
            )}

            {!inPanel && conversation.ownerLocked && canUnlockOwnership && (
              <UnlockOwnershipButton
                conversationId={conversation.id}
                ownerName={conversation.ownerModeratorName}
                channel={channel}
              />
            )}

            {/* More Actions Dropdown (Desktop) */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 rounded-lg text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                  title="المزيد من الإجراءات"
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56 p-1.5 space-y-1">
                {/* Tag submenu — the ONLY caller of `updateTags`. `completed` fires the CAPI
                    Purchase + the client feedback request, so this is a revenue path, not a label. */}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="text-xs flex items-center gap-2 py-1.5 cursor-pointer">
                    <Tag className="h-3.5 w-3.5 text-slate-500" />
                    <span>التصنيف{leadStage && LEAD_STAGE_CONFIG[leadStage] ? ` — ${LEAD_STAGE_CONFIG[leadStage].label}` : ''}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-52">
                    {CLASSIFY_STAGES.map(key => (
                      <DropdownMenuItem
                        key={key}
                        onClick={() => handleChangeLeadStage(key)}
                        disabled={leadLoading || key === leadStage}
                        className={cn('text-xs flex items-center justify-between cursor-pointer', LEAD_STAGE_CONFIG[key].color, key === leadStage && 'font-bold bg-muted')}
                      >
                        <span>{LEAD_STAGE_CONFIG[key].label}</span>
                        {key === leadStage && <CheckCircle2 className="h-3.5 w-3.5" />}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    {[URGENT_TAG, ...(channel === 'cveeez' ? [DELIVERED_TAG] : [])].map(tag => (
                      <DropdownMenuItem
                        key={tag.id}
                        onSelect={(e) => { e.preventDefault(); handleToggleTag(tag.id); }}
                        disabled={!!tagSaving}
                        className={cn('text-xs flex items-center justify-between cursor-pointer', conversation?.tags?.includes(tag.id) && 'font-bold bg-muted')}
                      >
                        <span>{tag.label}</span>
                        {tagSaving === tag.id
                          ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          : conversation?.tags?.includes(tag.id) && <CheckCircle2 className="h-3.5 w-3.5" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>

                <DropdownMenuItem
                  onClick={() => setSearchOpen(!searchOpen)}
                  className="text-xs flex items-center gap-2 py-1.5 cursor-pointer"
                >
                  <Search className="h-3.5 w-3.5 text-slate-500" />
                  <span>بحث في الرسائل</span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={handleAiSuggest}
                  disabled={aiLoading}
                  className="text-xs flex items-center gap-2 py-1.5 cursor-pointer"
                >
                  {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-purple-500" />}
                  <span>اقتراح رد ذكي</span>
                </DropdownMenuItem>

                {chConfig.enableTasks && (
                  <DropdownMenuItem
                    onClick={() => setTaskLinkOpen(true)}
                    className="text-xs flex items-center gap-2 py-1.5 cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5 text-violet-500" />
                    <span>ربط بمهمة</span>
                  </DropdownMenuItem>
                )}

                {chConfig.enableTasks && linkedTaskId && (
                  <DropdownMenuItem
                    onClick={() => router.push(`/dashboard/tasks/${linkedTaskId}`)}
                    className="text-xs flex items-center gap-2 py-1.5 cursor-pointer"
                  >
                    <ClipboardList className="h-3.5 w-3.5 text-violet-500" />
                    <span>فتح المهمة المربوطة</span>
                  </DropdownMenuItem>
                )}

                <DropdownMenuItem
                  onClick={handleExtractInfo}
                  disabled={extractLoading}
                  className="text-xs flex items-center gap-2 py-1.5 cursor-pointer"
                >
                  {extractLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserSearch className="h-3.5 w-3.5 text-blue-500" />}
                  <span>استخراج بيانات العميل</span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={handleSummarize}
                  disabled={summaryLoading || !messages.length}
                  className="text-xs flex items-center gap-2 py-1.5 cursor-pointer"
                >
                  {summaryLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5 text-indigo-500" />}
                  <span>ملخص المحادثة</span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={handleConvQc}
                  disabled={convQcLoading || messages.length < 2}
                  className="text-xs flex items-center gap-2 py-1.5 cursor-pointer"
                >
                  {convQcLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5 text-indigo-500" />}
                  <span>تقييم جودة المحادثة (QC)</span>
                </DropdownMenuItem>

                {conversation.assignedToAi && (
                  <DropdownMenuItem
                    onClick={handleTransferFromAi}
                    disabled={transferFromAiLoading}
                    className="text-xs flex items-center gap-2 py-1.5 cursor-pointer text-emerald-600 dark:text-emerald-400"
                  >
                    {transferFromAiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserCheck className="h-3.5 w-3.5" />}
                    <span>استلام المحادثة من الـ AI</span>
                  </DropdownMenuItem>
                )}

                <DropdownMenuItem
                  onClick={handleDownloadConversation}
                  disabled={downloadLoading}
                  className="text-xs flex items-center gap-2 py-1.5 cursor-pointer"
                >
                  {downloadLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5 text-teal-500" />}
                  <span>تحميل المحادثة PDF</span>
                </DropdownMenuItem>

                <div className="h-px bg-slate-100 dark:bg-slate-800 my-1" />

                {/* Submenu for Conversation Status */}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="text-xs flex items-center gap-2 py-1.5 cursor-pointer">
                    <span className="h-2 w-2 rounded-full bg-slate-400" />
                    <span>حالة المحادثة ({conversation?.status === 'active' ? 'مفتوحة' : conversation?.status === 'waiting' ? 'انتظار' : 'محلولة'})</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-36">
                    <DropdownMenuItem
                      onClick={async () => {
                        await apiFetch(chConfig.conversationsEndpoint, {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ conversationId: conversation?.id, action: 'updateStatus', status: 'active' }),
                        });
                      }}
                      className={cn('text-xs cursor-pointer', conversation?.status === 'active' && 'font-bold bg-muted')}
                    >
                      🟢 مفتوحة
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={async () => {
                        await apiFetch(chConfig.conversationsEndpoint, {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ conversationId: conversation?.id, action: 'updateStatus', status: 'waiting' }),
                        });
                      }}
                      className={cn('text-xs cursor-pointer', conversation?.status === 'waiting' && 'font-bold bg-muted')}
                    >
                      🟡 في انتظار
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={async () => {
                        await apiFetch(chConfig.conversationsEndpoint, {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ conversationId: conversation?.id, action: 'updateStatus', status: 'resolved' }),
                        });
                      }}
                      className={cn('text-xs cursor-pointer', conversation?.status === 'resolved' && 'font-bold bg-muted')}
                    >
                      ⚫ محلولة
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>

                <div className="h-px bg-slate-100 dark:bg-slate-800 my-1" />

                <DropdownMenuItem
                  onClick={handleDeleteConversation}
                  disabled={deleteLoading}
                  className="text-xs flex items-center gap-2 py-1.5 cursor-pointer text-red-600 dark:text-red-400 focus:bg-red-50 dark:focus:bg-red-950/40"
                >
                  {deleteLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  <span>أرشفة المحادثة</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          </div>
        </div>
      </div>

      {/* The header's controls, rendered inside «ملف العميل» (open → cards, folded → icon rail). */}
      {!inPanel && channel === 'gateway' && <div className="shrink-0 px-3"><SanadControl control={sanadControl} /></div>}
      {sideControls && c360Slots.card && createPortal(<SideControlsCard {...sideControls} />, c360Slots.card)}
      {sideControls && c360Slots.rail && createPortal(<SideControlsRail {...sideControls} />, c360Slots.rail)}

      {/* Co-Pilot Mistake Guard — shown when moderator's draft has warnings */}
      <MistakeGuardBanner
        open={guardWarnings.length > 0 && guardPendingText !== null}
        warnings={guardWarnings}
        blocking={guardBlocking}
        onConfirmSend={() => {
          const pending = guardPendingText;
          setGuardWarnings([]);
          setGuardBlocking(false);
          setGuardPendingText(null);
          if (pending) {
            handleSend(pending, { bypassGuard: true });
          }
        }}
        onCancel={() => {
          setGuardWarnings([]);
          setGuardBlocking(false);
          setGuardPendingText(null);
        }}
      />

      {/* AI Suggestion Bar */}
      {chatFeatures.aiSuggestions && aiSuggestion && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-start gap-2 px-2 sm:px-3 py-2 border-b border-purple-200 dark:border-purple-800/50 bg-purple-50 dark:bg-purple-900/20 shrink-0">
          <div className="flex items-start gap-2 flex-1 min-w-0">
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
          </div>
          <div className="flex items-center gap-1 shrink-0 self-end sm:self-start">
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

      {/* Suggested Media (from media library based on client message) */}
      {conversation?.suggestedMediaUrl && conversation?.suggestedMediaId && channel !== 'gateway' && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-pink-200 dark:border-pink-800/50 bg-pink-50 dark:bg-pink-900/20 shrink-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={conversation.suggestedMediaUrl} alt="" className="h-12 w-12 object-cover rounded shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-[11px] text-pink-700 dark:text-pink-300 font-medium">💡 صورة مقترحة من المكتبة</p>
            <p className="text-xs text-pink-900 dark:text-pink-100 truncate">{conversation.suggestedMediaName}</p>
          </div>
          <Button
            size="sm"
            className="h-7 text-xs bg-pink-600 hover:bg-pink-700 shrink-0"
            onClick={async () => {
              const mediaId = conversation.suggestedMediaId;
              if (!mediaId) return;
              try {
                const { getAuth } = await import('firebase/auth');
                const token = await getAuth().currentUser?.getIdToken();
                if (!token) { toast({ title: 'يرجى تسجيل الدخول', variant: 'destructive' }); return; }
                const res = await apiFetch('/api/whatsapp/send-from-library', {
                  method: 'POST',
                  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    mediaLibraryId: mediaId,
                    to: officialSendAddress(conversation),
                  }),
                });
                if (!res.ok) {
                  const data = await res.json();
                  toast({ title: `فشل الإرسال: ${data.error || res.status}`, variant: 'destructive' });
                }
              } catch (err) {
                toast({ title: `خطأ: ${err instanceof Error ? err.message : err}`, variant: 'destructive' });
              }
            }}
          >
            إرسال
          </Button>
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
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 text-[11px]">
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
        <div className="mx-2 sm:mx-3 my-2 p-2.5 sm:p-3 bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-lg text-sm animate-in fade-in slide-in-from-top-2 shrink-0 max-h-[35dvh] overflow-y-auto">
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

      {/* a11y: visually-hidden polite live region — screen readers announce new
          inbound messages (text set by the messages listener on hasNewInbound). */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {srAnnouncement}
      </div>

      {/* Messages */}
      <ScrollArea ref={scrollRef} data-ds-redesign className="flex-1 bg-background">
        {loading ? (
          <div className="p-4 space-y-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className={cn('flex', i % 2 === 0 ? 'justify-start' : 'justify-end')}>
                <Skeleton className="h-12 w-48 rounded-lg" />
              </div>
            ))}
          </div>
        ) : messages.length === 0 && loadError ? (
          <div className="flex flex-col items-center justify-center h-full text-danger text-sm py-20 gap-1 text-center">
            <span className="font-medium">تعذّر تحميل الرسائل</span>
            <span className="text-xs text-text-muted">{loadError}</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-text-muted text-sm py-20 gap-3">
            <span>لا توجد رسائل</span>
            {channel === 'gateway' && (
              <Button variant="outline" size="sm" className="text-xs gap-1.5" onClick={handleImportHistory} disabled={importingHistory}>
                {importingHistory ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {importingHistory ? 'جاري الاستيراد…' : 'استيراد المحادثة القديمة من واتساب'}
              </Button>
            )}
          </div>
        ) : (
          <div className="p-3 space-y-1 overflow-x-hidden">
            {channel === 'gateway' && (
              <div className="flex justify-center py-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="text-xs gap-1.5 bg-surface"
                  onClick={handleImportHistory}
                  disabled={importingHistory}
                  title="جلب الرسائل الأقدم من هذه المحادثة مباشرة من واتساب"
                >
                  {importingHistory ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  {importingHistory ? 'جاري الاستيراد…' : 'استيراد الرسائل القديمة من واتساب'}
                </Button>
              </div>
            )}
            {messages.length >= messageLimit && (
              <div className="flex justify-center py-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs text-text-muted"
                  onClick={loadOlderMessages}
                >
                  <ChevronUp className="h-3.5 w-3.5 me-1" />
                  تحميل رسائل أقدم
                </Button>
              </div>
            )}
            {groupedMessages.map((group) => (
              <div key={group.date}>
                {/* Date separator */}
                <div className="flex justify-center my-3 sticky top-2 z-10">
                  <span className="text-xs font-medium bg-surface/90 text-text-muted px-3.5 py-1 rounded-full shadow-sm border border-border/80 backdrop-blur-sm select-none">
                    {group.date}
                  </span>
                </div>
                {/* Messages */}
                {group.messages.map((msg, msgIdx) => {
                  const showAvatar = msg.direction === 'inbound' && (
                    msgIdx === 0 ||
                    group.messages[msgIdx - 1]?.direction !== 'inbound'
                  );
                  const tone = getBubbleClasses({ direction: msg.direction, sentBy: msg.sentBy });
                  const { replyToMessageId, replyToKey, replyToDirection, replyToPreview } = msg.content;
                  const target = (replyToMessageId ? replyTargets.get(`id:${replyToMessageId}`) : undefined)
                    ?? (replyToKey ? replyTargets.get(`key:${replyToKey}`) : undefined);
                  // The loaded target knows its own side; the stored direction is only a guess from WAHA's participant.
                  const direction = target?.direction || replyToDirection;
                  const quoteAuthor = direction === 'inbound' ? conversation.clientName : direction === 'outbound' ? 'أنت' : null;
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
                              <AvatarFallback
                                className="text-[10px] font-semibold"
                                style={avatarColor({ brandColor: gatewayBrand?.color, channel, seed: conversation.clientPhone || conversation.clientName || conversation.id })}
                              >
                                {conversation.clientName
                                  ? conversation.clientName.slice(0, 2).toUpperCase()
                                  : (conversation.clientPhone || '').slice(-2)}
                              </AvatarFallback>
                            </Avatar>
                          ) : null}
                        </div>
                      )}
                      <div
                        className={cn(
                          'wa-bubble px-3.5 py-2 max-w-[85%] sm:max-w-[78%] md:max-w-[70%] break-words overflow-hidden transition-all duration-150',
                          // Gateway INBOUND bubbles keep the brand tint (R4: a different colour from the
                          // official line's incoming bubble); everything else follows the approved tones.
                          msg.direction === 'inbound' && gatewayBrand
                            ? cn(gatewayBrand.bubbleClass, 'text-text border border-border/40 rounded-2xl rounded-ss-sm shadow-sm')
                            : tone.bubbleClass,
                          searchResults.some(r => r.id === msg.id) && 'ring-1 ring-warning/60',
                          searchResults[searchIndex]?.id === msg.id && 'ring-2 ring-warning bg-warning/10',
                        )}
                        style={{
                          wordBreak: 'break-word',
                          overflowWrap: 'anywhere',
                          // Owner-added (runtime) brands have no compiled Tailwind bubbleClass → tint inline.
                          ...(msg.direction === 'inbound' && gatewayBrand && !gatewayBrand.isSeed
                            ? { backgroundColor: `${gatewayBrand.color}22` }
                            : {}),
                        }}
                      >
                        {/* AI message badge + rating buttons */}
                        {msg.direction === 'outbound' && (msg.sentBy === 'ai-auto-reply' || msg.sentBy === 'ai-hybrid-reply') && (
                          <div className="flex items-center justify-between gap-1 mb-0.5 text-[10px] text-primary font-bold bg-primary/10 rounded-md">
                            <span className="flex items-center gap-1">
                              <Bot className="w-3 h-3" />
                              {msg.sentBy === 'ai-hybrid-reply' ? 'رد AI هجين' : 'رد AI تلقائي'}
                              {msg.aiProvider && (
                                <span className="px-1 rounded bg-primary/10 text-primary">
                                  {AI_PROVIDER_LABELS[msg.aiProvider] || msg.aiProvider}
                                </span>
                              )}
                            </span>
                            <div className="flex items-center gap-0.5 opacity-70 hover:opacity-100 transition-opacity">
                              <button
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  try {
                                    const { getAuth: getAu } = await import('firebase/auth');
                                    const idToken = await getAu().currentUser?.getIdToken();
                                    if (!idToken) return;
                                    // find prior inbound message as the trigger
                                    const idx = messages.findIndex(m => m.id === msg.id);
                                    const prior = idx > 0 ? messages.slice(0, idx).reverse().find(m => m.direction === 'inbound') : null;
                                    await apiFetch('/api/whatsapp/ai-rating', {
                                      method: 'POST',
                                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
                                      body: JSON.stringify({
                                        messageId: msg.id,
                                        conversationId: conversation.id,
                                        rating: 'up',
                                        aiReply: msg.content?.text || '',
                                        triggerMessage: prior?.content?.text || '',
                                      }),
                                    });
                                    toast({ title: '👍 تم تقييم الرد كجيد', description: 'AI هيتعلم من ده' });
                                  } catch { /* silent */ }
                                }}
                                className="p-0.5 rounded hover:bg-primary/10"
                                title="رد جيد — استخدمه كمثال"
                              >
                                👍
                              </button>
                              <button
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  const reason = prompt('ليه الرد ده مش كويس؟ (اختياري)') || '';
                                  try {
                                    const { getAuth: getAu } = await import('firebase/auth');
                                    const idToken = await getAu().currentUser?.getIdToken();
                                    if (!idToken) return;
                                    const idx = messages.findIndex(m => m.id === msg.id);
                                    const prior = idx > 0 ? messages.slice(0, idx).reverse().find(m => m.direction === 'inbound') : null;
                                    await apiFetch('/api/whatsapp/ai-rating', {
                                      method: 'POST',
                                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
                                      body: JSON.stringify({
                                        messageId: msg.id,
                                        conversationId: conversation.id,
                                        rating: 'down',
                                        reason,
                                        aiReply: msg.content?.text || '',
                                        triggerMessage: prior?.content?.text || '',
                                      }),
                                    });
                                    toast({ title: '👎 تم تسجيل الرد كسيء', description: 'AI هيتجنب الأسلوب ده' });
                                  } catch { /* silent */ }
                                }}
                                className="p-0.5 rounded hover:bg-danger/10"
                                title="رد سيء — AI يتجنب الأسلوب ده"
                              >
                                👎
                              </button>
                            </div>
                          </div>
                        )}
                        {/* System message badge */}
                        {msg.direction === 'outbound' && msg.sentBy === 'escalation-system' && (
                          <div className="flex items-center gap-1 mb-0.5 text-[10px] text-warning font-medium bg-warning/10 border border-warning/30 rounded-full">
                            <span>🔄 رسالة نظام</span>
                          </div>
                        )}
                        {/* Sender name (which moderator/admin sent this) */}
                        {msg.direction === 'outbound' && msg.sentByName && msg.sentBy !== 'ai-auto-reply' && msg.sentBy !== 'ai-hybrid-reply' && msg.sentBy !== 'escalation-system' && (
                          <p className="text-[10px] font-medium text-primary-foreground/75 mb-0.5">👤 {msg.sentByName}</p>
                        )}
                        {msg.direction === 'inbound' && msg.metadata?.profileName && (
                          <p className="text-xs font-medium text-primary mb-0.5">
                            {msg.metadata.profileName}
                          </p>
                        )}
                        {(replyToMessageId || replyToKey) && (
                          <div
                            className={cn(
                              'rounded-lg px-2 py-1 mb-1 border-s-2 border-current text-[11px] cursor-pointer',
                              tone.onPrimary ? 'bg-primary-foreground/15 hover:bg-primary-foreground/25' : 'bg-muted/60 hover:bg-muted',
                            )}
                            onClick={() => {
                              const id = target?.id ?? replyToMessageId;
                              if (!id) return;
                              const el = document.querySelector(`[data-msg-id="${CSS.escape(id)}"]`);
                              el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            }}
                          >
                            {quoteAuthor && <span className="font-medium text-inherit">{quoteAuthor}</span>}
                            <p className="truncate text-inherit opacity-75">{replyToPreview || replyPreview(target)}</p>
                          </div>
                        )}
                        <MessageContent msg={msg} channel={channel} canViewPrivate={currentUser?.role === 'admin'} />
                        {/* Translate button for inbound messages with non-Arabic text */}
                        {msg.direction === 'inbound' && msg.content.text && /[a-zA-Z]{3,}/.test(msg.content.text) && !translations[msg.id] && (
                          <button
                            onClick={() => handleTranslate(msg.id, msg.content.text!)}
                            className="text-[9px] text-primary hover:text-primary mt-0.5"
                          >
                            🌍 ترجم
                          </button>
                        )}
                        {translations[msg.id] && (
                          <p className="text-[10px] text-inherit mt-1 border-t border-current pt-1 italic">
                            {translations[msg.id]}
                          </p>
                        )}
                        <div className={cn("flex items-center justify-end gap-1 mt-0.5", tone.metaClass)}>
                          <span className={cn("text-[10px] tabular-nums", tone.metaClass)}>
                            {formatMessageTime(msg.timestamp)}
                          </span>
                          {starredMessageIds.has(msg.id) && <Star className="h-2.5 w-2.5 fill-warning text-warning" />}
                          {msg.direction === 'outbound' && <StatusIcon status={msg.status} onPrimary={tone.onPrimary} />}
                        </div>
                        {msg.status === 'failed' && msg.metadata?.errorMessage && (
                          <div className={cn('text-[10px] mt-0.5 flex items-center gap-1', tone.onPrimary ? 'text-red-200' : 'text-danger')}>
                            <AlertCircle className="h-2.5 w-2.5 shrink-0" />
                            <span>{msg.metadata.errorCode}: {msg.metadata.errorMessage}</span>
                          </div>
                        )}
                      </div>
                      {/* Reaction badge (WhatsApp-style) — small pill overhanging the bubble's bottom corner */}
                      {reactionsByMsgId[msg.id] && (
                        <span
                          className={cn(
                            'absolute -bottom-2 z-20 flex items-center justify-center h-5 min-w-[20px] px-1 text-xs leading-none rounded-full bg-surface border border-border shadow-sm',
                            msg.direction === 'inbound' ? 'right-3' : 'left-3'
                          )}
                          title="تفاعل"
                        >
                          {reactionsByMsgId[msg.id]}
                        </span>
                      )}
                      {/* Reply & Reaction buttons — visible on hover */}
                      <div className={cn(
                        'opacity-0 group-hover/msg:opacity-100 transition-opacity absolute top-0 z-10 flex items-center gap-0.5 bg-surface rounded-full shadow-md px-1 py-0.5',
                        msg.direction === 'inbound' ? 'right-2' : 'left-2'
                      )}>
                        <button
                          onClick={() => setReplyTo(msg)}
                          className="hover:bg-muted/50 rounded-full p-1"
                          title="رد على هذه الرسالة"
                        >
                          <Reply className="h-3 w-3 text-text-muted" />
                        </button>
                        <Popover>
                          <PopoverTrigger asChild>
                            <button
                              className="hover:bg-muted/50 rounded-full p-1 text-xs"
                              title="تفاعل"
                            >
                              😊
                            </button>
                          </PopoverTrigger>
                          <PopoverContent className="w-auto p-1" align="center">
                            <div className="flex items-center gap-0.5">
                              {['👍', '❤️', '😂', '😮', '😢', '🙏'].map((emo) => (
                                <button
                                  key={emo}
                                  onClick={() => handleReaction(msg, emo)}
                                  className="text-lg hover:bg-muted/50 rounded-full p-1 leading-none"
                                >
                                  {emo}
                                </button>
                              ))}
                            </div>
                          </PopoverContent>
                        </Popover>
                        {msg.direction === 'outbound' && (
                          <button
                            onClick={() => { setReplyTo(msg); setText('تصحيح: '); setTimeout(() => inputRef.current?.focus(), 0); }}
                            className="hover:bg-muted/50 rounded-full p-1"
                            title="إرسال تصحيح للعميل (رسالة جديدة — واتساب لا يسمح بتعديل المُرسَل)"
                          >
                            ✏️
                          </button>
                        )}
                        {msg.direction === 'outbound' && msg.content.text && (
                          <button
                            onClick={() => handleStar(msg)}
                            className={cn(
                              'hover:bg-muted/50 rounded-full p-1',
                              starredMessageIds.has(msg.id) && 'text-warning'
                            )}
                            title={starredMessageIds.has(msg.id) ? 'إلغاء التعلم من هذا الرد' : 'علّم الـ AI يتعلم من هذا الرد'}
                          >
                            <Star className={cn('h-3 w-3', starredMessageIds.has(msg.id) ? 'fill-warning text-warning' : 'text-text-muted')} />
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
      <div data-ds-redesign className="border-t border-border bg-surface text-foreground shrink-0">
        {/* Reply preview bar */}
        {replyTo && (
          <div className="flex items-center gap-2 px-3 py-2 border-b bg-primary/10 animate-in slide-in-from-bottom-2">
            <div className="w-1 h-8 bg-primary rounded-full shrink-0" />
            <div className="flex-1 min-w-0">
              <span className="text-xs font-medium text-primary">
                {replyTo.direction === 'inbound' ? conversation.clientName : 'أنت'}
              </span>
              <p className="text-xs text-text-muted truncate">
                {replyPreview(replyTo)}
              </p>
            </div>
            <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" onClick={() => setReplyTo(null)}>
              <X className="h-3 w-3" />
            </Button>
          </div>
        )}
        {/* A funnel client who paid and is waiting for their file. */}
        {(conversation as { awaitingPaymentReview?: boolean })?.awaitingPaymentReview === true && (
          <FunnelUnlockBanner
            conversationId={conversation.id}
            expectedPriceEgp={(conversation as { previewPriceEgp?: number })?.previewPriceEgp}
          />
        )}
        {/* Window expired warning */}
        {windowExpired && (
          <div className="flex items-center gap-2 px-3 py-2 bg-warning/10 border-b border-warning">
            <AlertCircle className="h-4 w-4 text-warning shrink-0" />
            <span className="text-xs text-warning">
              نافذة الـ 24 ساعة انتهت — لا يمكن إرسال رسائل نصية. استخدم قالب (Template) للتواصل مع العميل.
            </span>
          </div>
        )}
        {/* Floating toolbar — desktop / tablet (sm+) shows full bar; mobile shows compact + plus button */}
        <div className="wa-composer-toolbar flex items-center justify-center gap-1 px-2 sm:px-3 pt-1.5 pb-0.5">
          {/* Mobile compact toolbar (xs only) */}
          <div className="flex sm:hidden items-center gap-0.5 bg-muted/50 border border-border backdrop-blur-md rounded-full px-2 py-0.5 shadow-sm">
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 h-10 w-10 rounded-full text-primary hover:bg-primary/10 transition-all active:scale-95"
              onClick={() => setComposerToolsOpen(true)}
              disabled={sending}
              title="المزيد من الأدوات"
            >
              <Plus className="h-5 w-5" />
            </Button>
            <div className="w-px h-5 bg-border" />
            {/* Emoji always quick-access on mobile */}
            <div className="relative" ref={emojiPickerMobileRef}>
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0 h-10 w-10 rounded-full text-warning hover:text-warning hover:bg-warning/10 transition-all active:scale-95"
                onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                disabled={sending || windowExpired}
                title="إيموجي"
              >
                <Smile className="h-5 w-5" />
              </Button>
              {showEmojiPicker && (
                <div className="absolute bottom-full mb-2 end-0 z-50 max-w-[calc(100vw-1rem)]">
                  <LazyEmojiPicker onSelect={handleEmojiSelect} />
                </div>
              )}
            </div>
            <div className="w-px h-5 bg-border" />
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 h-10 w-10 rounded-full text-text-muted hover:text-text-muted hover:bg-muted/50 transition-all active:scale-95"
              onClick={() => fileInputRef.current?.click()}
              disabled={sending || windowExpired}
              title="إرسال ملف / صورة / فيديو"
            >
              <Paperclip className="h-5 w-5" />
            </Button>
          </div>
          {/* Desktop / tablet toolbar (sm+) */}
          <div className="hidden sm:flex items-center gap-1 bg-muted/50 border border-border/80 backdrop-blur-md rounded-full px-2.5 py-1 shadow-sm flex-wrap justify-center max-w-full">
            {/* ✨ moves here from the header once «ملف العميل» holds the header's controls. */}
            {inPanel && (
              <>
                <CopilotSuggestButton
                  conversationId={conversation.id}
                  clientName={conversation.clientName || undefined}
                  onUseReply={(t) => { setText(t); inputRef.current?.focus(); }}
                  onSendReply={(t) => handleSend(t)}
                  dropUp
                />
                <div className="w-px h-4 bg-border mx-0.5" />
              </>
            )}
            <TemplateSendPicker onSendTemplate={handleSendTemplate} disabled={sending} channel={channel} />
            <div className="w-px h-4 bg-border mx-0.5" />
            {/* Emoji Picker */}
            <div className="relative" ref={emojiPickerRef}>
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0 h-8 w-8 rounded-full text-warning hover:text-warning hover:bg-warning/10 transition-all active:scale-95"
                onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                disabled={sending || windowExpired}
                title="إيموجي"
              >
                <Smile className="h-4 w-4" />
              </Button>
              {showEmojiPicker && (
                <div className="absolute bottom-full mb-2 end-0 z-50 max-w-[calc(100vw-1rem)]">
                  <LazyEmojiPicker onSelect={handleEmojiSelect} />
                </div>
              )}
            </div>
            <div className="w-px h-4 bg-border mx-0.5" />
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 h-8 w-8 rounded-full text-text-muted hover:text-text-muted hover:bg-muted/50 transition-all active:scale-95"
              onClick={() => fileInputRef.current?.click()}
              disabled={sending || windowExpired}
              title="إرسال ملف / صورة / فيديو"
            >
              <Paperclip className="h-4 w-4" />
            </Button>
            <div className="w-px h-4 bg-border mx-0.5" />
            <QuickReplies
              onSelect={(t) => setText(t)}
              onSend={(t) => handleSend(t)}
              disabled={!chatFeatures.quickReplies || sending || windowExpired}
              scope={brandScope}
            />
            <div className="w-px h-4 bg-border mx-0.5" />
            <ListMessageBuilder onSend={handleSendList} disabled={sending || windowExpired} />
            <div className="w-px h-4 bg-border mx-0.5" />
            <CtaUrlButton onSend={handleSendCtaUrl} disabled={sending || windowExpired} />
            <div className="w-px h-4 bg-border mx-0.5" />
            {/* Media library: official → shared 'global' lib via the Cloud number; gateway → the
                brand's PRIVATE lib, delivered through WAHA (/api/waha/send-media); Messenger → the
                page brand's catalog, delivered by the page (/api/messenger/send-from-library). */}
            <MediaLibrary
              conversationPhone={officialSendAddress(conversation)}
              disabled={!chatFeatures.mediaLibrary || sending || windowExpired}
              scope={brandScope}
              catalogScope={saleBrand.id}
              gatewayConversationId={channel === 'gateway' ? conversation.id : undefined}
              messengerConversationId={channel === 'messenger' ? conversation.id : undefined}
            />
            <div className="w-px h-4 bg-border mx-0.5" />
            {/* #16 — Create task from this conversation (visible to all roles incl. admin) */}
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 h-8 w-8 rounded-full text-primary hover:text-primary hover:bg-primary/10 transition-all active:scale-95"
              onClick={() => {
                const convoText = messages
                  .slice(-60)
                  .map(m => `${m.direction === 'inbound' ? 'العميل' : 'نحن'}: ${m.content?.text || m.content?.caption || m.content?.transcription || ''}`)
                  .filter(l => l.split(': ')[1])
                  .join('\n');
                try {
                  sessionStorage.setItem('cveeez_task_prefill', JSON.stringify({
                    conversationText: convoText,
                    clientName: conversation.clientName || '',
                    clientPhone: conversation.clientPhone || '',
                  }));
                } catch { /* ignore quota */ }
                window.location.href = '/dashboard/create-task?prefillFromChat=1';
              }}
              title="إنشاء مهمة من المحادثة"
            >
              <ClipboardList className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Mobile-only composer tools bottom sheet */}
        <Sheet open={composerToolsOpen} onOpenChange={setComposerToolsOpen}>
          <SheetContent side="bottom" className="rounded-t-2xl px-3 pb-6 sm:hidden max-h-[70dvh] overflow-y-auto">
            <SheetHeader className="pb-3">
              <SheetTitle className="text-start">أدوات الإرسال</SheetTitle>
            </SheetHeader>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => { setComposerToolsOpen(false); fileInputRef.current?.click(); }}
                disabled={sending || windowExpired}
                className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-lg bg-muted/50 hover:bg-muted/50 disabled:opacity-50"
              >
                <Paperclip className="h-6 w-6 text-text-muted" />
                <span className="text-xs">ملف / صورة</span>
              </button>
              <div className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-lg bg-primary/10">
                <TemplateSendPicker onSendTemplate={handleSendTemplate} disabled={sending} channel={channel} />
                <span className="text-xs">قوالب (Templates)</span>
              </div>
              <div className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-lg bg-primary/10">
                <QuickReplies
                  onSelect={(t) => { setText(t); setComposerToolsOpen(false); }}
                  onSend={(t) => { handleSend(t); setComposerToolsOpen(false); }}
                  disabled={!chatFeatures.quickReplies || sending || windowExpired}
                  scope={brandScope}
                />
                <span className="text-xs">ردود سريعة</span>
              </div>
              <div className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-lg bg-warning/10">
                <ListMessageBuilder onSend={async (p) => { await handleSendList(p); setComposerToolsOpen(false); }} disabled={sending || windowExpired} />
                <span className="text-xs">قائمة (List)</span>
              </div>
              <div className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-lg bg-primary/10">
                <CtaUrlButton onSend={async (p) => { await handleSendCtaUrl(p); setComposerToolsOpen(false); }} disabled={sending || windowExpired} />
                <span className="text-xs">زر CTA</span>
              </div>
              <div className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-lg bg-pink-50 dark:bg-pink-900/20">
                <MediaLibrary
                  conversationPhone={officialSendAddress(conversation)}
                  disabled={!chatFeatures.mediaLibrary || sending || windowExpired}
                  scope={brandScope}
                  catalogScope={saleBrand.id}
                  gatewayConversationId={channel === 'gateway' ? conversation.id : undefined}
                  messengerConversationId={channel === 'messenger' ? conversation.id : undefined}
                />
                <span className="text-xs">مكتبة الميديا</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  // #16: build conversation text client-side (no extra reads), stash it,
                  // and open create-task which auto-extracts data+package+payment into a
                  // draft the moderator reviews & confirms.
                  const convoText = messages
                    .slice(-60)
                    .map(m => `${m.direction === 'inbound' ? 'العميل' : 'نحن'}: ${m.content?.text || m.content?.caption || m.content?.transcription || ''}`)
                    .filter(l => l.split(': ')[1])
                    .join('\n');
                  try {
                    sessionStorage.setItem('cveeez_task_prefill', JSON.stringify({
                      conversationText: convoText,
                      clientName: conversation.clientName || '',
                      clientPhone: conversation.clientPhone || '',
                    }));
                  } catch { /* ignore quota */ }
                  setComposerToolsOpen(false);
                  window.location.href = '/dashboard/create-task?prefillFromChat=1';
                }}
                className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-lg bg-primary/10"
              >
                <ClipboardList className="h-5 w-5 text-primary" />
                <span className="text-xs">إنشاء مهمة</span>
              </button>
            </div>
          </SheetContent>
        </Sheet>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,.rar"
          onChange={handleFileUpload}
          className="hidden"
        />
        {/* "/shortcut" quick-reply suggestions — type "/" then a shortcut/title;
            Enter or click expands the reply into the composer. */}
        {slashMatches.length > 0 && (
          <div className="px-2 sm:px-3 pb-1">
            <div className="rounded-lg border border-border bg-surface shadow-sm overflow-hidden max-h-48 overflow-y-auto">
              {slashMatches.map((qr, i) => (
                <button
                  key={qr.id}
                  type="button"
                  onClick={() => { setText(qr.text); inputRef.current?.focus(); }}
                  className="w-full flex items-start gap-2 px-3 py-1.5 text-start hover:bg-muted/50 transition-colors"
                >
                  <span className="text-[11px] font-medium text-primary shrink-0 mt-0.5">
                    {qr.shortcut ? `/${qr.shortcut}` : qr.title}
                    {i === 0 && <span className="ms-1 text-[9px] text-text-muted">⏎</span>}
                  </span>
                  <span className="text-[11px] text-text-muted truncate flex-1">{qr.text}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {/* Input row */}
        <div className="wa-composer flex items-end gap-1.5 sm:gap-2 px-2 sm:px-3 pb-2 pt-1">
          <textarea
            ref={inputRef}
            placeholder={windowExpired ? "النافذة مغلقة — استخدم قالب Template ↑" : "اكتب رسالة... (أو /اختصار)"}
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
            onPaste={handlePaste}
            disabled={sending || windowExpired}
            rows={1}
            className="flex-1 resize-none rounded-2xl border border-border bg-muted/50 px-4 py-2.5 text-base sm:text-sm ring-offset-background text-foreground placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:border-primary transition-all shadow-sm disabled:cursor-not-allowed disabled:opacity-50 max-h-[120px] min-h-[42px]"
          />
          {/* `|| sending` keeps the send control mounted while the request is in flight.
              The composer is now cleared optimistically, so `text` is empty the moment
              the send starts — without this the control swapped straight to the voice
              recorder and the spinner below could never appear, leaving the moderator
              with no sign that anything was happening. */}
          {(text.trim() || sending) ? (
            <div className="flex items-center gap-1 shrink-0">
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setScheduleDialogOpen(true)}
                disabled={!text.trim() || sending || windowExpired}
                className="h-10 w-10 rounded-full text-warning hover:bg-warning/10 transition-transform active:scale-95"
                title="جدولة الرسالة"
              >
                <CalendarClock className="h-4 w-4" />
              </Button>
              <Button
                size="icon"
                onClick={() => handleSend()}
                disabled={!text.trim() || sending || windowExpired}
                className="bg-primary text-primary-foreground hover:bg-primary/90 h-10 w-10 rounded-xl shadow-md shadow-primary/25 transition-transform active:scale-95"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </Button>
            </div>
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
        <DialogContent className="w-[95vw] sm:max-w-[400px] max-h-[85dvh] overflow-y-auto">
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

      {/* ربط المحادثة بمهمة موجودة */}
      {chConfig.enableTasks && conversation && (
        <TaskLinkDialog
          open={taskLinkOpen}
          onOpenChange={setTaskLinkOpen}
          firestore={firestore}
          conversationId={conversation.id}
          clientPhone={conversation.clientPhone ?? undefined}
          onLinked={(id) => setLinkedTaskId(id)}
        />
      )}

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

      {/* Mobile-only: Bottom Sheet with all secondary actions */}
      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent side="bottom" className="h-[85dvh] max-h-[85dvh] overflow-y-auto rounded-t-2xl px-3 md:hidden flex flex-col">
          <SheetHeader className="pb-3 shrink-0">
            <SheetTitle className="text-right">تفاصيل المحادثة</SheetTitle>
          </SheetHeader>
          <div className="space-y-1 pb-6 flex-1">
            {/* AI suggest */}
            <button
              onClick={() => { setMoreOpen(false); handleAiSuggest(); }}
              disabled={aiLoading}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-right"
            >
              {aiLoading ? <Loader2 className="h-5 w-5 animate-spin text-purple-600" /> : <Sparkles className="h-5 w-5 text-purple-600" />}
              <span className="text-sm font-medium flex-1">اقتراح رد ذكي</span>
            </button>
            {/* Summarize */}
            <button
              onClick={() => { setMoreOpen(false); handleSummarize(); }}
              disabled={summaryLoading || !messages.length}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-right"
            >
              {summaryLoading ? <Loader2 className="h-5 w-5 animate-spin text-indigo-500" /> : <FileText className="h-5 w-5 text-indigo-500" />}
              <span className="text-sm font-medium flex-1">ملخص المحادثة</span>
            </button>
            {/* Download conversation (PDF) */}
            <button
              onClick={() => { setMoreOpen(false); handleDownloadConversation(); }}
              disabled={downloadLoading}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-right"
            >
              {downloadLoading ? <Loader2 className="h-5 w-5 animate-spin text-teal-600" /> : <Download className="h-5 w-5 text-teal-600" />}
              <span className="text-sm font-medium flex-1">تحميل المحادثة (PDF)</span>
            </button>
            {/* Extract info */}
            <button
              onClick={() => { setMoreOpen(false); handleExtractInfo(); }}
              disabled={extractLoading}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-right"
            >
              {extractLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <UserSearch className="h-5 w-5" />}
              <span className="text-sm font-medium flex-1">استخراج بيانات العميل</span>
            </button>
            {/* QC trigger */}
            <button
              onClick={() => {
                setMoreOpen(false);
                handleConvQc();
              }}
              disabled={convQcLoading || messages.length < 2}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-right"
            >
              {convQcLoading ? <Loader2 className="h-5 w-5 animate-spin text-indigo-600" /> : <ShieldCheck className="h-5 w-5 text-indigo-600" />}
              <span className="text-sm font-medium flex-1">تقييم المحادثة (QC)</span>
            </button>
            {/* Search messages */}
            <button
              onClick={() => { setMoreOpen(false); setSearchOpen(true); }}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-right"
            >
              <Search className="h-5 w-5" />
              <span className="text-sm font-medium flex-1">بحث في الرسائل</span>
            </button>

            <div className="h-px bg-slate-200 dark:bg-slate-800 my-2" />

            {/* Components with their own dialogs — render their trigger buttons inline as items */}
            <div className="flex items-center gap-3 px-3 py-2 rounded-lg">
              <ClientInfoPanel
                userId={userId}
                currentOwner={currentOwnerLabel(conversation)}
                conversationId={conversation.id}
                channel={channel}
                linkedTaskId={linkedTaskId}
                qcScore={convQc?.score ?? null}
                source={conversation.source}
                fromAd={!!conversation.ctwaClid}
              />
              <span className="text-sm font-medium">معلومات العميل</span>
            </div>
            <div className="flex items-center gap-3 px-3 py-2 rounded-lg">
              <InternalNotes conversationId={conversation.id} userId={userId} channel={channel} />
              <span className="text-sm font-medium">ملاحظات داخلية</span>
            </div>
            <div className="flex items-center gap-3 px-3 py-2 rounded-lg">
              {canUnlockOwnership && (
                <>
                  <TransferDialog
                    conversationId={conversation.id}
                    currentModeratorId={conversation.assignedModeratorId}
                    channel={channel}
                  />
                  <span className="text-sm font-medium">تحويل لموديريتر آخر</span>
                </>
              )}
            </div>
            {conversation.ownerLocked && canUnlockOwnership && (
              <div className="flex items-center gap-3 px-3 py-2 rounded-lg">
                <UnlockOwnershipButton
                  conversationId={conversation.id}
                  ownerName={conversation.ownerModeratorName}
                  channel={channel}
                />
                <span className="text-sm font-medium">فك حصرية المحادثة</span>
              </div>
            )}
            {canRegisterBrandSale && (
              <div className="flex items-center gap-3 px-3 py-2 rounded-lg">
                <RegisterSaleDialog
                  ownsConversation={ownsThisConversation}
                  clientName={conversation.clientName || 'غير معروف'}
                  clientPhone={conversation.clientPhone || officialSendAddress(conversation)}
                  conversationId={conversation.id}
                  userId={userId}
                  userName={conversation.assignedModeratorName || 'مشرف'}
                  policySentAt={conversation.policySentAt}
                  channel={channel}
                  brandId={conversation.brandId}
                />
                <span className="text-sm font-medium">تسجيل بيع</span>
              </div>
            )}
            {conversation.assignedToAi && (
              <button
                onClick={() => { setMoreOpen(false); handleTransferFromAi(); }}
                disabled={transferFromAiLoading}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-violet-50 dark:hover:bg-violet-900/20 disabled:opacity-50 text-right"
              >
                {transferFromAiLoading ? <Loader2 className="h-5 w-5 animate-spin text-violet-600" /> : <span className="text-lg">🙋</span>}
                <span className="text-sm font-medium flex-1 text-violet-700 dark:text-violet-300">نقل من AI لإنسان</span>
              </button>
            )}

            <div className="h-px bg-slate-200 dark:bg-slate-800 my-2" />

            {/* Tags — the sheet never had these; the desktop popover was the only way in,
                and the revamp deleted it, so `completed` (CAPI Purchase + feedback request)
                became unreachable on every screen size. */}
            <div className="px-3 py-2">
              <p className="text-xs text-muted-foreground mb-2 text-right">التصنيف</p>
              <div className="flex flex-wrap gap-1.5">
                {CLASSIFY_STAGES.map(key => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => { setMoreOpen(false); handleChangeLeadStage(key); }}
                    disabled={leadLoading || key === leadStage}
                    className={cn(
                      'text-xs px-2.5 py-1.5 rounded-full border transition-colors disabled:opacity-60',
                      key === leadStage
                        ? cn(LEAD_STAGE_CONFIG[key].bgColor, LEAD_STAGE_CONFIG[key].color, 'border-current font-medium')
                        : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-muted-foreground'
                    )}
                  >
                    {LEAD_STAGE_CONFIG[key].label}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {[URGENT_TAG, ...(channel === 'cveeez' ? [DELIVERED_TAG] : [])].map(tag => (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => handleToggleTag(tag.id)}
                    disabled={!!tagSaving}
                    className={cn(
                      'text-xs px-2.5 py-1.5 rounded-full border transition-colors disabled:opacity-50',
                      conversation?.tags?.includes(tag.id)
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 font-medium'
                        : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-muted-foreground'
                    )}
                  >
                    {tagSaving === tag.id ? '…' : tag.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-px bg-slate-200 dark:bg-slate-800 my-2" />

            {/* Status select */}
            <div className="flex items-center gap-3 px-3 py-2 rounded-lg">
              <span className="text-sm font-medium flex-1 text-right">حالة المحادثة</span>
              <Select
                value={conversation?.status || 'active'}
                onValueChange={async (val) => {
                  await apiFetch(chConfig.conversationsEndpoint, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ conversationId: conversation?.id, action: 'updateStatus', status: val }),
                  });
                  setMoreOpen(false);
                }}
              >
                <SelectTrigger className="h-9 w-32 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">🟢 مفتوحة</SelectItem>
                  <SelectItem value="waiting">🟡 في انتظار</SelectItem>
                  <SelectItem value="resolved">⚫ محلولة</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Delete — destructive */}
            <button
              onClick={() => { setMoreOpen(false); handleDeleteConversation(); }}
              disabled={deleteLoading}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50 text-right text-red-600 dark:text-red-400"
            >
              {deleteLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Trash2 className="h-5 w-5" />}
              <span className="text-sm font-medium flex-1">أرشفة المحادثة</span>
            </button>
          </div>
          <SheetClose className="hidden" />
        </SheetContent>
      </Sheet>

    </div>
  );
}

// Memoized: a snapshot on ANY of the four conversation listeners used to re-render
// this 3,500-line component even when nothing it displays had changed. Relies on
// the page passing a stable `onBack` (useCallback) — see page.tsx.
export const ChatPanel = memo(ChatPanelImpl);
