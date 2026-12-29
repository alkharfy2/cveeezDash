'use client';
import { apiFetch } from '@/lib/api-client';
import { meterSnapshot } from '@/lib/read-meter-client';
import { listenRecentConversations, subscribeOptionalInboxFeed, type FeedView } from '@/lib/inbox/feed-client';
import { currentOwnerLabel, isSanadHandling } from '@/lib/inbox/current-owner';

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useUser, useFirestore } from '@/firebase';
import { useRouter, useSearchParams } from 'next/navigation';
import { collection, query, where, orderBy, onSnapshot, limit, Timestamp, getDocs, doc, getDoc } from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import { Loader2, Sparkles, Settings2, Zap, Link2, Image as ImageIcon, Megaphone, MessageCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ConversationList, type ConversationItem } from '@/components/whatsapp/conversation-list';
import { Customer360Panel } from '@/components/inbox/customer-360-panel';
import { Customer360SlotProvider } from '@/components/inbox/customer-360-slots';
import { useMediaQuery } from '@/hooks/use-media-query';
import { ChatPanel } from '@/components/whatsapp/chat-panel';
import { JumpToConversation } from '@/components/whatsapp/jump-to-conversation';
import { Button } from '@/components/ui/button';
import { type WhatsAppChannel } from '@/lib/channel-config';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { conversationBrand, ownsConversation } from '@/lib/whatsapp/brand-access';
import { canSeeConversation, canKeepOpen, ownerOf, type OwnableConversation } from '@/lib/whatsapp/ownership';
import { isHiddenByArchive } from '@/lib/whatsapp/archive';
import Link from 'next/link';

const ALLOWED_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];

// Platform-aware conversation scope:
// - Compact clients (Capacitor app OR any phone-sized screen): today + yesterday + any tagged
//   "purchased"/"completed"
// - Web: the most recent conversations (with optional month filter)
const TAGGED_FILTER = ['purchased', 'completed'];

// Each of the FOUR channel listeners below pays its limit in Firestore reads every time this page
// mounts, and the page was measured mounting ~29 times per 30 minutes across the team. At the old
// 1000 that was ~4,000 reads per open and the single largest line in a 345k/day bill against a
// 50k/day allowance.
//
// 400 keeps roughly a working week of recent activity per channel. Anything older is still fully
// reachable — the month filter below queries that month directly, and the search box queries the
// server. This is a RECENCY window, not an ownership filter: it never hides a conversation from
// one person while showing it to another (see the 2026-07-26 revert note further down).
const LIST_LIMIT_DESKTOP = 400;
const LIST_LIMIT_COMPACT = 150;
const LIST_LIMIT_MONTH = 2000;

/**
 * سقف ليسنر «محادثاتي» المضاف (مودريتور بس، القناة الرسمية + البوابة).
 *
 * مش نافذة زمنية — دي محادثات الشخص نفسه، وبيمتلك عشرات مش مئات، فالاستعلام
 * بيرجّع اللي موجود فعلاً والسقف موجود كحزام أمان لا أكتر.
 */
const MY_CONVS_LIMIT = 150;

/**
 * True for phone-sized clients. `Capacitor.isNativePlatform()` alone was wrong: a moderator opening
 * the dashboard in the phone's BROWSER got the desktop path and downloaded 4x1000 conversations
 * onto a handset — 6% of production traffic was doing exactly that.
 */
function isCompactClient(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(max-width: 768px)').matches;
}

function getStartOfYesterdayTimestamp(): Timestamp {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0, 0, 0, 0);
  return Timestamp.fromDate(yesterday);
}

/**
 * The «newest conversations» lists come from the shared server feed (one Firestore listener for
 * everyone — src/lib/inbox/feed-client.ts) showing exactly the window each client's own query
 * used to fetch. The server window is 400 = LIST_LIMIT_DESKTOP. A month filter (null) still
 * queries Firestore directly, and so does any channel whose feed gives up.
 */
function recentFeedView(isApp: boolean, monthFilter: string | null): FeedView | null {
  if (isApp) return { limit: LIST_LIMIT_COMPACT, sinceMs: getStartOfYesterdayTimestamp().toMillis() };
  return monthFilter ? null : { limit: LIST_LIMIT_DESKTOP };
}

// Cheap signature of the fields the chat panel actually renders from the
// conversation doc. Used to skip setSelectedConv (and the resulting re-render
// of the ~3000-line ChatPanel) when a snapshot carries no relevant change.
function convSignature(c: ConversationItem): string {
  const x = c as unknown as Record<string, unknown>;
  return [
    c.lastMessageAt?.seconds ?? 0,
    (x.unreadCount as number) ?? 0,
    (x.status as string) ?? '',
    (x.aiPaused as boolean) ?? false,
    (x.assignedModeratorId as string) ?? '',
    // الملكية: من غيرها محادثة بتتقفل وهي مفتوحة قدام المدير مكانش هيبان عليها
    // القفل ولا زرار «فك الحصرية» غير لما يقفلها ويفتحها تاني.
    (x.assignedModerator as string) ?? '',
    (x.ownerLocked as boolean) ?? false,
    // الحقول اللي المرحلة بتتشتق منها. من غيرها، تسجيل بيع أو تغيير مرحلة
    // بيتكتب في قاعدة البيانات والشارة في لوحة المحادثة تفضل على القيمة
    // القديمة — لأن `setSelectedConv` مش بيتنفّذ أصلاً لما التوقيع ما يتغيّرش.
    (x.stageOverride as string) ?? '',
    (x.hasReceivedQuote as boolean) ?? false,
    (x.optedOut as boolean) ?? false,
    c.sanad?.seq ?? 0,
    c.sanad?.owner ?? '',
    c.sanad?.stage ?? '',
    c.sanad?.stopped ?? false,
    c.sanad?.handoff?.reason ?? '',
    // حقول التغطية. من غيرها، محادثة بتتحوّل من «تغطية» لـ«بتاعتي» (أو العكس)
    // بتفضل شايلة الشارة القديمة — التوقيع ما بيتغيّرش فـ`setSelectedConv` ما
    // بتتنفّذش أصلاً. نفس فخ `ownerLocked` اللي فوق.
    (x.needsCoverage as boolean) ?? false,
    (x.escalated as boolean) ?? false,
    ((x.coveredBy as string[] | string | null | undefined) ?? []).toString(),
    (x.serviceWindowExpiresAt as { seconds?: number } | undefined)?.seconds ?? 0,
    ((x.tags as string[]) ?? []).join(','),
  ].join('|');
}

/**
 * Apply a snapshot INCREMENTALLY to a keyed cache.
 *
 * The handlers used to do `snapshot.docs.map(d => ({ id: d.id, ...d.data(), channel }))`,
 * which rebuilds every one of up to 1,000 objects — each spreading a ~3.4 KB document —
 * on EVERY snapshot. A snapshot fires whenever any field on any of those documents
 * changes, and the AI pipeline alone writes a conversation ~9 times per inbound message.
 *
 * `docChanges()` returns only what actually moved, so a single incoming message touches
 * one entry instead of a thousand. Just as important, every unchanged entry keeps its
 * object IDENTITY, which is what lets the memoised row skip re-rendering — without this,
 * React.memo on the rows is defeated no matter how the props are shaped.
 */
function applySnapshot(
  cache: Map<string, ConversationItem>,
  snapshot: {
    docChanges: () => Array<{ type: string; doc: { id: string; data: () => unknown } }>;
    metadata: { fromCache: boolean; hasPendingWrites: boolean };
  },
  channel: WhatsAppChannel,
): void {
  // Every inbox list listener lands here, so this one call meters all of them.
  meterSnapshot('conv-' + channel, snapshot);
  for (const change of snapshot.docChanges()) {
    if (change.type === 'removed') {
      cache.delete(change.doc.id);
    } else {
      cache.set(change.doc.id, {
        id: change.doc.id,
        ...(change.doc.data() as object),
        channel,
      } as ConversationItem);
    }
  }
}

/** Does a deep link's optional `&channel=` allow this listener to claim the target? */
function deepLinkWants(wanted: string | null, ch: WhatsAppChannel): boolean {
  return !wanted || wanted === ch;
}

function getMonthRange(monthKey: string): { start: Timestamp; end: Timestamp } {
  // monthKey format: "YYYY-MM" e.g. "2026-04"
  const [yearStr, monthStr] = monthKey.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10) - 1; // JS months are 0-indexed
  const start = new Date(year, month, 1, 0, 0, 0, 0);
  const end = new Date(year, month + 1, 1, 0, 0, 0, 0);
  return { start: Timestamp.fromDate(start), end: Timestamp.fromDate(end) };
}

export default function WhatsAppInboxPage() {
  const { user, loading: userLoading } = useUser();
  const registry = useBrandRegistry();
  const router = useRouter();
  const searchParams = useSearchParams();
  const firestore = useFirestore();
  const pendingConversationId = useRef(searchParams.get('conversation'));
  // `&channel=` on a deep link: the same phone can be a thread on BOTH official lines
  // (Cveeez + PromptMaster share the digits-only id). Without it, a PromptMaster
  // notification opened whichever listener happened to find that id first.
  const pendingChannel = useRef(searchParams.get('channel'));

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [salesConversations, setSalesConversations] = useState<ConversationItem[]>([]);
  const [messengerConversations, setMessengerConversations] = useState<ConversationItem[]>([]);
  const [gatewayConversations, setGatewayConversations] = useState<ConversationItem[]>([]);
  const [gatewayTeamConversations, setGatewayTeamConversations] = useState<ConversationItem[]>([]);
  const [convsLoading, setConvsLoading] = useState(true);
  const [salesConvsLoading, setSalesConvsLoading] = useState(true);
  const [messengerConvsLoading, setMessengerConvsLoading] = useState(true);
  const [gatewayConvsLoading, setGatewayConvsLoading] = useState(true);
  // xl+ (1280px): the owner's screen is 1536 CSS px (125% Windows scaling) — the 1600px gate hid the
  // pane from him. The top bar is gone on md+, which pays for the two-row chat header at this width.
  const showCustomer360 = useMediaQuery('(min-width: 1280px)');
  const [selectedConv, setSelectedConv] = useState<ConversationItem | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileShowChat, setMobileShowChat] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [channelFilter, setChannelFilter] = useState<'all' | WhatsAppChannel>('all');
  // Month filter (web only — null = all/recent, "YYYY-MM" = specific month)
  const [monthFilter, setMonthFilter] = useState<string | null>(null);
  const [hideSanad, setHideSanad] = useState(false);
  useEffect(() => {
    try { setHideSanad(localStorage.getItem('inbox_hide_sanad') === 'true'); } catch { /* storage unavailable */ }
  }, []);
  const onHideSanadChange = useCallback((hide: boolean) => {
    setHideSanad(hide);
    try { localStorage.setItem('inbox_hide_sanad', String(hide)); } catch { /* session only */ }
  }, []);
  // Moderator-only: when on, show only conversations assigned to me + unassigned.
  // Defaults OFF — deliberately. An earlier version defaulted it ON to cut the
  // ~1,450-thread list down, but with the scoped listeners disabled (see scopeToMe
  // below) that hid colleagues' threads client-side and reproduced the exact "where
  // did my conversation go" confusion it was meant to fix. It stays a manual toggle.
  const [myConvsOnly, setMyConvsOnly] = useState(false);
  // Admin-only: filter conversations by a chosen active moderator (null = all)
  const [activeModerators, setActiveModerators] = useState<{ id: string; name: string }[]>([]);
  const [selectedModeratorId, setSelectedModeratorId] = useState<string | null>(null);
  const selectedConvRef = useRef<string | null>(null);
  // Signature of the currently-displayed selected conversation — lets the
  // snapshot handlers skip no-op setSelectedConv calls.
  const selectedSigRef = useRef<string | null>(null);
  const pendingNewConvRef = useRef<{ id: string; channel: WhatsAppChannel } | null>(null);
  // مفتاح المحادثة اللي عدّت حارس الحصرية **عند فتحها**. شوف الحارس نفسه تحت.
  const openGuardKeyRef = useRef<string | null>(null);

  const userRole = (user as { role?: string })?.role;
  const userId = (user as { uid?: string })?.uid || '';
  // Stable primitive derived from the user doc so downstream memos don't re-run
  // every time the presence heartbeat gives `user` a new object identity.
  const allowedBrandsKey = ((user as { allowedBrands?: string[] } | null)?.allowedBrands ?? []).join(',');

  // Presence heartbeat — every 10 minutes, was every 2.
  //
  // This writes users/{uid}.lastSeenAt, and each such write fans out to the seven
  // useUser listeners mounted across the dashboard shell (and, until it was fixed, tore
  // down and rebuilt the notifications listener). At 2 minutes that was ~30 cascades an
  // hour per moderator for a field nothing needs that fresh: the remaining readers
  // (the gateway webhook and the low-confidence AI alert) use a 10-minute window, and
  // distribution is now driven by the shift roster, not presence.
  //
  // NOT removed: `usePresenceHeartbeat` in the dashboard layout posts to a DIFFERENT
  // endpoint (/api/moderator/heartbeat) which does not touch users.lastSeenAt, so
  // dropping this one entirely would have let that field go stale.
  useEffect(() => {
    if (!userId || !ALLOWED_ROLES.includes(userRole || '')) return;

    const sendHeartbeat = () => {
      apiFetch('/api/whatsapp/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      }).catch(() => {});
    };

    sendHeartbeat();
    const interval = setInterval(sendHeartbeat, 10 * 60 * 1000);
    return () => clearInterval(interval);
  }, [userId, userRole]);

  // Native push notifications (only on Capacitor mobile app)
  useEffect(() => {
    if (!userId || !ALLOWED_ROLES.includes(userRole || '')) return;
    import('@/lib/native/push').then(({ initPushNotifications }) => {
      initPushNotifications(userId).catch(() => {});
    }).catch(() => {});
  }, [userId, userRole]);

  // Toggle full-screen chat mode on mobile (hides BottomNav + Header + padding)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (mobileShowChat) {
      document.body.classList.add('whatsapp-chat-open');
    } else {
      document.body.classList.remove('whatsapp-chat-open');
    }
    return () => {
      document.body.classList.remove('whatsapp-chat-open');
    };
  }, [mobileShowChat]);

  // Native Android back button: when in chat view, back returns to conversation list
  useEffect(() => {
    if (!mobileShowChat) return;
    let cleanup: (() => void) | undefined;
    import('@/lib/native/setup').then(({ pushBackHandler }) => {
      cleanup = pushBackHandler(() => {
        setMobileShowChat(false);
        return true;
      });
    }).catch(() => {});
    return () => {
      if (cleanup) cleanup();
    };
  }, [mobileShowChat]);

  // Mobile web back button: when in chat view, the browser/Android back gesture
  // returns to the conversation list instead of leaving the page. We push one
  // history entry on open and let popstate flip the view back. (Native uses the
  // Capacitor handler above.)
  useEffect(() => {
    if (!mobileShowChat) return;
    if (Capacitor.isNativePlatform()) return;
    window.history.pushState({ waChat: true }, '');
    const onPop = () => setMobileShowChat(false);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [mobileShowChat]);

  // Ctrl/Cmd+K → open the jump-to-conversation palette (only for inbox roles).
  useEffect(() => {
    if (!ALLOWED_ROLES.includes(userRole || '')) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setJumpOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [userRole]);

  // Keep ref in sync with selected conversation. Stored as "id|channel" because
  // conversation doc IDs are bare phone numbers in BOTH collections — a client
  // who messaged both numbers yields two docs with the SAME id, and matching by
  // id alone let either listener silently flip the open chat to the other
  // channel (wrong send endpoint + wrong messages collection).
  useEffect(() => {
    selectedConvRef.current = selectedConv ? `${selectedConv.id}|${selectedConv.channel || 'cveeez'}` : null;
    selectedSigRef.current = selectedConv ? convSignature(selectedConv) : null;
  }, [selectedConv]);

  // Auth guard
  useEffect(() => {
    if (!userLoading && (!user || !ALLOWED_ROLES.includes(userRole || ''))) {
      router.push('/dashboard');
    }
  }, [user, userLoading, userRole, router]);

  // Moderators land on their OWN queue by default (assigned to me + unassigned).
  // Applied once, when the role first resolves, so a moderator who deliberately
  // turns it off keeps it off for the rest of the session.
  const myConvsDefaultApplied = useRef(false);
  useEffect(() => {
    if (myConvsDefaultApplied.current || !userRole) return;
    myConvsDefaultApplied.current = true;
    // Default OFF again. With the scoped listeners disabled above, forcing this on
    // would hide colleagues' threads client-side and reproduce the same "where did my
    // conversation go" confusion. The toggle is restored below so a moderator can
    // still narrow to their own queue when they want to.
    if (userRole === 'moderator') setMyConvsOnly(false);
  }, [userRole]);

  // Admin-only: load active moderators once (one-time read, no live listener).
  useEffect(() => {
    if (!firestore || userRole !== 'admin') return;
    let cancelled = false;
    (async () => {
      try {
        const snap = await getDocs(query(collection(firestore, 'users'), where('role', '==', 'moderator')));
        if (cancelled) return;
        const list = snap.docs
          .map(d => ({ id: d.id, ...(d.data() as { name?: string; isActive?: boolean }) }))
          .filter(u => u.isActive !== false)
          .map(u => ({ id: u.id, name: u.name || u.id }))
          .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
        setActiveModerators(list);
      } catch (e) {
        console.error('Failed to load active moderators:', e);
      }
    })();
    return () => { cancelled = true; };
  }, [firestore, userRole]);

  // Real-time conversations listener (Cveeez) — platform-aware + ownership-scoped
  useEffect(() => {
    if (!firestore) return;
    // Wait for the user before subscribing. `userRole`/`userId` are undefined on the
    // first render, so without this the effect would first attach the UNSCOPED
    // limit(1000) query and only swap to the ~100-doc scoped one once the user
    // resolved — paying the full 1,000-document download on every single page load,
    // which is precisely the slow moment moderators complain about.
    if (userLoading) return;
    const isApp = isCompactClient();

    // DO NOT re-introduce per-moderator query scoping here.
    //
    // A `where('assignedModerator', 'in', [uid, 'AI'])` + limit(100) version shipped
    // 2026-07-26 and was reverted the same day. It was correct in principle and wrong
    // in practice: it made conversations LOOK lost, which is far worse than being slow.
    //   1. The `in` returns both sets MERGED and capped. ~2,257 AI-owned threads are
    //      written constantly (AI replies, follow-ups, classification), so they kept
    //      bubbling to the top of the 100-doc window and pushing a moderator's OWN
    //      threads out of it. People watched their own work vanish.
    //   2. A new conversation surfaced through the unassigned tail for everyone, then
    //      dropped out for all but its assignee — "appears then disappears".
    //   3. needsCoverage clearing on a reply removed a thread from everyone else's view.
    //
    // The right lever for weight is docChanges() + row memoisation + paging (all in
    // place below), which cut WORK without changing what anyone can see.
    //
    // The revert left `const scopeToMe = false` behind, which made three query arms and
    // two whole listeners (an unassigned tail and the shift-coverage queue) permanently
    // unreachable — both of those only existed to re-add threads the SCOPED query would
    // have excluded, so they are correctly gone now that the query is unscoped. Removed
    // 2026-08-01; restore from commit 12f2d44 if scoping is ever attempted again.

    const baseRef = collection(firestore, 'whatsapp_conversations');
    let recentQ;
    if (isApp) {
      // Mobile: today + yesterday only (lighter).
      recentQ = query(baseRef, where('lastMessageAt', '>=', getStartOfYesterdayTimestamp()), orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_COMPACT));
    } else if (monthFilter) {
      // Web with month filter: that specific month range. Kept at the
      // production-proven 2000 cap so no month's conversations are hidden.
      const { start, end } = getMonthRange(monthFilter);
      recentQ = query(baseRef, where('lastMessageAt', '>=', start), where('lastMessageAt', '<', end), orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_MONTH));
    } else {
      // Managers/admins keep the full view.
      recentQ = query(baseRef, orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_DESKTOP));
    }

    // Keyed caches, mutated in place by applySnapshot so unchanged conversations keep
    // their object identity across snapshots.
    const recentMap = new Map<string, ConversationItem>();
    const taggedMap = new Map<string, ConversationItem>();

    const merge = () => {
      const map = new Map<string, ConversationItem>();
      for (const c of recentMap.values()) map.set(c.id, c);
      for (const c of taggedMap.values()) map.set(c.id, c);
      const merged = Array.from(map.values());
      merged.sort((a, b) => (b.lastMessageAt?.seconds || 0) - (a.lastMessageAt?.seconds || 0));
      setConversations(merged);
      setConvsLoading(false);
    };

    const handleRecentSnapshot = () => {
      const allConvs = [...recentMap.values(), ...taggedMap.values()];
      const seen = new Set<string>();
      const convs = allConvs.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));

      // Auto-select conversation from URL query param (e.g., from follow-up page).
      // Only consume the pending id when the target is actually found — the first
      // snapshot is often a stale cache snapshot that doesn't include it yet — and
      // stop waiting once the user manually opened another conversation.
      if (pendingConversationId.current) {
        if (selectedConvRef.current) {
          pendingConversationId.current = null;
        } else {
          const target = deepLinkWants(pendingChannel.current, 'cveeez')
            ? convs.find((c) => c.id === pendingConversationId.current)
            : undefined;
          if (target) {
            setSelectedConv(target);
            setMobileShowChat(true);
            pendingConversationId.current = null;
            return;
          }
        }
      }

      // Update selected conversation data via ref (avoids stale closure).
      // Match id AND channel — same phone may exist in both collections.
      const currentKey = selectedConvRef.current;
      if (currentKey) {
        const [cid, cch] = currentKey.split('|');
        if (cch === 'cveeez') {
          const updated = convs.find((c) => c.id === cid);
          // Skip if nothing the chat panel renders actually changed.
          if (updated && convSignature(updated) !== selectedSigRef.current) {
            selectedSigRef.current = convSignature(updated);
            setSelectedConv(updated);
          }
        }
      }

      // Auto-select new conversation created via NewConversationDialog
      if (pendingNewConvRef.current?.channel === 'cveeez') {
        const target = convs.find((c) => c.id === pendingNewConvRef.current!.id);
        if (target) {
          setSelectedConv(target);
          setMobileShowChat(true);
          selectedConvRef.current = `${target.id}|cveeez`;
          pendingNewConvRef.current = null;
        }
      }
    };

    // No includeMetadataChanges: we never read snapshot.metadata, and enabling
    // it doubled every local write into a pending + acknowledged snapshot, each
    // remapping ~1000 docs and re-rendering the list for no visible change.
    const unsubRecent = listenRecentConversations({
      channel: 'cveeez',
      query: recentQ,
      view: recentFeedView(isApp, monthFilter),
      next: (snapshot) => {
        applySnapshot(recentMap, snapshot, 'cveeez');
        merge();
        handleRecentSnapshot();
      },
      error: (error) => {
        console.error('Error listening to conversations:', error);
        setConvsLoading(false);
      },
    });

    // Mobile-only: also subscribe to tagged conversations (purchased/completed) regardless of date
    let unsubTagged: (() => void) | null = null;
    if (isApp) {
      const taggedQ = query(
        baseRef,
        where('tags', 'array-contains-any', TAGGED_FILTER),
        orderBy('lastMessageAt', 'desc'),
        limit(100)
      );
      unsubTagged = onSnapshot(
        taggedQ,
        (snapshot) => {
          applySnapshot(taggedMap, snapshot, 'cveeez');
          merge();
        },
        (err) => console.warn('Tagged conversations listener error:', err)
      );
    }

    return () => {
      unsubRecent();
      if (unsubTagged) unsubTagged();
    };
  }, [firestore, monthFilter, userRole, userId, userLoading]);

  // Real-time conversations listener (PromptMaster / Sales) — platform-aware scope
  useEffect(() => {
    if (!firestore) return;
    // Wait for auth: a listen sent before the credential is attached is rejected by the
    // rules, and onSnapshot does NOT retry a permission-denied — the channel stays dead
    // for the rest of the session and that inbox tab silently shows nothing until reload.
    if (userLoading) return;
    const isApp = isCompactClient();

    const baseRef = collection(firestore, 'sales_whatsapp_conversations');
    let recentQ;
    if (isApp) {
      recentQ = query(baseRef, where('lastMessageAt', '>=', getStartOfYesterdayTimestamp()), orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_COMPACT));
    } else if (monthFilter) {
      const { start, end } = getMonthRange(monthFilter);
      recentQ = query(baseRef, where('lastMessageAt', '>=', start), where('lastMessageAt', '<', end), orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_MONTH));
    } else {
      recentQ = query(baseRef, orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_DESKTOP));
    }

    const recentSalesMap = new Map<string, ConversationItem>();
    const taggedSalesMap = new Map<string, ConversationItem>();

    const mergeSales = () => {
      const map = new Map<string, ConversationItem>();
      for (const c of recentSalesMap.values()) map.set(c.id, c);
      for (const c of taggedSalesMap.values()) map.set(c.id, c);
      const merged = Array.from(map.values());
      merged.sort((a, b) => (b.lastMessageAt?.seconds || 0) - (a.lastMessageAt?.seconds || 0));
      setSalesConversations(merged);
      setSalesConvsLoading(false);
    };

    const handleSalesSnapshot = () => {
      const allConvs = [...recentSalesMap.values(), ...taggedSalesMap.values()];
      const seen = new Set<string>();
      const convs = allConvs.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));

      // Deep link (?conversation=) may target a sales conversation too — e.g.
      // quality-check notifications link to sales ids. Same consume-only-when-found
      // rule as the cveeez handler.
      if (pendingConversationId.current && !selectedConvRef.current && deepLinkWants(pendingChannel.current, 'promptmaster')) {
        const target = convs.find((c) => c.id === pendingConversationId.current);
        if (target) {
          setSelectedConv(target);
          setMobileShowChat(true);
          pendingConversationId.current = null;
        }
      }

      // Match id AND channel — same phone may exist in both collections.
      const currentKey = selectedConvRef.current;
      if (currentKey) {
        const [cid, cch] = currentKey.split('|');
        if (cch === 'promptmaster') {
          const updated = convs.find((c) => c.id === cid);
          if (updated && convSignature(updated) !== selectedSigRef.current) {
            selectedSigRef.current = convSignature(updated);
            setSelectedConv(updated);
          }
        }
      }

      if (pendingNewConvRef.current?.channel === 'promptmaster') {
        const target = convs.find((c) => c.id === pendingNewConvRef.current!.id);
        if (target) {
          setSelectedConv(target);
          setMobileShowChat(true);
          selectedConvRef.current = `${target.id}|promptmaster`;
          pendingNewConvRef.current = null;
        }
      }
    };

    const unsubRecent = listenRecentConversations({
      channel: 'promptmaster',
      query: recentQ,
      view: recentFeedView(isApp, monthFilter),
      next: (snapshot) => {
        applySnapshot(recentSalesMap, snapshot, 'promptmaster');
        mergeSales();
        handleSalesSnapshot();
      },
      error: (error) => {
        console.error('Error listening to sales conversations:', error);
        setSalesConvsLoading(false);
      },
    });

    let unsubTagged: (() => void) | null = null;
    if (isApp) {
      const taggedQ = query(
        baseRef,
        where('tags', 'array-contains-any', TAGGED_FILTER),
        orderBy('lastMessageAt', 'desc'),
        limit(100)
      );
      unsubTagged = onSnapshot(
        taggedQ,
        (snapshot) => {
          applySnapshot(taggedSalesMap, snapshot, 'promptmaster');
          mergeSales();
        },
        (err) => console.warn('Tagged sales conversations listener error:', err)
      );
    }

    return () => {
      unsubRecent();
      if (unsubTagged) unsubTagged();
    };
  }, [firestore, monthFilter, userLoading]);

  // Real-time conversations listener (Messenger) — keyed on PSID, not phone.
  useEffect(() => {
    if (!firestore) return;
    // Wait for auth: a listen sent before the credential is attached is rejected by the
    // rules, and onSnapshot does NOT retry a permission-denied — the channel stays dead
    // for the rest of the session and that inbox tab silently shows nothing until reload.
    if (userLoading) return;
    const isApp = isCompactClient();

    const messengerMap = new Map<string, ConversationItem>();
    const baseRef = collection(firestore, 'messenger_conversations');
    let recentQ;
    if (isApp) {
      recentQ = query(baseRef, where('lastMessageAt', '>=', getStartOfYesterdayTimestamp()), orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_COMPACT));
    } else if (monthFilter) {
      const { start, end } = getMonthRange(monthFilter);
      recentQ = query(baseRef, where('lastMessageAt', '>=', start), where('lastMessageAt', '<', end), orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_MONTH));
    } else {
      recentQ = query(baseRef, orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_DESKTOP));
    }

    const handleMessengerSnapshot = (convs: ConversationItem[]) => {
      // Deep link (?conversation=) may target a messenger conversation too.
      if (pendingConversationId.current && !selectedConvRef.current && deepLinkWants(pendingChannel.current, 'messenger')) {
        const target = convs.find((c) => c.id === pendingConversationId.current);
        if (target) {
          setSelectedConv(target);
          setMobileShowChat(true);
          pendingConversationId.current = null;
        }
      }

      // Keep the open conversation's data fresh (match id AND channel).
      const currentKey = selectedConvRef.current;
      if (currentKey) {
        const [cid, cch] = currentKey.split('|');
        if (cch === 'messenger') {
          const updated = convs.find((c) => c.id === cid);
          if (updated && convSignature(updated) !== selectedSigRef.current) {
            selectedSigRef.current = convSignature(updated);
            setSelectedConv(updated);
          }
        }
      }
    };

    const unsub = listenRecentConversations({
      channel: 'messenger',
      query: recentQ,
      view: recentFeedView(isApp, monthFilter),
      next: (snapshot) => {
        applySnapshot(messengerMap, snapshot, 'messenger');
        const convs = Array.from(messengerMap.values())
          .sort((a, b) => (b.lastMessageAt?.seconds || 0) - (a.lastMessageAt?.seconds || 0));
        setMessengerConversations(convs);
        setMessengerConvsLoading(false);
        handleMessengerSnapshot(convs);
      },
      error: (error) => {
        console.error('Error listening to messenger conversations:', error);
        setMessengerConvsLoading(false);
      },
    });

    return () => unsub();
  }, [firestore, monthFilter, userLoading]);

  // Keep the open gateway conversation fresh, preferring the main listener on overlap.
  useEffect(function refreshOpenGatewayConversation() {
    const [id, channel] = selectedConvRef.current?.split('|') ?? [];
    if (channel !== 'gateway') return;
    const updated = gatewayConversations.find(c => c.id === id) ?? gatewayTeamConversations.find(c => c.id === id);
    if (updated && convSignature(updated) !== selectedSigRef.current) {
      selectedSigRef.current = convSignature(updated);
      setSelectedConv(updated);
    }
  }, [gatewayConversations, gatewayTeamConversations]);

  useEffect(() => {
    if (!firestore || userLoading || !hideSanad || monthFilter !== null) return;
    const view = recentFeedView(isCompactClient(), monthFilter);
    if (!view) return;
    const teamMap = new Map<string, ConversationItem>();
    const clear = () => setGatewayTeamConversations([]);
    const unsubscribe = subscribeOptionalInboxFeed('gateway_team', view, snapshot => {
      applySnapshot(teamMap, snapshot, 'gateway');
      setGatewayTeamConversations([...teamMap.values()]);
    }, clear);
    return () => {
      unsubscribe();
      clear();
    };
  }, [firestore, userLoading, hideSanad, monthFilter]);

  // Real-time conversations listener (Gateway / WAHA) — doc id = `${session}__${phone}`, brand-tagged.
  useEffect(() => {
    if (!firestore) return;
    // Wait for auth: a listen sent before the credential is attached is rejected by the
    // rules, and onSnapshot does NOT retry a permission-denied — the channel stays dead
    // for the rest of the session and that inbox tab silently shows nothing until reload.
    if (userLoading) return;
    const isApp = isCompactClient();
    const gatewayMap = new Map<string, ConversationItem>();
    const baseRef = collection(firestore, 'gateway_conversations');
    let recentQ;
    if (isApp) {
      recentQ = query(baseRef, where('lastMessageAt', '>=', getStartOfYesterdayTimestamp()), orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_COMPACT));
    } else if (monthFilter) {
      const { start, end } = getMonthRange(monthFilter);
      recentQ = query(baseRef, where('lastMessageAt', '>=', start), where('lastMessageAt', '<', end), orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_MONTH));
    } else {
      recentQ = query(baseRef, orderBy('lastMessageAt', 'desc'), limit(LIST_LIMIT_DESKTOP));
    }
    const unsub = listenRecentConversations({
      channel: 'gateway',
      query: recentQ,
      view: recentFeedView(isApp, monthFilter),
      next: (snapshot) => {
        applySnapshot(gatewayMap, snapshot, 'gateway');
        const convs = Array.from(gatewayMap.values())
          .sort((a, b) => (b.lastMessageAt?.seconds || 0) - (a.lastMessageAt?.seconds || 0));
        setGatewayConversations(convs);
        setGatewayConvsLoading(false);
        // Honor a ?conversation= deep link that targets a gateway conversation.
        if (pendingConversationId.current && !selectedConvRef.current && deepLinkWants(pendingChannel.current, 'gateway')) {
          const target = convs.find((c) => c.id === pendingConversationId.current);
          if (target) {
            setSelectedConv(target);
            setMobileShowChat(true);
            pendingConversationId.current = null;
          }
        }
      },
      error: (error) => {
        console.error('Error listening to gateway conversations:', error);
        setGatewayConvsLoading(false);
      },
    });
    return () => unsub();
  }, [firestore, monthFilter, userLoading]);

  // ── «محادثاتي» — ليسنر **مضاف** فوق نافذة الأحدث ──────────────────────────
  //
  // الليسنرز اللي فوق بتجيب **الأحدث عالميًا** (400 على الويب، ومن امبارح بحد 150
  // على الموبايل) وبعدين الحصرية بتتطبّق في المتصفح. ده كان سليم أيام ما كل واحد
  // بيشوف كل حاجة — النافذة كانت «أحدث» وخلاص، زي ما مكتوب فوق. مع الحصرية بقى
  // معناها حاجة تانية خالص: المودريتور بيشوف **نصيبه هو** من الـ400، وأي عميل
  // بتاعه سكت أطول من عمر النافذة بيختفي من عنده هو بالذات والمدير شايفه عادي.
  // القياس (3 سبتمبر 2026): أحدث 200 محادثة رسمية بتغطي 5 أيام بس، يعني الـ400
  // ≈ عشر أيام على الويب، ويومين على الموبايل. ودي شكوى «مش بيظهرله الرسايل
  // بتاعته» بالحرف.
  //
  // ⚠️ ده **مش** رجوع لتقييد الاستعلام اللي اترجع في 26 يوليو 2026 (شوف التعليق
  // الطويل فوق). ده استعلام إضافي بيضيف مستندات ومستحيل يخفي أي حاجة: لو فشل
  // (فهرس ناقص مثلاً) الإنبوكس بيفضل زي ما هو بالظبط — عشان كده الخطأ بيتسجّل وبس.
  //
  // فهرس `(assignedModerator ASC, lastMessageAt DESC)` منشور فعلاً على
  // `whatsapp_conversations` (اتجرّب على الإنتاج)؛ نظيره على `gateway_conversations`
  // اتضاف لـ`firestore.indexes.json` ومحتاج نشر يدوي — لحد ما يتنشر، ذراع البوابة
  // بس هي اللي بتسجّل خطأ والباقي شغال.
  const [myConversations, setMyConversations] = useState<ConversationItem[]>([]);
  useEffect(() => {
    if (!firestore || userLoading || userRole !== 'moderator' || !userId) {
      setMyConversations([]);
      return;
    }
    // البوابة `${session}__${phone}` مابتتصادمش مع حد. لكن الخطين الرسميين (سيفيز
    // وبرومبت ماستر) الـid فيهم رقم تليفون مجرّد، وعميل كلّم الاتنين بيبقى ليه نفس
    // الـid في المجموعتين — فكل قناة ليها خريطة لوحدها، وإلا واحدة منهم كانت هتدوس
    // على التانية وتختفي.
    const mineByChannel = new Map<WhatsAppChannel, Map<string, ConversationItem>>();
    const channels: Array<[string, WhatsAppChannel]> = [
      ['whatsapp_conversations', 'cveeez'],
      ['gateway_conversations', 'gateway'],
      // برومبت ماستر بقى عليها ملكية (أكتوبر 2026) — نفس السبب بالحرف: عميل بتاعك
      // سكت أطول من نافذة الأحدث كان هيختفي من عندك. فهرس
      // (assignedModerator ASC, lastMessageAt DESC) عليها في firestore.indexes.json.
      ['sales_whatsapp_conversations', 'promptmaster'],
    ];
    const subs = channels.map(([col, channel]) => onSnapshot(
      query(
        collection(firestore, col),
        where('assignedModerator', '==', userId),
        orderBy('lastMessageAt', 'desc'),
        limit(MY_CONVS_LIMIT),
      ),
      (snapshot) => {
        if (!mineByChannel.has(channel)) mineByChannel.set(channel, new Map());
        applySnapshot(mineByChannel.get(channel)!, snapshot, channel);
        setMyConversations([...mineByChannel.values()].flatMap((m) => Array.from(m.values())));
      },
      (error) => console.error(`[inbox] my-conversations listener (${col}) failed`, error),
    ));
    return () => subs.forEach((unsub) => unsub());
  }, [firestore, userLoading, userRole, userId]);

  // Deep-link fallback. A ?conversation= target that sits OUTSIDE a moderator's
  // scoped listener — which is exactly what an escalation push for a colleague's
  // thread is — never lands in any cache, so the auto-select in the snapshot
  // handlers can't find it and the notification silently does nothing. Once every
  // listener has settled, fetch the document directly instead. Reads are permitted
  // by firestore.rules for any operator; the per-brand guard below still applies.
  useEffect(() => {
    if (!firestore || !pendingConversationId.current || selectedConvRef.current) return;
    if (convsLoading || salesConvsLoading || messengerConvsLoading || gatewayConvsLoading) return;

    const targetId = pendingConversationId.current;
    let cancelled = false;
    (async () => {
      const CANDIDATES: Array<[string, WhatsAppChannel]> = [
        ['whatsapp_conversations', 'cveeez'],
        ['sales_whatsapp_conversations', 'promptmaster'],
        ['gateway_conversations', 'gateway'],
        ['messenger_conversations', 'messenger'],
      ];
      for (const [col, channel] of CANDIDATES) {
        if (cancelled) return;
        if (!deepLinkWants(pendingChannel.current, channel)) continue;
        try {
          const snap = await getDoc(doc(firestore, col, targetId));
          if (snap.exists()) {
            if (cancelled) return;
            setSelectedConv({ id: snap.id, ...snap.data(), channel } as ConversationItem);
            setMobileShowChat(true);
            pendingConversationId.current = null;
            return;
          }
        } catch { /* wrong collection or denied — try the next */ }
      }
      console.warn(`[inbox] deep-linked conversation ${targetId} not found in any channel`);
    })();
    return () => { cancelled = true; };
  }, [firestore, convsLoading, salesConvsLoading, messengerConvsLoading, gatewayConvsLoading]);

  // Server-side search results (moderators only). A scoped moderator streams just
  // their own slice, so the client-side search box can only match what was
  // downloaded. This keeps "find the customer who just called" working — including
  // when the thread belongs to a colleague — without un-scoping the listeners.
  const [searchResults, setSearchResults] = useState<ConversationItem[]>([]);
  useEffect(() => {
    const q = searchQuery.trim();
    if (userRole !== 'moderator' || q.length < 3) {
      setSearchResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      apiFetch(`/api/whatsapp/search?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((d) => { if (!cancelled) setSearchResults((d.results || []) as ConversationItem[]); })
        .catch(() => { if (!cancelled) setSearchResults([]); });
    }, 350); // debounce — one request per pause, not per keystroke
    return () => { cancelled = true; clearTimeout(timer); };
  }, [searchQuery, userRole]);

  /**
   * هل ده بحث **برقم**؟ ده الاستثناء الوحيد اللي بيكسر الحصرية.
   *
   * قيمة منطقية مش النص الخام: الميمو مهتم بـ**هل** الاستثناء شغال بس، فالاعتماد
   * على `searchQuery` نفسه كان بيعيد بناء وترتيب المصفوفة المدموجة مع كل ضغطة
   * زرار ويكسر الميمو بتاع `ConversationList` من غير أي داعي.
   *
   * ⚠️ كان `searchQuery.trim().length > 0` — أي نص. يعني حرف واحد في خانة البحث
   * كان بيلغي الحصرية بالكامل، والبحث بيطابق الاسم ونص آخر رسالة كمان، فأي
   * مودريتور يكتب «ا» ويتصفح إنبوكس الشركة كله. الغرض المكتوب للاستثناء كان
   * حالة واحدة بس:
   * «العميل بيتصل وأنا بدوّر عليه برقمه» — ودي اللي فضلت شغالة.
   *
   * 6 أرقام = أقصر حاجة تعتبر بحث برقم فعلاً (آخر 6 من الموبايل)، وفي نفس الوقت
   * أطول من أي رقم جوّه اسم أو رسالة.
   *
   * ⚠️ الأرقام العربية-الهندية (٠١٢٣٤٥٦٧٨٩) **مش** بتعدّي من `\d` — فمودريتور
   * بيكتب رقم العميل من كيبورد عربي كان بياخد `false` وما يلاقيش حاجة، وهي
   * الحالة الوحيدة اللي الاستثناء اتعمل عشانها أصلاً. المشروع بينرمل الأرقام دي
   * في 6 أماكن تانية؛ بننرملها هنا كمان قبل العدّ.
   */
  const isPhoneLookup = searchQuery
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))   // ٠-٩
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))   // ۰-۹ (فارسي)
    .replace(/\D/g, '').length >= 6;

  // Merge and sort conversations from all channels
  const allConversations = useMemo(() => {
    let merged = [...conversations, ...salesConversations, ...messengerConversations, ...gatewayConversations];
    const includeTeam = hideSanad && monthFilter === null && gatewayTeamConversations.length > 0;
    if (includeTeam || myConversations.length > 0 || searchResults.length > 0) {
      // Live listener docs win on collision — they are fresher and carry every field.
      const seen = new Set(merged.map((c) => `${c.id}|${c.channel}`));
      const add = (c: ConversationItem) => {
        const key = `${c.id}|${c.channel}`;
        if (seen.has(key)) return;
        seen.add(key);
        merged.push(c);
      };
      // محادثات المودريتور نفسه اللي وقعت بره نافذة الأحدث.
      myConversations.forEach(add);
      if (includeTeam) gatewayTeamConversations.forEach(add);
      // Server hits fill the gaps the recency window can't cover.
      searchResults.forEach(add);
    }
    merged.sort((a, b) => (b.lastMessageAt?.seconds || 0) - (a.lastMessageAt?.seconds || 0));
    if (channelFilter !== 'all') {
      merged = merged.filter(c => c.channel === channelFilter);
    }
    // أرشفة بدل مسح (أكتوبر 2026): المؤرشفة بتتخبى لحد ما العميل يبعت تاني؛ البحث بالرقم بيلاقيها.
    if (!isPhoneLookup) {
      if (hideSanad) merged = merged.filter(c => !isSanadHandling(c));
      merged = merged.filter(c => !isHiddenByArchive(c as Parameters<typeof isHiddenByArchive>[0]));
    }
    // Per-brand access (Phase-6): a brand-scoped moderator sees ONLY their allowed brands (official +
    // gateway). Managers/admin and unscoped moderators (empty allowedBrands) see everything.
    // + قرار المالك (أكتوبر 2026): عملاؤه هو في براند اتشال منه بيفضلوا ظاهرين له (التوزيع الجاي
    // بس هو اللي بيتقفل) — نفس `canAccessConversationBrand` اللي السيرفر بيستخدمها.
    if (userRole === 'moderator' && allowedBrandsKey) {
      const allowed = allowedBrandsKey.split(',');
      merged = merged.filter(c => allowed.includes(conversationBrand(c.channel, (c as { brandId?: string }).brandId, registry))
        || ownsConversation(userId, c as Parameters<typeof ownsConversation>[1]));
    }
    // ── الحصرية (سياسة المالك، أغسطس 2026) ──────────────────────────────────
    // المودريتور بيشوف محادثاته هو بس + اللي بلا صاحب + بتاعت الـAI. مش سويتش
    // اختياري زي الأول — قاعدة. `myConvsOnly` بقى بيتحكم في **التصفية الإضافية**
    // بس (يخفي حتى اللي بلا صاحب)، مش في أصل الحصرية.
    //
    // البحث لسه مستثنى: مودريتور بيدوّر على عميل برقمه لازم يلاقيه حتى لو
    // المحادثة بتاعت زميله (العميل بيتصل، أو زميل بيطلب منه يشوف حاجة). من غير
    // الاستثناء ده البحث كان بيرجّع «لا توجد نتائج» على معظم الإنبوكس.
    //
    // ⚠️ ده تقييد عرض، مش تقييد قراءة: الاستعلام نفسه غير مقيّد وقواعد Firestore
    // بتسمح لأي مودريتور يقرا المجموعة. شوف ترويسة `src/lib/whatsapp/ownership.ts`.
    if (userRole === 'moderator' && userId && !isPhoneLookup) {
      merged = merged.filter(c => {
        // ⚠️ استثناءات القناة والتصعيد كانت مكتوبة هنا inline، والحارس اللي
        // بيمنع **فتح** محادثة مش بتاعتك مكانش عارف بيها — فالصف كان يبان
        // ويتقفل أول ما تدوس عليه. اتنقلوا جوّه `canSeeConversation` نفسها،
        // فالقايمة والفتح بينادوا نفس القاعدة بالحرف.
        if (!canSeeConversation(c as OwnableConversation, { uid: userId, role: userRole })) return false;
        // «محادثاتي بس» بقى تصفية فوق الحصرية: يخفي كمان اللي لسه بلا صاحب
        // واللي بتاعت الـAI، فالمودريتور يركّز على شغله هو.
        if (myConvsOnly) {
          const owner = ownerOf(c as OwnableConversation);
          return owner === userId;
        }
        return true;
      });
    }
    // Admin-only: show only the selected moderator's conversations
    if (userRole === 'admin' && selectedModeratorId) {
      merged = merged.filter(
        c => (c as { assignedModerator?: string }).assignedModerator === selectedModeratorId,
      );
    }
    return merged;
    // `allowedBrandsKey` (a string) instead of the raw `user` object: the 2-minute
    // presence heartbeat writes users/{uid}, which re-fires the useUser snapshot with
    // a brand-new object identity. Depending on `user` therefore rebuilt and re-sorted
    // this whole array ~720×/day for data that never changed.
  }, [conversations, salesConversations, messengerConversations, gatewayConversations, gatewayTeamConversations, hideSanad, monthFilter, myConversations, channelFilter, myConvsOnly, userRole, userId, selectedModeratorId, allowedBrandsKey, isPhoneLookup, searchResults, registry]);

  // Per-brand access guard (Phase-6): a scoped moderator can NEVER open a conversation outside their
  // brands — including via a ?conversation= deep-link that bypasses the filtered list. Covers every
  // selection path in one place.
  useEffect(() => {
    // اتقفلت → الحارس يرجع يفحص من أول وجديد لو اتفتحت تاني.
    if (!selectedConv) { openGuardKeyRef.current = null; return; }
    if (userRole !== 'moderator') return;
    const allowed = (user as { allowedBrands?: string[] } | null)?.allowedBrands;
    if (Array.isArray(allowed) && allowed.length > 0) {
      const brand = conversationBrand(selectedConv.channel, (selectedConv as { brandId?: string }).brandId, registry);
      // حد البراند بيتفحص على **كل** تحديث عن قصد — ده حد صلاحيات حقيقي
      // (المودريتور المقيّد بعلامة تجارية) مش علامة تشغيلية بتتقلب في اليوم
      // عشرين مرة، فمينفعش يستفيد من التثبيت اللي تحت.
      if (!allowed.includes(brand) && !ownsConversation(userId, selectedConv as Parameters<typeof ownsConversation>[1])) { setSelectedConv(null); return; }
    }
    // حارس الحصرية على **الفتح**، مش على العرض بس. الفلتر فوق بيشيل المحادثة من
    // القايمة، لكن `?conversation=<id>` بيختار المحادثة من غير ما يعدّي على القايمة
    // أصلاً — ولينك زي ده بيتبعت في الإشعارات وبيتنسخ بين الزمايل. من غير الحارس ده
    // كانت الحصرية بتتلف حواليها بلصق رابط.
    // ⚠️ الحارس ده كان **مختلف عن الفلتر فوق**: الفلتر عنده استثناء البحث والحارس
    // مالوش. النتيجة أثناء أي بحث: الصف يبان في القايمة، وأول ما تدوس عليه يتقفل
    // ويرجّعك لـ«اختر محادثة للبدء» من غير أي رسالة — نفس الباگ اللي الملف ده
    // اتكتب عشانه بالظبط، بس داخل من باب البحث بدل باب القناة والتصعيد.
    // الاتنين دلوقتي على نفس الشرط بالحرف.
    //
    // و`canKeepOpen` مش `canSeeConversation`: المحادثة المفتوحة قدامه مش بتتقفل
    // لمجرد إن عمر التغطية عدّى وهو بيكتب — العمر بيمنع الظهور، مش بيسحب من إيد حد.
    //
    // ── والحارس بيقيس **مرة واحدة عند الفتح** (سبتمبر 2026) ───────────────────
    // `canKeepOpen` كان بيتنفّذ على كل تحديث بيوصل للمستند، و`convSignature`
    // شايلة `needsCoverage` — يعني أي كتابة على العلامة دي كانت بتعيد الفحص.
    // السيناريو اللي المودريتورز اشتكوا منه بالحرف («المحادثة بتظهر وتختفي»):
    // مودريتورة فاتحة محادثة تغطية وبتكتب رد · زميلتها ترد عليها الأول ·
    // `saveOutboundMessage` بتنزّل `needsCoverage` وتحط الزميلة بس في
    // `coveredBy` · الشاشة تتقفل في وش الأولى وهي في نص الكلمة، من غير أي
    // رسالة. ودي حالة شيفت المسا بالذات، لأنه الشيفت الوحيد اللي بيشتغل على
    // بركة تغطية (محادثات ناس الصباحي).
    //
    // الحارس لسه بيمنع **الفتح** المش مسموح (اللينك المنسوخ، الإشعار، الديب
    // لينك) — ده بيتفحص أول ما المفتاح يتغيّر. اللي اتشال هو إعادة القفل بعد
    // ما بقت مفتوحة قدامه شرعًا.
    const openKey = `${selectedConv.id}|${selectedConv.channel || 'cveeez'}`;
    if (openGuardKeyRef.current === openKey) return;
    if (userId && !isPhoneLookup && !canKeepOpen(selectedConv as OwnableConversation, { uid: userId, role: userRole })) {
      setSelectedConv(null);
      return;
    }
    openGuardKeyRef.current = openKey;
  }, [selectedConv, user, userRole, userId, isPhoneLookup, registry]);

  // useCallback on all three handlers is what makes the React.memo on
  // ConversationList / ChatPanel actually do anything — a fresh arrow function per
  // render makes every memo comparison fail and the memo a no-op.
  const handleSelectConversation = useCallback((conv: ConversationItem) => {
    setSelectedConv(conv);
    setMobileShowChat(true);
  }, []);

  const handleNewConversation = useCallback((conversationId: string, channel: WhatsAppChannel) => {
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
      selectedConvRef.current = `${existing.id}|${existing.channel || 'cveeez'}`;
      pendingNewConvRef.current = null;
    }
  }, [conversations, salesConversations]);

  const handleBack = useCallback(() => {
    // On mobile web, consume the history entry pushed when the chat opened so the
    // back stack stays consistent; popstate flips the view. Native/desktop just
    // close the chat directly.
    if (!Capacitor.isNativePlatform() && typeof window !== 'undefined' && window.history.state?.waChat) {
      window.history.back();
    } else {
      setMobileShowChat(false);
    }
  }, []);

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
    <div className={cn(
      'whatsapp-chat-shell flex flex-col md:h-[calc(100vh-1.5rem)]',
      mobileShowChat ? 'h-[100dvh]' : 'h-[calc(100dvh-8rem)] md:h-[calc(100vh-1.5rem)]'
    )}>
      {/* Header with settings link (admin only) — hidden on mobile when chat is open */}
      {userRole === 'admin' && !mobileShowChat && (
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-slate-900/80 backdrop-blur-md rounded-t-xl shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="h-6 w-6 rounded-lg bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center shadow-sm">
              <Sparkles className="h-3.5 w-3.5 text-white" />
            </div>
            <span className="text-xs sm:text-sm font-semibold tracking-tight text-slate-800 dark:text-slate-200">
              واتساب CVeeez
            </span>
            <span className="hidden sm:inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 font-medium">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              مباشر
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Link href="/dashboard/whatsapp/numbers">
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1.5 text-slate-600 dark:text-slate-400 hover:text-cyan-600 hover:bg-cyan-50 dark:hover:bg-cyan-950/40 rounded-lg" title="أرقام وبراندات البوابة">
                <Link2 className="h-3.5 w-3.5 text-cyan-600" />
                <span className="hidden lg:inline">الأرقام</span>
              </Button>
            </Link>
            <Link href="/dashboard/whatsapp/sendpulse">
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1.5 text-slate-600 dark:text-slate-400 hover:text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/40 rounded-lg" title="ماسنجر — أكاونت SendPulse وتنضيف المشتركين">
                <MessageCircle className="h-3.5 w-3.5 text-violet-600" />
                <span className="hidden lg:inline">ماسنجر</span>
              </Button>
            </Link>
            <Link href="/dashboard/whatsapp/catalog">
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1.5 text-slate-600 dark:text-slate-400 hover:text-pink-600 hover:bg-pink-50 dark:hover:bg-pink-950/40 rounded-lg" title="كتالوج الصور (الفولدرات)">
                <ImageIcon className="h-3.5 w-3.5 text-pink-600" />
                <span className="hidden lg:inline">الكتالوج</span>
              </Button>
            </Link>
            <Link href="/dashboard/whatsapp/campaigns">
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1.5 text-slate-600 dark:text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40 rounded-lg" title="حملات البوابة (أدمن)">
                <Megaphone className="h-3.5 w-3.5 text-amber-600" />
                <span className="hidden lg:inline">الحملات</span>
              </Button>
            </Link>
            <Link href="/dashboard/whatsapp/follow-up-settings">
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1.5 text-slate-600 dark:text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 rounded-lg" title="المتابعة الذكية">
                <Zap className="h-3.5 w-3.5 text-emerald-600" />
                <span className="hidden lg:inline">المتابعة الذكية</span>
              </Button>
            </Link>
            <Link href="/dashboard/whatsapp/settings">
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg" title="الإعدادات">
                <Settings2 className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">الإعدادات</span>
              </Button>
            </Link>
          </div>
        </div>
      )}

      <div className="flex flex-1 min-h-0 rounded-b-xl border border-slate-200/80 dark:border-slate-800/80 overflow-hidden bg-white dark:bg-slate-950 shadow-sm">
      {/* Lets ChatPanel render its header controls inside «ملف العميل» (no DOM of its own). */}
      <Customer360SlotProvider>
        {/* Conversation List — hidden on mobile when chat is open */}
      <div
        className={cn(
          'w-full md:w-[350px] lg:w-[390px] border-e border-slate-200/80 dark:border-slate-800/80 shrink-0 bg-white dark:bg-slate-950',
          // The customer pane takes 320px on xl+; the list gives back 50px so the chat header keeps its room.
          showCustomer360 && selectedConv ? 'xl:w-[360px]' : 'xl:w-[410px]',
          mobileShowChat ? 'hidden md:flex md:flex-col' : 'flex flex-col'
        )}
      >
        <ConversationList
          conversations={allConversations}
          // Skeleton only while there is genuinely nothing to show yet.
          //
          // This was `&&`, which went false the moment ANY ONE channel resolved — and
          // the first to resolve is the near-empty PromptMaster line, so the list
          // rendered "لا توجد محادثات" as a finished state while the official and
          // gateway listeners (up to 1,000 docs each) were still streaming. Moderators
          // read that as "the thread is gone" and searched for it again.
          //
          // Not plain `||` either: that keeps the skeleton up until the SLOWEST channel
          // settles, hiding conversations that have already arrived. Gate on having no
          // data instead, so arrived threads render immediately and the rest fill in.
          loading={
            allConversations.length === 0 &&
            (convsLoading || salesConvsLoading || messengerConvsLoading || gatewayConvsLoading)
          }
          selectedId={selectedConv?.id ?? null}
          selectedChannel={selectedConv?.channel ?? null}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onSelect={handleSelectConversation}
          channelFilter={channelFilter}
          onChannelFilterChange={setChannelFilter}
          userId={userId}
          userRole={userRole}
          currentChannel={channelFilter !== 'all' ? channelFilter : 'cveeez'}
          onNewConversation={handleNewConversation}
          hideSanad={hideSanad}
          onHideSanadChange={onHideSanadChange}
          monthFilter={monthFilter}
          onMonthFilterChange={setMonthFilter}
          mineOnly={myConvsOnly}
          // Toggle restored: with the scoped listeners disabled it is once again the
          // only way a moderator can narrow the list to their own queue.
          onMineOnlyChange={userRole === 'moderator' ? setMyConvsOnly : undefined}
          moderatorOptions={userRole === 'admin' ? activeModerators : undefined}
          selectedModeratorId={selectedModeratorId}
          onSelectedModeratorChange={userRole === 'admin' ? setSelectedModeratorId : undefined}
        />
      </div>

      {/* Chat Panel — hidden on mobile when list is shown */}
      <div
        className={cn(
          'flex-1 min-w-0',
          !mobileShowChat ? 'hidden md:flex md:flex-col' : 'flex flex-col'
        )}
      >
        {/* key = channel + id: conversation doc IDs are bare phone numbers in BOTH
            the official and sales collections, so switching between two threads that
            share an id used to reuse the same component instance and leak its state
            (messages, drafts, panels) across channels. */}
        <ChatPanel
          key={`${selectedConv?.channel || 'cveeez'}:${selectedConv?.id || 'none'}`}
          conversation={selectedConv}
          userId={userId}
          onBack={handleBack}
          showBackButton={mobileShowChat}
          channel={selectedConv?.channel || 'cveeez'}
        />
      </div>
      {showCustomer360 && selectedConv && (
        <Customer360Panel
          key={(selectedConv.channel || 'cveeez') + ':' + selectedConv.id}
          conversationId={selectedConv.id}
          channel={selectedConv.channel || 'cveeez'}
          currentOwner={currentOwnerLabel(selectedConv)}
          userId={userId}
        />
      )}
      </Customer360SlotProvider>
      </div>

      {/* Ctrl/Cmd+K jump-to-conversation palette */}
      <JumpToConversation
        open={jumpOpen}
        onOpenChange={setJumpOpen}
        conversations={allConversations}
        onSelect={handleSelectConversation}
      />
    </div>
  );
}
