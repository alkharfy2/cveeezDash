'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useUser, useFirestore } from '@/firebase';
import { useRouter, useSearchParams } from 'next/navigation';
import { collection, query, where, orderBy, onSnapshot, limit, Timestamp, getDocs, doc, getDoc } from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import { Loader2, Sparkles, Settings2, Zap, Link2, Image as ImageIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ConversationList, type ConversationItem } from '@/components/whatsapp/conversation-list';
import { ChatPanel } from '@/components/whatsapp/chat-panel';
import { JumpToConversation } from '@/components/whatsapp/jump-to-conversation';
import { Button } from '@/components/ui/button';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';
import { conversationBrand } from '@/lib/whatsapp/brand-access';
import Link from 'next/link';

const ALLOWED_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];

// Platform-aware conversation scope:
// - Mobile app (Capacitor): today + yesterday + any tagged "purchased"/"completed"
// - Web: all conversations (with optional month filter)
const TAGGED_FILTER = ['purchased', 'completed'];

function getStartOfYesterdayTimestamp(): Timestamp {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0, 0, 0, 0);
  return Timestamp.fromDate(yesterday);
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
  snapshot: { docChanges: () => Array<{ type: string; doc: { id: string; data: () => unknown } }> },
  channel: WhatsAppChannel,
): void {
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
  const router = useRouter();
  const searchParams = useSearchParams();
  const firestore = useFirestore();
  const pendingConversationId = useRef(searchParams.get('conversation'));

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [salesConversations, setSalesConversations] = useState<ConversationItem[]>([]);
  const [messengerConversations, setMessengerConversations] = useState<ConversationItem[]>([]);
  const [gatewayConversations, setGatewayConversations] = useState<ConversationItem[]>([]);
  const [convsLoading, setConvsLoading] = useState(true);
  const [salesConvsLoading, setSalesConvsLoading] = useState(true);
  const [messengerConvsLoading, setMessengerConvsLoading] = useState(true);
  const [gatewayConvsLoading, setGatewayConvsLoading] = useState(true);
  const [selectedConv, setSelectedConv] = useState<ConversationItem | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileShowChat, setMobileShowChat] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [channelFilter, setChannelFilter] = useState<'all' | WhatsAppChannel>('all');
  // Month filter (web only — null = all/recent, "YYYY-MM" = specific month)
  const [monthFilter, setMonthFilter] = useState<string | null>(null);
  // Moderator-only: when on, show only conversations assigned to me + unassigned.
  // Defaults ON for moderators: with ~1,450 threads in the list and no ownership
  // scoping, moderators could not find their own conversations and colleagues were
  // answering each other's threads (assignment was effectively decorative).
  const [myConvsOnly, setMyConvsOnly] = useState(false);
  // Admin-only: filter conversations by a chosen active moderator (null = all)
  const [activeModerators, setActiveModerators] = useState<{ id: string; name: string }[]>([]);
  const [selectedModeratorId, setSelectedModeratorId] = useState<string | null>(null);
  const selectedConvRef = useRef<string | null>(null);
  // Signature of the currently-displayed selected conversation — lets the
  // snapshot handlers skip no-op setSelectedConv calls.
  const selectedSigRef = useRef<string | null>(null);
  const pendingNewConvRef = useRef<{ id: string; channel: WhatsAppChannel } | null>(null);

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
    const isApp = Capacitor.isNativePlatform();

    // OWNERSHIP SCOPING (moderators only). This is the change that actually fixes
    // the "inbox is heavy" complaint: previously every moderator streamed the
    // newest 1,000 of ~8,700 conversations and filtered them in JavaScript, so the
    // browser re-mapped and re-sorted the whole set on every message anywhere in
    // the business. Scoping the QUERY means ~100 docs instead of 1,000.
    // 'AI' is included because the AI owns everything that arrives overnight and
    // the morning shift has to pick those up.
    // Served by the deployed (assignedModerator ASC, lastMessageAt DESC) index.
    // DISABLED 2026-07-26 after the first hours in production. The scoping was correct
    // in principle but wrong in practice, and it made conversations LOOK like they were
    // being lost, which is far worse than being slow:
    //
    //   1. `where(assignedModerator in [uid,'AI'])` with limit(100) returns the two sets
    //      MERGED and capped. There are ~2,257 AI-owned conversations and they are
    //      written constantly (AI replies, follow-ups, classification), so they kept
    //      bubbling to the top of that window and pushing a moderator's OWN threads out
    //      of it. People watched their own work vanish.
    //   2. A new conversation surfaced through the unassigned tail for everyone, then
    //      dropped out for all but the one it was assigned to — "appears then disappears".
    //   3. needsCoverage clearing on a reply removed a thread from everyone else's view.
    //
    // Reverting to the unscoped listeners restores the previous, understood behaviour.
    // The real fix for the weight is docChanges() + row memoisation + virtualisation,
    // which reduce WORK without changing what anyone can see. Everything else from this
    // work (distribution, AI ownership, follow-up, coverage flag, send latency, search)
    // is unaffected and stays.
    const scopeToMe = false;

    const baseRef = collection(firestore, 'whatsapp_conversations');
    let recentQ;
    if (isApp) {
      // Mobile: today's conversations only (lighter)
      recentQ = scopeToMe
        ? query(baseRef, where('assignedModerator', 'in', [userId, 'AI']), orderBy('lastMessageAt', 'desc'), limit(100))
        : query(baseRef, where('lastMessageAt', '>=', getStartOfYesterdayTimestamp()), orderBy('lastMessageAt', 'desc'), limit(150));
    } else if (monthFilter) {
      // Web with month filter: that specific month range. Kept at the
      // production-proven 2000 cap so no month's conversations are hidden.
      // Moderators stay scoped here too — otherwise picking a month was a way to
      // pull every colleague's conversations for that month (2,000 docs), which
      // would undo both the scoping and the performance win.
      const { start, end } = getMonthRange(monthFilter);
      recentQ = scopeToMe
        ? query(baseRef, where('assignedModerator', 'in', [userId, 'AI']),
            where('lastMessageAt', '>=', start), where('lastMessageAt', '<', end),
            orderBy('lastMessageAt', 'desc'), limit(500))
        : query(baseRef, where('lastMessageAt', '>=', start), where('lastMessageAt', '<', end), orderBy('lastMessageAt', 'desc'), limit(2000));
    } else if (scopeToMe) {
      recentQ = query(baseRef, where('assignedModerator', 'in', [userId, 'AI']), orderBy('lastMessageAt', 'desc'), limit(100));
    } else {
      // Managers/admins keep the full view.
      recentQ = query(baseRef, orderBy('lastMessageAt', 'desc'), limit(1000));
    }

    // Keyed caches, mutated in place by applySnapshot so unchanged conversations keep
    // their object identity across snapshots.
    const recentMap = new Map<string, ConversationItem>();
    const taggedMap = new Map<string, ConversationItem>();
    const coverageMap = new Map<string, ConversationItem>();

    const merge = () => {
      const map = new Map<string, ConversationItem>();
      for (const c of recentMap.values()) map.set(c.id, c);
      for (const c of taggedMap.values()) map.set(c.id, c);
      for (const c of coverageMap.values()) map.set(c.id, c);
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
          const target = convs.find((c) => c.id === pendingConversationId.current);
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
    const unsubRecent = onSnapshot(
      recentQ,
      (snapshot) => {
        applySnapshot(recentMap, snapshot, 'cveeez');
        merge();
        handleRecentSnapshot();
      },
      (error) => {
        console.error('Error listening to conversations:', error);
        setConvsLoading(false);
      }
    );

    // Scoped moderators: a small unscoped tail so genuinely UNASSIGNED conversations
    // stay pickable. `assignedModerator` is absent (not null) on those, so they can
    // never match an `in` filter — the only way to surface them is to look at the
    // newest few and filter client-side. 30 docs is negligible next to the 1,000 this
    // replaced, and everything already owned by someone else is dropped here.
    let unsubUnassigned: (() => void) | null = null;
    if (scopeToMe && !monthFilter) {
      unsubUnassigned = onSnapshot(
        query(baseRef, orderBy('lastMessageAt', 'desc'), limit(30)),
        (snapshot) => {
          // Rebuilt wholesale rather than via docChanges: this one FILTERS, so a doc
          // that gains an assignedModerator has to be dropped, and docChanges reports
          // that as 'modified' rather than 'removed'. Only 30 documents, so the cost
          // is irrelevant. (Currently unreachable — scopeToMe is disabled.)
          taggedMap.clear();
          for (const d of snapshot.docs) {
            if (!d.data().assignedModerator) {
              taggedMap.set(d.id, { id: d.id, ...d.data(), channel: 'cveeez' as const } as ConversationItem);
            }
          }
          merge();
        },
        (err) => console.warn('Unassigned conversations listener error:', err)
      );
    }

    // SHIFT COVERAGE queue: conversations whose owner is off-shift and whose customer
    // is waiting for a reply (set server-side on inbound, cleared on any outbound).
    // Without this a buyer who messages in the evening — say, to arrange collecting
    // their CV — is invisible to everyone on duty and waits until their moderator's
    // next shift. Ownership and sale credit stay with the original moderator.
    let unsubCoverage: (() => void) | null = null;
    if (scopeToMe && !monthFilter) {
      unsubCoverage = onSnapshot(
        // limit 200, not 50: ~170 active inbound-last threads currently have a human
        // owner, so the flag can accumulate well past 50. With a DESC window anything
        // beyond the cap is the OLDEST waiting customer — exactly who must not be
        // silently dropped. (Ordering by coverageSince ASC would be better still, but
        // needs another composite index; 200 covers the realistic ceiling.)
        query(baseRef, where('needsCoverage', '==', true), orderBy('lastMessageAt', 'desc'), limit(200)),
        (snapshot) => {
          applySnapshot(coverageMap, snapshot, 'cveeez');
          merge();
        },
        (err) => console.warn('Coverage conversations listener error:', err)
      );
    }

    // Mobile-only: also subscribe to tagged conversations (purchased/completed) regardless of date
    let unsubTagged: (() => void) | null = null;
    if (isApp && !scopeToMe) {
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
      if (unsubUnassigned) unsubUnassigned();
      if (unsubCoverage) unsubCoverage();
    };
  }, [firestore, monthFilter, userRole, userId, userLoading]);

  // Real-time conversations listener (PromptMaster / Sales) — platform-aware scope
  useEffect(() => {
    if (!firestore) return;
    // Wait for auth: a listen sent before the credential is attached is rejected by the
    // rules, and onSnapshot does NOT retry a permission-denied — the channel stays dead
    // for the rest of the session and that inbox tab silently shows nothing until reload.
    if (userLoading) return;
    const isApp = Capacitor.isNativePlatform();

    const baseRef = collection(firestore, 'sales_whatsapp_conversations');
    let recentQ;
    if (isApp) {
      recentQ = query(baseRef, where('lastMessageAt', '>=', getStartOfYesterdayTimestamp()), orderBy('lastMessageAt', 'desc'), limit(150));
    } else if (monthFilter) {
      const { start, end } = getMonthRange(monthFilter);
      recentQ = query(baseRef, where('lastMessageAt', '>=', start), where('lastMessageAt', '<', end), orderBy('lastMessageAt', 'desc'), limit(2000));
    } else {
      recentQ = query(baseRef, orderBy('lastMessageAt', 'desc'), limit(1000));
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
      if (pendingConversationId.current && !selectedConvRef.current) {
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

    const unsubRecent = onSnapshot(
      recentQ,
      (snapshot) => {
        applySnapshot(recentSalesMap, snapshot, 'promptmaster');
        mergeSales();
        handleSalesSnapshot();
      },
      (error) => {
        console.error('Error listening to sales conversations:', error);
        setSalesConvsLoading(false);
      }
    );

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
    const isApp = Capacitor.isNativePlatform();

    const messengerMap = new Map<string, ConversationItem>();
    const baseRef = collection(firestore, 'messenger_conversations');
    let recentQ;
    if (isApp) {
      recentQ = query(baseRef, where('lastMessageAt', '>=', getStartOfYesterdayTimestamp()), orderBy('lastMessageAt', 'desc'), limit(150));
    } else if (monthFilter) {
      const { start, end } = getMonthRange(monthFilter);
      recentQ = query(baseRef, where('lastMessageAt', '>=', start), where('lastMessageAt', '<', end), orderBy('lastMessageAt', 'desc'), limit(2000));
    } else {
      recentQ = query(baseRef, orderBy('lastMessageAt', 'desc'), limit(1000));
    }

    const handleMessengerSnapshot = (convs: ConversationItem[]) => {
      // Deep link (?conversation=) may target a messenger conversation too.
      if (pendingConversationId.current && !selectedConvRef.current) {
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

    const unsub = onSnapshot(
      recentQ,
      (snapshot) => {
        applySnapshot(messengerMap, snapshot, 'messenger');
        const convs = Array.from(messengerMap.values())
          .sort((a, b) => (b.lastMessageAt?.seconds || 0) - (a.lastMessageAt?.seconds || 0));
        setMessengerConversations(convs);
        setMessengerConvsLoading(false);
        handleMessengerSnapshot(convs);
      },
      (error) => {
        console.error('Error listening to messenger conversations:', error);
        setMessengerConvsLoading(false);
      }
    );

    return () => unsub();
  }, [firestore, monthFilter, userLoading]);

  // Real-time conversations listener (Gateway / WAHA) — doc id = `${session}__${phone}`, brand-tagged.
  useEffect(() => {
    if (!firestore) return;
    // Wait for auth: a listen sent before the credential is attached is rejected by the
    // rules, and onSnapshot does NOT retry a permission-denied — the channel stays dead
    // for the rest of the session and that inbox tab silently shows nothing until reload.
    if (userLoading) return;
    const isApp = Capacitor.isNativePlatform();
    const gatewayMap = new Map<string, ConversationItem>();
    const baseRef = collection(firestore, 'gateway_conversations');
    let recentQ;
    if (isApp) {
      recentQ = query(baseRef, where('lastMessageAt', '>=', getStartOfYesterdayTimestamp()), orderBy('lastMessageAt', 'desc'), limit(150));
    } else if (monthFilter) {
      const { start, end } = getMonthRange(monthFilter);
      recentQ = query(baseRef, where('lastMessageAt', '>=', start), where('lastMessageAt', '<', end), orderBy('lastMessageAt', 'desc'), limit(2000));
    } else {
      recentQ = query(baseRef, orderBy('lastMessageAt', 'desc'), limit(1000));
    }
    const unsub = onSnapshot(
      recentQ,
      (snapshot) => {
        applySnapshot(gatewayMap, snapshot, 'gateway');
        const convs = Array.from(gatewayMap.values())
          .sort((a, b) => (b.lastMessageAt?.seconds || 0) - (a.lastMessageAt?.seconds || 0));
        setGatewayConversations(convs);
        setGatewayConvsLoading(false);
        // Honor a ?conversation= deep link that targets a gateway conversation.
        if (pendingConversationId.current && !selectedConvRef.current) {
          const target = convs.find((c) => c.id === pendingConversationId.current);
          if (target) {
            setSelectedConv(target);
            setMobileShowChat(true);
            pendingConversationId.current = null;
          }
        }
        // Keep the open gateway conversation fresh (match id AND channel).
        const currentKey = selectedConvRef.current;
        if (currentKey) {
          const [cid, cch] = currentKey.split('|');
          if (cch === 'gateway') {
            const updated = convs.find((c) => c.id === cid);
            if (updated && convSignature(updated) !== selectedSigRef.current) {
              selectedSigRef.current = convSignature(updated);
              setSelectedConv(updated);
            }
          }
        }
      },
      (error) => {
        console.error('Error listening to gateway conversations:', error);
        setGatewayConvsLoading(false);
      }
    );
    return () => unsub();
  }, [firestore, monthFilter, userLoading]);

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

  // Boolean, not the raw string: the merge only cares WHETHER a search is active, so
  // depending on searchQuery itself rebuilt and re-sorted the merged array on every
  // keystroke and broke the memo on ConversationList for no reason.
  const hasSearch = searchQuery.trim().length > 0;

  // Merge and sort conversations from all channels
  const allConversations = useMemo(() => {
    let merged = [...conversations, ...salesConversations, ...messengerConversations, ...gatewayConversations];
    if (searchResults.length > 0) {
      // Server hits fill the gaps the scoped listeners can't cover. Live listener docs
      // win on collision — they are fresher and carry every field.
      const seen = new Set(merged.map((c) => `${c.id}|${c.channel}`));
      for (const r of searchResults) {
        if (!seen.has(`${r.id}|${r.channel}`)) merged.push(r);
      }
    }
    merged.sort((a, b) => (b.lastMessageAt?.seconds || 0) - (a.lastMessageAt?.seconds || 0));
    if (channelFilter !== 'all') {
      merged = merged.filter(c => c.channel === channelFilter);
    }
    // Per-brand access (Phase-6): a brand-scoped moderator sees ONLY their allowed brands (official +
    // gateway). Managers/admin and unscoped moderators (empty allowedBrands) see everything.
    if (userRole === 'moderator' && allowedBrandsKey) {
      const allowed = allowedBrandsKey.split(',');
      merged = merged.filter(c => allowed.includes(conversationBrand(c.channel, (c as { brandId?: string }).brandId)));
    }
    // Moderator "my conversations" filter: assigned to me OR unassigned
    // (so they can pick up new ones). Conversations assigned to another
    // moderator or to 'AI' are hidden while the toggle is on.
    // Search is deliberately EXEMPT from this scope: a moderator looking up a
    // customer by phone/name must find them even when the thread belongs to a
    // colleague (a customer calls, or a colleague asks them to check something).
    // Without this, search silently returned "لا توجد نتائج" for most of the inbox.
    if (myConvsOnly && userRole === 'moderator' && userId && !hasSearch) {
      merged = merged.filter(c => {
        // Official channel ONLY. Gateway/messenger/sales have no coverage mechanism
        // (needsCoverage is written only on whatsapp_conversations) and sales even uses
        // a different field name — so applying an ownership filter there just hid a
        // colleague's customers with nothing to surface them again. Those collections
        // are small; the performance win comes from scoping the official query.
        if (c.channel !== 'cveeez') return true;
        const assigned = (c as { assignedModerator?: string }).assignedModerator;
        // AI-owned and escalated threads belong in every moderator's queue — the AI
        // owns everything that arrives overnight, and those are exactly the leads the
        // morning shift must pick up. Excluding them hid ~28% of live traffic.
        if (assigned === 'AI' || (c as { escalated?: boolean }).escalated) return true;
        // Shift coverage: owner is off-shift and the customer is waiting. Must survive
        // this filter or the coverage listener's whole point is undone here.
        if ((c as { needsCoverage?: boolean }).needsCoverage) return true;
        return assigned === userId || !assigned;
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
  }, [conversations, salesConversations, messengerConversations, gatewayConversations, channelFilter, myConvsOnly, userRole, userId, selectedModeratorId, allowedBrandsKey, hasSearch, searchResults]);

  // Per-brand access guard (Phase-6): a scoped moderator can NEVER open a conversation outside their
  // brands — including via a ?conversation= deep-link that bypasses the filtered list. Covers every
  // selection path in one place.
  useEffect(() => {
    if (!selectedConv || userRole !== 'moderator') return;
    const allowed = (user as { allowedBrands?: string[] } | null)?.allowedBrands;
    if (Array.isArray(allowed) && allowed.length > 0) {
      const brand = conversationBrand(selectedConv.channel, (selectedConv as { brandId?: string }).brandId);
      if (!allowed.includes(brand)) setSelectedConv(null);
    }
  }, [selectedConv, user, userRole]);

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
      'whatsapp-chat-shell flex flex-col md:h-[calc(100vh-5.5rem)]',
      mobileShowChat ? 'h-[100dvh]' : 'h-[calc(100dvh-8rem)] md:h-[calc(100vh-5.5rem)]'
    )}>
      {/* Header with settings link (admin only) — hidden on mobile when chat is open */}
      {userRole === 'admin' && !mobileShowChat && (
        <div className="flex items-center justify-between px-2 sm:px-3 py-1 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 rounded-t-lg shrink-0">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <Sparkles className="h-4 w-4 text-purple-500 shrink-0" />
            <span className="text-xs sm:text-sm font-medium truncate">واتساب CVeeez</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Link href="/dashboard/whatsapp/numbers">
              <Button variant="ghost" size="icon" className="h-8 w-8" title="أرقام وبراندات البوابة">
                <Link2 className="h-4 w-4 text-cyan-600" />
              </Button>
            </Link>
            <Link href="/dashboard/whatsapp/catalog">
              <Button variant="ghost" size="icon" className="h-8 w-8" title="كتالوج الصور (الفولدرات)">
                <ImageIcon className="h-4 w-4 text-pink-600" />
              </Button>
            </Link>
            <Link href="/dashboard/whatsapp/follow-up-settings">
              <Button variant="ghost" size="icon" className="h-8 w-8" title="المتابعة الذكية">
                <Zap className="h-4 w-4 text-emerald-600" />
              </Button>
            </Link>
            <Link href="/dashboard/whatsapp/settings">
              <Button variant="ghost" size="icon" className="h-8 w-8" title="الإعدادات">
                <Settings2 className="h-4 w-4" />
              </Button>
            </Link>
          </div>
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
          loading={convsLoading && salesConvsLoading && messengerConvsLoading && gatewayConvsLoading}
          selectedId={selectedConv?.id ?? null}
          selectedChannel={selectedConv?.channel ?? null}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onSelect={handleSelectConversation}
          channelFilter={channelFilter}
          onChannelFilterChange={setChannelFilter}
          userId={userId}
          currentChannel={channelFilter !== 'all' ? channelFilter : 'cveeez'}
          onNewConversation={handleNewConversation}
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
