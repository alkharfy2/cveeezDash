'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useMemo, useEffect, useRef, useDeferredValue, memo } from 'react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Search, MessageSquare, BotOff, Banknote, Plus, Zap, Send, X, Calendar, ChevronDown, SlidersHorizontal } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { cn } from '@/lib/utils';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';
import { resolveBrand } from '@/lib/gateway/brands';
import { avatarColor } from '@/lib/whatsapp/avatar-color';
import { useGatewayBrands } from '@/lib/gateway/use-gateway-brands';
import { isCoverageView, visibilityReason, type OwnableConversation } from '@/lib/whatsapp/ownership';
import { NewConversationDialog } from './new-conversation-dialog';
import { officialSendAddress } from '@/lib/whatsapp/identity';

export interface ConversationItem {
  id: string;
  clientName: string;
  /**
   * ⚠️ ممكن تكون فاضية على قناة البوابة.
   *
   * كان النوع `string` وده كان **كذب على الواقع**: محادثات البوابة اللي عنوانها
   * `@lid` (واتساب مش بيكشف رقمها) مالهاش رقم أصلاً. النوع الكاذب ده كان بيخفي
   * 17 استدعاء غير محمي لـ`clientPhone.replace(...)` في لوحة المحادثة — أول ما
   * محادثة من غير رقم تتفتح كانت هتكسر الشاشة في وش المودريتور.
   */
  clientPhone: string | null;
  /** عنوان الـlid لما مفيش رقم — شوف `buildGatewayLidConversationId`. */
  clientLid?: string | null;
  /**
   * نفس الفكرة على الخط الرسمي: عميل بـ«اسم مستخدم» واتساب ما بيكشفش رقمه،
   * والمعرّف اللي بنرد عليه هو الـBSUID (`src/lib/whatsapp/identity.ts`).
   */
  clientUserId?: string | null;
  clientUsername?: string | null;
  /** مفيش رقم لسه (بوابة lid أو رسمي BSUID) — الشاشة بتعرض بديل بدل الرقم. */
  phonePending?: boolean;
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
  suggestedMediaId?: string;
  suggestedMediaUrl?: string;
  suggestedMediaName?: string;
  // Gateway (WAHA) transport fields — brand drives per-conversation color/label; number = per-number filter.
  brandId?: string;
  channelNumberId?: string;
  channelNumberDisplay?: string;
  /** The AI stood down overnight, sent a holding line, and queued this for the morning. */
  needsMorningReview?: boolean;
  aiStuckReason?: string;
  // ── الملكية الحصرية (سياسة المالك، أغسطس 2026) ──────────────────────────
  // العميل اللي اشترى محادثته بتتقفل على المودريتور اللي باعله.
  // `assignedModerator` (بلا Id) هو الاسم الحقيقي للحقل في Firestore —
  // `assignedModeratorId` فوق مشتق منه في مسار القراءة.
  assignedModerator?: string;
  ownerModerator?: string;
  ownerModeratorName?: string;
  ownerLocked?: boolean;
  /** اتحوّلت من مين (يدوي أو تلقائي بعد خروج صاحبها). */
  transferredFrom?: string;
  transferredFromName?: string;
  // ── التغطية ──────────────────────────────────────────────────────────────
  // الحقول دي كانت ناقصة من النوع خالص، فالصف مكانش عنده أي طريقة يفرّق بين
  // «محادثتي» و«محادثة زميلي ظاهرة لي عشان أغطّي» — المودريتور بيشوف شغل حد
  // تاني من غير ما يعرف إنه شغل حد تاني ولا مين صاحبه.
  needsCoverage?: boolean;
  coveredBy?: string[] | string | null;
  escalated?: boolean;
}

interface ConversationListProps {
  conversations: ConversationItem[];
  loading: boolean;
  selectedId: string | null;
  /** Channel of the selected conversation — doc IDs are bare phone numbers in BOTH
   *  collections, so id alone is ambiguous when a client messaged both numbers. */
  selectedChannel?: WhatsAppChannel | null;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onSelect: (conversation: ConversationItem) => void;
  channelFilter?: 'all' | WhatsAppChannel;
  onChannelFilterChange?: (filter: 'all' | WhatsAppChannel) => void;
  userId?: string;
  /** لازم مع `userId` عشان الصف يحسب سبب الظهور ويرسم شارة «تغطية». */
  userRole?: string;
  currentChannel?: WhatsAppChannel;
  onNewConversation?: (conversationId: string, channel: WhatsAppChannel) => void;
  onQuickReply?: (conversationId: string, phone: string, text: string) => void;
  /** Web-only month filter — null = all/recent, "YYYY-MM" = specific month */
  monthFilter?: string | null;
  onMonthFilterChange?: (monthKey: string | null) => void;
  /** When provided, renders the "my conversations" toggle (moderators only). */
  mineOnly?: boolean;
  onMineOnlyChange?: (value: boolean) => void;
  /** When provided, renders the active-moderator picker (admin only). */
  moderatorOptions?: { id: string; name: string }[];
  selectedModeratorId?: string | null;
  onSelectedModeratorChange?: (id: string | null) => void;
}

const ARABIC_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

function formatMonthLabel(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split('-');
  const m = parseInt(monthStr, 10) - 1;
  return `${ARABIC_MONTHS[m]} ${yearStr}`;
}

function getRecentMonthKeys(count = 12): string[] {
  const out: string[] = [];
  const now = new Date();
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    out.push(`${y}-${m}`);
  }
  return out;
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

// One source of truth for the per-row tag mini-chips. The old inline ternary
// defaulted everything unknown to '❓' — the inquiry emoji — so purchased/
// completed/rated clients were visually mislabeled as inquiries.
// Why the AI handed this conversation to a human overnight (see lib/ai-holding-reply.ts).
// Shown in the row tooltip so the morning shift knows what it is walking into.
const AI_STUCK_LABELS: Record<string, string> = {
  hallucination_guard: 'الـ AI كاد يقول معلومة غلط فاتمنع',
  repeat_loop: 'الـ AI كرر نفسه من غير ما يجاوب',
  low_confidence: 'الـ AI مكانش واثق من الرد',
  no_human_available: 'محتاجة موظف ومحدش كان متاح',
};

const TAG_EMOJI: Record<string, string> = {
  vip: '⭐',
  urgent: '🔥',
  sales: '💰',
  support: '🛟',
  inquiry: '❓',
  purchased: '💳',
  completed: '✅',
  bad_client: '❌',
  rated: '⭐',
};

// Per-category row tint (priority: first match wins). Gives EVERY category a visible
// payoff so a manually-applied vip/urgent/support tag is spotted at a glance — not
// just purchased/completed. Colors mirror the filter-chip palette (ALL_TAGS below).
// Static literals so Tailwind's purge keeps them.
const ROW_TINT: Array<{ tag: string; cls: string }> = [
  { tag: 'bad_client', cls: 'bg-slate-100 dark:bg-slate-800/40 hover:bg-slate-200 dark:hover:bg-slate-800/60' },
  { tag: 'purchased', cls: 'bg-sky-50 dark:bg-sky-900/20 hover:bg-sky-100 dark:hover:bg-sky-900/30' },
  { tag: 'completed', cls: 'bg-sky-50 dark:bg-sky-900/20 hover:bg-sky-100 dark:hover:bg-sky-900/30' },
  { tag: 'urgent', cls: 'bg-red-50 dark:bg-red-900/15 hover:bg-red-100 dark:hover:bg-red-900/25' },
  { tag: 'vip', cls: 'bg-amber-50 dark:bg-amber-900/15 hover:bg-amber-100 dark:hover:bg-amber-900/25' },
  { tag: 'support', cls: 'bg-blue-50 dark:bg-blue-900/15 hover:bg-blue-100 dark:hover:bg-blue-900/25' },
  { tag: 'sales', cls: 'bg-green-50 dark:bg-green-900/15 hover:bg-green-100 dark:hover:bg-green-900/25' },
  { tag: 'inquiry', cls: 'bg-purple-50 dark:bg-purple-900/15 hover:bg-purple-100 dark:hover:bg-purple-900/25' },
];

function rowTint(tags?: string[]): string {
  if (!tags?.length) return '';
  for (const { tag, cls } of ROW_TINT) if (tags.includes(tag)) return cls;
  return '';
}

// Intl formatters are expensive to construct — building three of them per row per
// render was the single largest slice of the list's render cost. Construct once.
const TIME_FMT = new Intl.DateTimeFormat('ar-EG', { hour: '2-digit', minute: '2-digit' });
const DATE_FMT = new Intl.DateTimeFormat('ar-EG', { month: 'short', day: 'numeric' });
const DATE_YEAR_FMT = new Intl.DateTimeFormat('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' });

// Day boundaries as epoch ms, recomputed at most once a minute instead of running
// three `toDateString()` calls (full date→string formatting) per row per render.
let _dayBounds: {
  computedAt: number;
  todayStart: number;
  tomorrowStart: number;
  yesterdayStart: number;
  yearStart: number;
} | null = null;
function dayBounds() {
  const now = Date.now();
  if (_dayBounds && now - _dayBounds.computedAt < 60_000) return _dayBounds;
  const d = new Date(now);
  const todayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  _dayBounds = {
    computedAt: now,
    todayStart,
    tomorrowStart: todayStart + 86_400_000,
    yesterdayStart: todayStart - 86_400_000,
    yearStart: new Date(d.getFullYear(), 0, 1).getTime(),
  };
  return _dayBounds;
}

/**
 * How long the customer has been waiting for a reply, or null if nobody is waiting.
 *
 * "Waiting" = the last message on the thread came FROM the customer. That is the one
 * thing a moderator working a queue needs at a glance, and the wall-clock time it
 * replaces ("01:51 ص") never answered it.
 *
 * Deliberately NOT keyed on unreadCount: a thread can be opened (and so read) without
 * being answered, and that customer is still waiting.
 */
function waitingFor(
  conv: { lastMessageAt?: { seconds: number } | null; lastMessageDirection?: string },
  now: number,
): { label: string; className: string } | null {
  if (conv.lastMessageDirection !== 'inbound') return null;
  const since = conv.lastMessageAt?.seconds;
  if (!since) return null;

  const mins = Math.floor((now - since * 1000) / 60000);
  if (mins < 0) return null; // clock skew

  const label =
    mins < 1 ? 'الآن'
    : mins < 60 ? `${mins} د`
    : mins < 24 * 60 ? `${Math.floor(mins / 60)} س`
    : `${Math.floor(mins / (24 * 60))} ي`;

  // Thresholds match the escalation cron's sense of "too long" (15 minutes).
  const className =
    mins >= 15 ? 'text-red-600 dark:text-red-400'
    : mins >= 5 ? 'text-amber-600 dark:text-amber-400'
    : 'text-muted-foreground';

  return { label, className };
}

function formatTime(ts: { seconds: number } | null): string {
  if (!ts?.seconds) return '';
  const ms = ts.seconds * 1000;
  const { todayStart, tomorrowStart, yesterdayStart, yearStart } = dayBounds();

  // Future timestamps (clock skew on a gateway device, scheduled sends) must not
  // fall through to the clock-only branch — that would render them as if they
  // happened today.
  if (ms >= tomorrowStart) return DATE_YEAR_FMT.format(ms);
  if (ms >= todayStart) return TIME_FMT.format(ms);
  if (ms >= yesterdayStart) return 'أمس';
  if (ms < yearStart) return DATE_YEAR_FMT.format(ms);
  return DATE_FMT.format(ms);
}

function ConversationListImpl({
  conversations,
  loading,
  selectedId,
  selectedChannel = null,
  searchQuery,
  monthFilter = null,
  onMonthFilterChange,
  onSearchChange,
  onSelect,
  channelFilter,
  onChannelFilterChange,
  userId,
  userRole,
  currentChannel,
  onNewConversation,
  onQuickReply,
  mineOnly = false,
  onMineOnlyChange,
  moderatorOptions,
  selectedModeratorId = null,
  onSelectedModeratorChange,
}: ConversationListProps) {
  const gatewayBrands = useGatewayBrands(); // seeds + owner-added, so runtime brands show real label/color
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [activeStatus, setActiveStatus] = useState<string | null>(null);
  const [activeClassification, setActiveClassification] = useState<string | null>(null);
  const [hotNotPurchased, setHotNotPurchased] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  // متصعّدة: الـAI وقف عن الرد والعميل مستني بني آدم. الشارة كانت موجودة على
  // الصف بس مكانش فيه أي طريقة تجيب المتصعّدين لوحدهم — وعدّاد التصعيدات
  // (في MCP) كان بيقول 123 والمالك مش لاقي ولا واحدة.
  const [escalatedOnly, setEscalatedOnly] = useState(false);
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Operational tags (completed/bad_client/rated) are tucked behind a "more"
  // toggle to cut first-use clutter; the 6 daily tags stay inline.
  const [showMoreTags, setShowMoreTags] = useState(false);
  const isWeb = !Capacitor.isNativePlatform();
  const monthOptions = useMemo(() => getRecentMonthKeys(12), []);
  const [quickReplyTarget, setQuickReplyTarget] = useState<ConversationItem | null>(null);
  const [quickReplyText, setQuickReplyText] = useState('');
  const [quickReplySending, setQuickReplySending] = useState(false);
  const [quickReplies, setQuickReplies] = useState<Array<{ id: string; title: string; text: string; category: string }>>([]);

  // PROGRESSIVE RENDERING. The list had no windowing at all: with ~1,000 conversations
  // it built ~1,000 rows — each ~26 elements plus a full Radix Popover for the
  // quick-reply button — on the very first paint and again on every re-render. Nobody
  // scrolls past the first screenful, so render a page at a time and reveal more as the
  // sentinel below comes into view. This is the single biggest render cost in the inbox
  // and, unlike the ownership scoping that was reverted, it hides NOTHING: every
  // conversation is still in `filtered`, still searchable, still one scroll away.
  const PAGE_SIZE = 60;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  // Drives the waiting counters. One tick a minute over the ~60 rendered rows is
  // negligible — the list used to re-render far more often than this for no reason —
  // and without it a counter would freeze at whatever it read when the row last
  // happened to re-render, which is worse than showing no counter at all.
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Load quick replies when popover opens — scoped to the target's brand on gateway, 'global' else.
  useEffect(() => {
    if (quickReplyTarget) {
      const scope = quickReplyTarget.channel === 'gateway' ? (quickReplyTarget.brandId || 'global') : 'global';
      apiFetch(`/api/whatsapp/quick-replies?scope=${encodeURIComponent(scope)}`)
        .then(r => r.json())
        .then(data => { if (data.replies) setQuickReplies(data.replies); })
        .catch(() => {});
    }
  }, [quickReplyTarget]);

  const handleQuickReplySend = async (text: string) => {
    if (!quickReplyTarget || !text.trim()) return;
    // Gateway (unofficial) has no 24h service window — always sendable.
    const windowExpired = quickReplyTarget.channel === 'gateway'
      ? false
      : quickReplyTarget.serviceWindowExpiresAt
        ? quickReplyTarget.serviceWindowExpiresAt.seconds * 1000 <= Date.now()
        : true;
    if (windowExpired) return;
    setQuickReplySending(true);
    try {
      const phone = officialSendAddress(quickReplyTarget);
      if (onQuickReply) {
        onQuickReply(quickReplyTarget.id, phone, text);
      } else {
        // Route by the conversation's channel — a hard-coded /api/whatsapp/send
        // used to push PromptMaster replies out through the CVeeez number and
        // create a phantom conversation doc in whatsapp_conversations.
        const endpoint = CHANNELS[quickReplyTarget.channel || 'cveeez'].sendEndpoint;
        await apiFetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: phone,
            type: 'text',
            content: { text },
            sentBy: userId || 'unknown',
            // Gateway send requires the conversationId (session lives in `${session}__${phone}`).
            conversationId: quickReplyTarget.id,
            idempotencyKey: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
          }),
        });
      }
      setQuickReplyTarget(null);
      setQuickReplyText('');
    } catch { /* ignore */ }
    setQuickReplySending(false);
  };

  // Defer the search query so typing stays responsive even with 500+ conversations
  const deferredSearchQuery = useDeferredValue(searchQuery);

  // R8: per-number filter for the gateway. Distinct connected numbers from the current list.
  const [selectedNumberId, setSelectedNumberId] = useState<string | null>(null);
  const gatewayNumbers = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of conversations) {
      if (c.channel === 'gateway' && c.channelNumberId) {
        m.set(c.channelNumberId, c.channelNumberDisplay || c.channelNumberId);
      }
    }
    return Array.from(m, ([id, label]) => ({ id, label }));
  }, [conversations]);
  // Reset the per-number filter whenever the channel changes so it never leaks onto another channel.
  useEffect(() => { setSelectedNumberId(null); }, [channelFilter]);

  const filtered = useMemo(() => {
    let result = conversations;
    // ── البحث برقم بيتخطّى كل الفلاتر ────────────────────────────────────────
    //
    // الفلاتر تحت كانت بتتطبّق **قبل** البحث، فالبحث كان بيدوّر جوّه النتيجة
    // المفلترة بس. النتيجة العملية: مودريتور سايب شارة «غير مقروء» أو تصنيف أو
    // تاج مفتوحة (وهي جوّه بوب-أوفر، مش قدام عينه)، يكتب رقم العميل، ويطلعله
    // «لا توجد نتائج» — فيفتكر إن العميل مش في النظام أصلاً. دي كانت شكوى
    // متكررة: «العميل بيقول بيكلمنا وإحنا مش لاقيينه».
    //
    // 6 أرقام = نفس عتبة `isPhoneLookup` في الصفحة اللي بتكسر بيها الحصرية —
    // القاعدتين لازم يتفقوا، وإلا الصف يعدّي من واحدة ويقع في التانية.
    const searchDigits = deferredSearchQuery
      .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
      .replace(/\D/g, '');
    const isPhoneQuery = searchDigits.length >= 6;
    if (isPhoneQuery) {
      const qd = searchDigits;
      // الـid كمان مش الحقل بس: في القناة الرسمية الـid هو الرقم نفسه، وفيه
      // مستندات قديمة `clientPhone` فيها ناقص — المطابقة على الاتنين بتغطيها.
      return conversations.filter(
        c => c.clientPhone?.replace(/\D/g, '').includes(qd) || c.id.replace(/\D/g, '').includes(qd),
      );
    }
    // Clamp: only apply if the selected number is still present, so switching to an official channel
    // (which has no gateway numbers) can't filter its list down to empty (Phase-2 review H3).
    if (selectedNumberId && gatewayNumbers.some((n) => n.id === selectedNumberId)) {
      result = result.filter(c => c.channelNumberId === selectedNumberId);
    }
    if (activeTag) {
      result = result.filter(c => c.tags?.includes(activeTag));
    }
    if (activeStatus) {
      result = result.filter(c => c.status === activeStatus);
    }
    if (activeClassification) {
      result = result.filter(c => c.clientClassification === activeClassification);
    }
    if (hotNotPurchased) {
      // The single highest-value selling view: leads the AI flagged hot/urgent that
      // haven't paid yet — work these first.
      result = result.filter(c =>
        (c.clientClassification === 'hot' || c.clientClassification === 'urgent') &&
        !c.tags?.includes('purchased') && !c.tags?.includes('completed'));
    }
    if (unreadOnly) {
      result = result.filter(c => c.unreadCount > 0);
    }
    if (escalatedOnly) {
      result = result.filter(c => c.escalated === true);
    }
    if (!deferredSearchQuery.trim()) return result;
    const q = deferredSearchQuery.toLowerCase();
    // Phones copied from contact cards come with spaces/dashes ("+20 101 234 5678")
    // which never match the stored "+201012345678" — compare digits-only too.
    const qDigits = q.replace(/\D/g, '');
    return result.filter(
      (c) =>
        c.clientName?.toLowerCase().includes(q) ||
        c.clientPhone?.includes(q) ||
        (qDigits.length >= 4 && c.clientPhone?.replace(/\D/g, '').includes(qDigits)) ||
        c.lastMessage?.toLowerCase().includes(q)
    );
  }, [conversations, deferredSearchQuery, activeTag, activeStatus, activeClassification, hotNotPurchased, unreadOnly, escalatedOnly, selectedNumberId, gatewayNumbers]);

  // Any change to the result set puts the user back at the top of a fresh page.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    // Mirrors the `filtered` memo's inputs — selectedNumberId and gatewayNumbers were
    // missing, so switching gateway number kept a paged-in count from the old result set.
  }, [deferredSearchQuery, activeTag, activeStatus, activeClassification, hotNotPurchased, unreadOnly, escalatedOnly, channelFilter, mineOnly, monthFilter, selectedNumberId, gatewayNumbers]);

  // Reveal the next page slightly before the sentinel is actually reached.
  //
  // The root has to be the Radix ScrollArea VIEWPORT, not the document. The list does
  // not scroll the page — it scrolls inside that nested element — so with the default
  // root the sentinel is only ever "visible" in document coordinates and `rootMargin`
  // does nothing, which turned the prefetch into a visible stall every 60 rows.
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el) return;
    const viewport = el.closest('[data-radix-scroll-area-viewport]');
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisibleCount((c) => c + PAGE_SIZE);
      },
      { root: viewport ?? null, rootMargin: '400px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visibleCount, filtered.length]);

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

  // Whether any filter is active (used to hint user that filters are applied when
  // collapsed). Includes the parent-owned mineOnly + moderator filters, which were
  // silently filtering the list with no "filters active" indicator.
  const hasActiveFilter = !!activeTag || !!activeStatus || !!activeClassification || hotNotPurchased || unreadOnly || escalatedOnly ||
    (channelFilter && channelFilter !== 'all') || !!monthFilter ||
    mineOnly || !!selectedModeratorId;

  // Reset every filter in one click (clears local + parent-owned filters).
  const clearAllFilters = () => {
    setActiveTag(null);
    setActiveStatus(null);
    setActiveClassification(null);
    setHotNotPurchased(false);
    setUnreadOnly(false);
    setEscalatedOnly(false);
    setShowMoreTags(false);
    onChannelFilterChange?.('all');
    onMonthFilterChange?.(null);
    onMineOnlyChange?.(false);
    onSelectedModeratorChange?.(null);
  };

  return (
    <div className="flex flex-col h-full">
      {/* Search + filters toggle */}
      <div className="p-2 sm:p-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="absolute top-1/2 -translate-y-1/2 start-3 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input
              placeholder="بحث بالاسم أو الرقم..."
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              className="ps-9 pe-8 h-9 text-sm rounded-lg bg-slate-100/70 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700/80 focus-visible:ring-emerald-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="absolute top-1/2 -translate-y-1/2 end-2.5 p-1 rounded-full text-muted-foreground hover:text-foreground hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors"
                title="مسح البحث"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {/* Filters toggle — collapses the secondary filters on ALL screens so more conversations show */}
          <Button
            variant={hasActiveFilter ? 'default' : 'outline'}
            size="sm"
            className={cn(
              'shrink-0 h-9 px-2.5 relative gap-1 rounded-lg',
              hasActiveFilter && 'bg-emerald-600 hover:bg-emerald-700 text-white'
            )}
            onClick={() => setFiltersOpen(v => !v)}
            title="فلاتر"
          >
            {filtersOpen ? <X className="h-3.5 w-3.5" /> : <SlidersHorizontal className="h-3.5 w-3.5" />}
            <span className="text-xs">فلاتر</span>
            {hasActiveFilter && !filtersOpen && (
              <span className="absolute -top-0.5 -end-0.5 h-2 w-2 rounded-full bg-amber-400 border border-white dark:border-slate-950" />
            )}
          </Button>
          {onNewConversation && (
            <Button
              variant="outline"
              size="icon"
              className="shrink-0 h-9 w-9 rounded-lg text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-900/30"
              onClick={() => setNewConvOpen(true)}
              title="محادثة جديدة"
            >
              <Plus className="h-4 w-4" />
            </Button>
          )}
        </div>

        {/* Quick Filter Segmented Bar */}
        <div className={cn(
          'grid gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs select-none',
          onMineOnlyChange ? 'grid-cols-4' : 'grid-cols-3'
        )}>
          <button
            type="button"
            onClick={() => {
              setUnreadOnly(false);
              setHotNotPurchased(false);
              onMineOnlyChange?.(false);
            }}
            className={cn(
              'py-1 text-center font-medium rounded-md transition-all',
              !unreadOnly && !hotNotPurchased && !mineOnly
                ? 'bg-white dark:bg-slate-700 text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            الكل
          </button>
          <button
            type="button"
            onClick={() => {
              setUnreadOnly(!unreadOnly);
              setHotNotPurchased(false);
              const next = !unreadOnly;
              setUnreadOnly(next);
              if (next) {
                setHotNotPurchased(false);
                onMineOnlyChange?.(false);
              }
            }}
            className={cn(
              'py-1 text-center font-medium rounded-md transition-all flex items-center justify-center gap-1',
              unreadOnly
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            غير مقروء
          </button>
          {onMineOnlyChange && (
            <button
              type="button"
              onClick={() => {
                onMineOnlyChange(!mineOnly);
                const next = !mineOnly;
                onMineOnlyChange(next);
                if (next) {
                  setUnreadOnly(false);
                  setHotNotPurchased(false);
                }
              }}
              className={cn(
                'py-1 text-center font-medium rounded-md transition-all',
                mineOnly
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              محادثاتي
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setHotNotPurchased(!hotNotPurchased);
              setUnreadOnly(false);
              const next = !hotNotPurchased;
              setHotNotPurchased(next);
              if (next) {
                setUnreadOnly(false);
                onMineOnlyChange?.(false);
              }
            }}
            className={cn(
              'py-1 text-center font-medium rounded-md transition-all flex items-center justify-center gap-0.5',
              hotNotPurchased
                ? 'bg-red-600 text-white shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            🔥 ساخن
          </button>
        </div>

        {/* Channel/brand filter — ALWAYS visible (primary filter, one compact row) */}
        {onChannelFilterChange && (
          <div className="flex gap-1 flex-wrap pt-0.5">
            {([
              { id: 'all' as const, label: 'الكل', color: '' },
              { id: 'cveeez' as const, label: '🔵 سيفيز', color: 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border-blue-300' },
              { id: 'promptmaster' as const, label: '🟠 برومبت', color: 'bg-orange-100 dark:bg-orange-900/30 text-orange-700 dark:text-orange-300 border-orange-300' },
              { id: 'messenger' as const, label: '🟣 ماسنجر', color: 'bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 border-purple-300' },
              { id: 'gateway' as const, label: '🔗 بوابة', color: 'bg-cyan-100 dark:bg-cyan-900/30 text-cyan-700 dark:text-cyan-300 border-cyan-300' },
            ]).map(ch => (
              <button
                key={ch.id}
                onClick={() => onChannelFilterChange(ch.id)}
                className={cn(
                  'px-2 py-0.5 rounded-md text-[11px] border transition-all',
                  channelFilter === ch.id
                    ? (ch.color || 'bg-slate-200 dark:bg-slate-700 font-semibold border-slate-300 dark:border-slate-600')
                    : 'border-transparent text-muted-foreground hover:bg-slate-100 dark:hover:bg-slate-800'
                )}
              >
                {ch.label}
              </button>
            ))}
          </div>
        )}

        {/* Secondary filters — collapsible on ALL screens (default closed) so more conversations show */}
        <div className={cn('space-y-1.5 sm:space-y-2', !filtersOpen && 'hidden')}>
          {/* R8: per-number filter (gateway) — appears when connected numbers exist */}
          {gatewayNumbers.length > 0 && (
            <div className="flex items-center gap-1 flex-wrap">
              <button
                onClick={() => setSelectedNumberId(null)}
                className={cn('px-2 py-0.5 rounded text-[11px] border transition-all',
                  !selectedNumberId ? 'bg-slate-200 dark:bg-slate-700 font-medium border-slate-300' : 'border-transparent text-muted-foreground hover:bg-slate-100 dark:hover:bg-slate-800')}>
                كل الأرقام
              </button>
              {gatewayNumbers.map(n => (
                <button key={n.id}
                  onClick={() => setSelectedNumberId(n.id === selectedNumberId ? null : n.id)}
                  className={cn('px-2 py-0.5 rounded text-[11px] border transition-all',
                    selectedNumberId === n.id ? 'bg-cyan-100 dark:bg-cyan-900/30 text-cyan-700 dark:text-cyan-300 border-cyan-300 font-medium' : 'border-transparent text-muted-foreground hover:bg-slate-100 dark:hover:bg-slate-800')}>
                  🔗 {n.label}
                </button>
              ))}
            </div>
          )}

          {/* Month filter (web only) */}
          {isWeb && onMonthFilterChange && (
            <Popover open={monthPickerOpen} onOpenChange={setMonthPickerOpen}>
              <PopoverTrigger asChild>
                <button
                  className={cn(
                    'w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-md border text-xs transition-all',
                    monthFilter
                      ? 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                      : 'bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  )}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <Calendar className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{monthFilter ? formatMonthLabel(monthFilter) : 'الكل (آخر 1000 محادثة)'}</span>
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 opacity-60 shrink-0" />
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-[min(90vw,260px)] p-1" align="start">
                <button
                  onClick={() => { onMonthFilterChange(null); setMonthPickerOpen(false); }}
                  className={cn(
                    'w-full text-right px-3 py-2 rounded text-xs flex items-center justify-between',
                    !monthFilter ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 font-medium' : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                  )}
                >
                  <span>📋 كل المحادثات</span>
                  <span className="text-[10px] opacity-60">الافتراضي</span>
                </button>
                <div className="h-px bg-slate-200 dark:bg-slate-800 my-1" />
                <div className="max-h-64 overflow-y-auto">
                  {monthOptions.map((mk) => (
                    <button
                      key={mk}
                      onClick={() => { onMonthFilterChange(mk); setMonthPickerOpen(false); }}
                      className={cn(
                        'w-full text-right px-3 py-2 rounded text-xs flex items-center gap-2',
                        monthFilter === mk ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 font-medium' : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                      )}
                    >
                      <Calendar className="h-3 w-3 opacity-60" />
                      {formatMonthLabel(mk)}
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          )}

          {/* My conversations toggle — moderators only (parent gates by passing the handler) */}
          {onMineOnlyChange && (
            <button
              aria-pressed={mineOnly}
              onClick={() => onMineOnlyChange(!mineOnly)}
              className={cn(
                'px-2 py-0.5 rounded text-[11px] transition-all border w-fit',
                mineOnly
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300 border-emerald-300 font-medium'
                  : 'text-muted-foreground border-transparent hover:bg-slate-100 dark:hover:bg-slate-800'
              )}
              title="عرض المحادثات المسندة لي + غير المسندة فقط"
            >
              💬 محادثاتي
            </button>
          )}

          {/* Active-moderator picker — admin only (parent gates by passing the handler) */}
          {onSelectedModeratorChange && moderatorOptions && moderatorOptions.length > 0 && (
            <select
              value={selectedModeratorId ?? ''}
              onChange={(e) => onSelectedModeratorChange(e.target.value || null)}
              className={cn(
                'px-2 py-1 rounded text-[11px] border bg-transparent w-fit max-w-[180px]',
                selectedModeratorId
                  ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-300 border-indigo-300 font-medium'
                  : 'text-muted-foreground border-slate-200 dark:border-slate-700'
              )}
              title="عرض محادثات مودريتور معيّن"
            >
              <option value="">👤 كل المودريتورز</option>
              {moderatorOptions.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          )}

          {/* Status Filter */}
          <div className="flex gap-1 flex-wrap">
            {([
              { id: null, label: 'الكل', dot: '' },
              { id: 'active', label: 'مفتوحة', dot: 'bg-green-500' },
              { id: 'waiting', label: 'انتظار', dot: 'bg-amber-500' },
              { id: 'resolved', label: 'محلولة', dot: 'bg-slate-400' },
            ] as const).map(st => (
              <button
                key={st.id || 'all'}
                aria-pressed={activeStatus === st.id}
                onClick={() => setActiveStatus(activeStatus === st.id ? null : st.id)}
                className={cn(
                  'px-2 py-0.5 rounded text-[11px] transition-all',
                  activeStatus === st.id ? 'bg-slate-200 dark:bg-slate-700 font-medium' : 'text-muted-foreground hover:bg-slate-100 dark:hover:bg-slate-800'
                )}
              >
                {st.dot && <span className={cn('inline-block w-1.5 h-1.5 rounded-full me-1', st.dot)} />}
                {st.label}
              </button>
            ))}
            <button
              aria-pressed={unreadOnly}
              onClick={() => setUnreadOnly(v => !v)}
              className={cn(
                'px-2 py-0.5 rounded text-[11px] transition-all',
                unreadOnly ? 'bg-emerald-200 dark:bg-emerald-800 text-emerald-800 dark:text-emerald-200 font-medium' : 'text-muted-foreground hover:bg-slate-100 dark:hover:bg-slate-800'
              )}
            >
              <span className="inline-block w-1.5 h-1.5 rounded-full me-1 bg-emerald-500" />
              غير مقروء
            </button>
          </div>

          {/* Selling segment — the highest-value quick view: hot/urgent leads that
              haven't paid yet. One click to work the pipeline top-down. */}
          <button
            aria-pressed={hotNotPurchased}
            onClick={() => setHotNotPurchased(v => !v)}
            className={cn(
              'px-2.5 py-1 rounded-full text-[11px] whitespace-nowrap border transition-all shrink-0 w-fit font-medium',
              hotNotPurchased
                ? 'bg-gradient-to-l from-red-100 to-amber-100 text-red-700 border-red-300 dark:from-red-900/40 dark:to-amber-900/30 dark:text-red-300 dark:border-red-700'
                : 'bg-transparent border-slate-200 dark:border-slate-700 text-muted-foreground hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
            title="العملاء الساخنون اللي لسه ما اشتروش — اشتغل عليهم الأول"
          >
            🔥 ساخن ولم يشترِ
          </button>

          {/* متصعّدة — نفس علامة الصف الحمرا، بس كفلتر. بتشوف بس اللي محمّل في
              القايمة (نفس نطاق الرؤية بتاعك)، مش مجموعة escalations نفسها. */}
          <button
            aria-pressed={escalatedOnly}
            onClick={() => setEscalatedOnly(v => !v)}
            className={cn(
              'px-2.5 py-1 rounded-full text-[11px] whitespace-nowrap border transition-all shrink-0 w-fit font-medium',
              escalatedOnly
                ? 'bg-red-100 text-red-800 border-red-300 dark:bg-red-950/60 dark:text-red-300 dark:border-red-700'
                : 'bg-transparent border-slate-200 dark:border-slate-700 text-muted-foreground hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
            title="المحادثات اللي الـ AI وقف فيها عن الرد والعميل مستني موظف — بتتقفل لوحدها بأول رد بشري"
          >
            ⚠️ متصعّدة
          </button>

          {/* Classification Filter — the AI heat signal (hot/warm/cold/urgent). It is
              rendered as a row badge but had no filter until now; note it is only
              auto-populated on the official cveeez channel today. */}
          <div className="flex gap-1 flex-wrap items-center">
            <span className="text-[10px] text-muted-foreground me-0.5">🤖</span>
            {([
              { id: 'hot', label: '🔥 ساخن', color: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
              { id: 'warm', label: '🟡 دافئ', color: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400' },
              { id: 'cold', label: '🔵 بارد', color: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400' },
              { id: 'urgent', label: '⚡ عاجل', color: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400' },
            ] as const).map(cl => (
              <button
                key={cl.id}
                aria-pressed={activeClassification === cl.id}
                onClick={() => setActiveClassification(activeClassification === cl.id ? null : cl.id)}
                className={cn(
                  'px-2 py-0.5 rounded-full text-[11px] whitespace-nowrap border transition-all shrink-0',
                  activeClassification === cl.id ? cl.color + ' border-current font-medium' : 'bg-transparent border-slate-200 dark:border-slate-700 text-muted-foreground hover:bg-slate-50 dark:hover:bg-slate-800'
                )}
              >
                {cl.label}
              </button>
            ))}
          </div>

          {/* Tag Filter — wraps on all sizes (was sm:flex-nowrap + overflow-x-auto,
              which clipped the trailing "المزيد" toggle off-screen in RTL). */}
          <div className="flex gap-1 flex-wrap min-w-0">
            {(() => {
              const ALL_TAGS: { id: string; label: string; color: string; secondary?: boolean }[] = [
                { id: 'vip', label: '⭐ VIP', color: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300' },
                { id: 'urgent', label: '🔥 عاجل', color: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300' },
                { id: 'sales', label: '💰 مبيعات', color: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300' },
                { id: 'support', label: '🛟 دعم', color: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300' },
                { id: 'inquiry', label: '❓ استفسار', color: 'bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-300' },
                { id: 'purchased', label: '💳 اشترى', color: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300' },
                // Operational — hidden behind "more" to cut first-use clutter.
                { id: 'completed', label: '✅ مكتملة', color: 'bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-300', secondary: true },
                { id: 'bad_client', label: '❌ عميل خاطئ', color: 'bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-300', secondary: true },
                { id: 'rated', label: '⭐ مقيّمة', color: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300', secondary: true },
              ];
              // Show secondary tags when expanded, or when one is the active filter.
              const moreVisible = showMoreTags || ALL_TAGS.some(t => t.secondary && t.id === activeTag);
              const tags = moreVisible ? ALL_TAGS : ALL_TAGS.filter(t => !t.secondary);
              return (
                <>
                  {tags.map(tag => (
                    <button
                      key={tag.id}
                      aria-pressed={activeTag === tag.id}
                      onClick={() => setActiveTag(activeTag === tag.id ? null : tag.id)}
                      className={cn(
                        'px-2 py-0.5 rounded-full text-[11px] whitespace-nowrap border transition-all shrink-0',
                        activeTag === tag.id ? tag.color + ' border-current font-medium' : 'bg-transparent border-slate-200 dark:border-slate-700 text-muted-foreground hover:bg-slate-50 dark:hover:bg-slate-800'
                      )}
                    >
                      {tag.label}
                    </button>
                  ))}
                  <button
                    onClick={() => setShowMoreTags(v => !v)}
                    className="px-2 py-0.5 rounded-full text-[11px] whitespace-nowrap border border-slate-200 dark:border-slate-700 text-muted-foreground hover:bg-slate-50 dark:hover:bg-slate-800 transition-all shrink-0"
                    title={moreVisible ? 'إخفاء التصنيفات الإضافية' : 'عرض المزيد من التصنيفات'}
                  >
                    {moreVisible ? '▲ أقل' : '▾ المزيد'}
                  </button>
                </>
              );
            })()}
          </div>
        </div>
      </div>

      {/* Conversation list */}
      <ScrollArea className="flex-1 [&>div>div]:!block">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground px-4 text-center">
            <MessageSquare className="h-10 w-10 mb-2 opacity-40" />
            <p className="text-sm">
              {searchQuery ? 'لا توجد نتائج'
                : hasActiveFilter ? 'لا توجد محادثات مطابقة للفلاتر'
                : 'لا توجد محادثات'}
            </p>
            {hasActiveFilter && !searchQuery && (
              <Button variant="outline" size="sm" className="mt-3 h-7 text-xs" onClick={clearAllFilters}>
                <X className="h-3 w-3 me-1" /> مسح كل الفلاتر
              </Button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/50">
            {filtered.slice(0, visibleCount).map((conv) => {
              const chConfig = conv.channel ? CHANNELS[conv.channel] : null;
              // Gateway rows show the BRAND badge (name + color) + a 🔗 gateway marker + the number.
              const gwBrand = conv.channel === 'gateway' ? resolveBrand(conv.brandId || 'unknown', gatewayBrands) : null;
              // ليه الصف ده ظاهر لي؟ نفس الدالة اللي بتفلتر القايمة بالظبط، فالشارة
              // مستحيل تختلف عن سبب الظهور الحقيقي. المشرف بيتستثنى: هو شايف كل حاجة
              // فكل صف كان هيتوصم «تغطية» — والقايمة بتوريله اسم صاحبها أصلاً.
              const coverage = Boolean(userId) && userRole === 'moderator'
                && isCoverageView(visibilityReason(conv as OwnableConversation, { uid: userId!, role: userRole }));
              return (
              <div
                key={conv.id + (conv.channel || '')}
                role="button"
                tabIndex={0}
                aria-current={selectedId === conv.id && (!selectedChannel || selectedChannel === conv.channel) ? 'true' : undefined}
                onClick={() => onSelect(conv)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(conv); }
                }}
                className={cn(
                  // role=button div (not <button>) so the quick-reply trigger
                  // button below is valid HTML (no button-in-button) and reachable.
                  // Perf: browser skips layout/paint for off-screen rows
                  // (near-virtualization, zero JS); intrinsic-size ~72px keeps the
                  // scrollbar stable; falls back to normal where unsupported.
                  'w-full flex items-start gap-2.5 sm:gap-3 px-2.5 sm:px-3 py-2.5 sm:py-3 text-start cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500 group [content-visibility:auto] [contain-intrinsic-size:auto_72px]',
                  rowTint(conv.tags),
                  selectedId === conv.id && (!selectedChannel || selectedChannel === conv.channel) && 'bg-emerald-50 dark:bg-emerald-900/20 hover:bg-emerald-50 dark:hover:bg-emerald-900/20',
                  chConfig && `border-s-[3px] ${chConfig.borderColor}`
                )}
              >
                {/* Avatar — brand-hued fill with a per-contact shade (who + which brand);
                    an emerald ring marks "inside the 24h window" (moved off the fill so the
                    brand color is free) — the status dot below still shows conversation state. */}
                <div className="relative shrink-0">
                  <Avatar className={cn(
                    'h-9 w-9 sm:h-10 sm:w-10',
                    (conv.serviceWindowExpiresAt && conv.serviceWindowExpiresAt.seconds * 1000 > Date.now())
                      && 'ring-2 ring-emerald-400 dark:ring-emerald-500 ring-offset-1 ring-offset-white dark:ring-offset-slate-900'
                  )}>
                    <AvatarFallback
                      className="text-xs font-semibold"
                      style={avatarColor({ brandColor: gwBrand?.color, channel: conv.channel, seed: conv.clientPhone || conv.clientName || conv.id })}
                    >
                      {getInitials(conv.clientName, conv.clientPhone || '')}
                    </AvatarFallback>
                  </Avatar>
                  <span className={cn(
                    'absolute bottom-0 end-0 w-2.5 h-2.5 rounded-full border-2 border-white dark:border-slate-900',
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
                        {conv.clientName || conv.clientPhone || (conv.clientUsername ? `@${conv.clientUsername}` : '—')}
                      </span>
                      {gwBrand ? (
                        // Seed brands use compiled Tailwind classes; owner-added (runtime) brands
                        // can't (arbitrary hex won't compile) → render their real color inline.
                        <span
                          className={cn('px-1.5 py-0 rounded text-[9px] font-medium shrink-0', gwBrand.isSeed && gwBrand.badgeClass)}
                          style={!gwBrand.isSeed ? { backgroundColor: `${gwBrand.color}22`, color: gwBrand.color } : undefined}
                        >
                          {gwBrand.label} 🔗{conv.channelNumberDisplay ? ` · ${conv.channelNumberDisplay}` : ''}
                        </span>
                      ) : chConfig && (
                        <span className={cn('px-1.5 py-0 rounded text-[9px] font-medium shrink-0', chConfig.badgeClass)}>
                          {chConfig.label}
                          {/* Messenger is multi-page — name the page's brand when it isn't Cveeez. */}
                          {conv.channel === 'messenger' && conv.brandId && conv.brandId !== 'cveeez'
                            ? ` · ${resolveBrand(conv.brandId, gatewayBrands).label}` : ''}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {conv.unreadCount > 0 && (
                        <Badge
                          variant="default"
                          aria-label={`${conv.unreadCount} رسائل غير مقروءة`}
                          className="bg-emerald-500 text-white h-5 min-w-[20px] rounded-full flex items-center justify-center text-[11px] font-bold px-1.5"
                        >
                          {conv.unreadCount}
                        </Badge>
                      )}
                      {/* When a customer is waiting, HOW LONG matters far more than what
                          time it is. The clock only comes back once someone has replied. */}
                      {(() => {
                        const waiting = waitingFor(conv, nowTick);
                        if (!waiting) {
                          return (
                            <span className={cn(
                              'text-[11px] shrink-0 font-medium',
                              conv.unreadCount > 0 ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-muted-foreground'
                            )}>
                              {formatTime(conv.lastMessageAt)}
                            </span>
                          );
                        }
                        return (
                          <span
                            className={cn('text-[10px] px-1.5 py-0.5 rounded-full font-bold tabular-nums shrink-0', waiting.className)}
                            title={`العميل مستني رد من ${waiting.label}`}
                          >
                            ⏱ {waiting.label}
                          </span>
                        );
                      })()}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    <p className={cn(
                      'text-xs truncate leading-snug',
                      conv.unreadCount > 0 ? 'text-slate-800 dark:text-slate-200 font-medium' : 'text-slate-500 dark:text-slate-400'
                    )}>
                      {conv.lastMessageDirection === 'outbound' && (
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">← </span>
                      )}
                      {conv.lastMessage || '...'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                    {/* التغطية: المودريتور بيشوف محادثة **مش بتاعته** عشان العميل مستني.
                        من غير الشارة دي كان بيرد على عميل حد تاني وهو فاكرها بتاعته —
                        وده اللي المالك شافه: «رسايل مودريتور بتاعت حد بتظهر لحد تاني».
                        الاسم جنبها مقصود: اللي بيغطّي محتاج يعرف يرجّع لمين. */}
                    {coverage && (
                      <span
                        className="text-[9px] px-1.5 py-0.5 rounded-md font-semibold shrink-0 bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300 border border-orange-200/60 dark:border-orange-900/60 shadow-sm"
                        title={`تغطية — المحادثة دي بتاعة ${conv.ownerModeratorName || conv.assignedModeratorName || 'زميل'}، ظاهرة لك عشان العميل مستني رد. الملكية والعمولة بتفضل لصاحبها.`}
                      >
                        🤝 تغطية
                      </span>
                    )}
                    {/* متصعّدة: بطّلت تكون سبب ظهور (شوف ownership.ts) لكن فضلت
                        معلومة مهمة — العميل طلب بني آدم أو الـAI وقف عن الرد. */}
                    {conv.escalated && (
                      <span
                        className="text-[9px] px-1.5 py-0.5 rounded-md font-semibold shrink-0 bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300 border border-red-200/60 dark:border-red-900/60 shadow-sm"
                        title="متصعّدة — العميل محتاج موظف بشري والـ AI واقف عن الرد"
                      >
                        ⚠️ متصعّدة
                      </span>
                    )}
                    {conv.assignedModeratorName && (
                      <p className={cn(
                        'text-[10.5px] truncate font-medium',
                        // لما تكون تغطية، الاسم ده بتاع **حد تاني** — اللون الأزرق
                        // (نفس لون «محادثتي») كان بيقرا كأنه اسمك إنت.
                        coverage
                          ? 'text-orange-600 dark:text-orange-400'
                          : 'text-blue-600 dark:text-blue-400',
                      )}>
                        ← {conv.assignedModeratorName}
                      </p>
                    )}
                    {conv.aiPaused && (
                      <span className="flex items-center gap-0.5 text-[10px] text-orange-500 dark:text-orange-400 bg-orange-50 dark:bg-orange-950/50 px-1 py-0.5 rounded border border-orange-200/50" title="AI متوقف">
                        <BotOff className="h-3 w-3" />
                      </span>
                    )}
                    {/* AI stood down overnight and told the client it would come back. Without a
                        marker the morning shift cannot tell these apart from ordinary threads,
                        and the customer is left holding a promise nobody knows was made. */}
                    {conv.needsMorningReview && (
                      <span
                        className="text-[8.5px] px-1.5 py-0.5 rounded-md font-medium bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200/60"
                        title={`الـ AI وقف هنا ووعد العميل يرجعله — ${AI_STUCK_LABELS[conv.aiStuckReason || ''] || 'محتاجة مراجعة'}`}
                      >
                        ☀️ للمراجعة
                      </span>
                    )}
                    {(conv.hasPaymentScreenshot || conv.tags?.includes('purchased') || conv.tags?.includes('completed')) && (
                      <span className="flex items-center gap-0.5 text-[9.5px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 px-1.5 py-0.5 rounded border border-emerald-200/60" title={`إيصال دفع${conv.lastPaymentAmount ? ` — ${conv.lastPaymentAmount} ${conv.lastPaymentCurrency || 'EGP'}` : ''}`}>
                        <Banknote className="h-3 w-3 text-emerald-600" />
                        {conv.lastPaymentAmount && <span>{conv.lastPaymentAmount}</span>}
                      </span>
                    )}
                    {conv.tags && conv.tags.length > 0 && (
                      <div className="flex gap-0.5">
                        {conv.tags.slice(0, 3).map(t => (
                          <span key={t} className="text-[9px] px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200/50 dark:border-slate-700/50" title={t}>
                            {TAG_EMOJI[t] || '🏷️'}
                          </span>
                        ))}
                      </div>
                    )}
                    {conv.clientClassification && conv.clientClassification !== 'unclassified' && (
                      <span className={cn('text-[9px] px-1.5 py-0.5 rounded-md font-semibold border shadow-sm',
                        conv.clientClassification === 'hot' && 'bg-red-50 text-red-700 border-red-200/80 dark:bg-red-950/50 dark:text-red-300 dark:border-red-900/60',
                        conv.clientClassification === 'warm' && 'bg-yellow-50 text-yellow-700 border-yellow-200/80 dark:bg-yellow-950/50 dark:text-yellow-300 dark:border-yellow-900/60',
                        conv.clientClassification === 'cold' && 'bg-slate-50 text-slate-600 border-slate-200/80 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
                        conv.clientClassification === 'urgent' && 'bg-purple-50 text-purple-700 border-purple-200/80 dark:bg-purple-950/50 dark:text-purple-300 dark:border-purple-900/60',
                      )}>
                        {conv.clientClassification === 'hot' ? '🔥 ساخن' : conv.clientClassification === 'warm' ? '🟡 دافئ' : conv.clientClassification === 'cold' ? '🔵 بارد' : '⚡ عاجل'}
                      </span>
                    )}
                  </div>
                </div>

                {/* Quick Reply Button — hidden on touch (mobile) since hover doesn't apply, shown md+ */}
                {(() => {
                  const windowExpired = conv.channel === 'gateway'
                    ? false // gateway (unofficial) has no 24h window — quick-reply always enabled
                    : conv.serviceWindowExpiresAt
                      ? conv.serviceWindowExpiresAt.seconds * 1000 <= Date.now()
                      : true;
                  return (
                    <div className="hidden md:block shrink-0 self-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                      <Popover
                        open={quickReplyTarget?.id === conv.id && quickReplyTarget?.channel === conv.channel}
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
                        <PopoverContent className="w-[min(90vw,288px)] p-2" align="end" side="left" onClick={(e) => e.stopPropagation()}>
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
              </div>
              );
            })}
            {/* Sentinel: reveals the next page as it scrolls into view. See visibleCount. */}
            {visibleCount < filtered.length && (
              <div ref={loadMoreRef} className="py-4 text-center text-xs text-muted-foreground">
                … {filtered.length - visibleCount} محادثة أخرى
              </div>
            )}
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

// Memoized: the inbox page re-renders on every conversation snapshot AND on every
// 2-minute presence heartbeat (which writes users/{uid} and re-fires useUser).
// Without this the whole list — up to ~1,450 rows — was rebuilt each time.
// NOTE: this is only effective because the page passes stable, useCallback'd
// handlers; passing a fresh arrow function per render defeats it entirely.
export const ConversationList = memo(ConversationListImpl);
