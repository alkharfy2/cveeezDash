'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { getAuth } from 'firebase/auth';
import { getActiveConversation } from '@/lib/active-conversation-signal';

// 60s visible (was 30s) — halves heartbeat-driven reads/writes while keeping
// presence fresh enough. 5min when the tab is hidden (was 2min).
const HEARTBEAT_INTERVAL_MS = 60_000;
const HIDDEN_HEARTBEAT_INTERVAL_MS = 5 * 60_000;

interface Options {
  /** Optional override — if not provided, reads from the global signal. */
  activeConversationId?: string | null;
}

/**
 * Sends a heartbeat every 30s while the dashboard tab is visible.
 * Slows to one ping every 2 min when the tab is hidden (status === 'away').
 * Fires a final `goingOffline` ping on tab close via sendBeacon.
 *
 * The server tracks only users with role moderator / team_leader / moderator_manager.
 * Non-tracked roles get a no-op response.
 */
export function usePresenceHeartbeat({ activeConversationId }: Options = {}) {
  const pathname = usePathname();
  const overrideRef = useRef<string | null | undefined>(activeConversationId);
  const lastSentAtRef = useRef<number>(0);

  useEffect(() => {
    overrideRef.current = activeConversationId;
  }, [activeConversationId]);

  function readActiveConv(): string | null {
    if (overrideRef.current !== undefined) return overrideRef.current ?? null;
    return getActiveConversation();
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function send(goingOffline = false) {
      if (cancelled) return;
      try {
        const auth = getAuth();
        const user = auth.currentUser;
        if (!user) return;
        const token = await user.getIdToken();
        if (!token) return;

        const payload = {
          tabVisible: document.visibilityState === 'visible',
          currentPage: window.location.pathname || pathname || '',
          activeConversationId: readActiveConv(),
          goingOffline,
        };

        await fetch('/api/moderator/heartbeat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
          keepalive: true,
        });
        lastSentAtRef.current = Date.now();
      } catch {
        /* swallow — next tick will retry */
      }
    }

    function scheduleNext() {
      if (cancelled) return;
      const interval = document.visibilityState === 'visible'
        ? HEARTBEAT_INTERVAL_MS
        : HIDDEN_HEARTBEAT_INTERVAL_MS;
      timer = setTimeout(async () => {
        await send(false);
        scheduleNext();
      }, interval);
    }

    function onVisibilityChange() {
      // Fire immediately on visibility flips so the server knows quickly.
      if (Date.now() - lastSentAtRef.current > 5_000) {
        void send(false);
      }
      if (timer) clearTimeout(timer);
      scheduleNext();
    }

    function onBeforeUnload() {
      // navigator.sendBeacon doesn't accept headers — we send a best-effort ping.
      // The auth token is required, so we just try and accept the loss if it fails.
      try {
        const auth = getAuth();
        const user = auth.currentUser;
        if (!user) return;
        // We can't await in beforeunload, so fire keepalive fetch:
        user.getIdToken().then((token) => {
          if (!token) return;
          const payload = JSON.stringify({
            tabVisible: false,
            currentPage: window.location.pathname,
            activeConversationId: readActiveConv(),
            goingOffline: true,
          });
          fetch('/api/moderator/heartbeat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: payload,
            keepalive: true,
          }).catch(() => {});
        }).catch(() => {});
      } catch {
        /* ignore */
      }
    }

    // First ping after a tiny delay so the user doc is loaded
    timer = setTimeout(async () => {
      await send(false);
      scheduleNext();
    }, 2_000);

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onBeforeUnload);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onBeforeUnload);
    };
  }, [pathname]);
}
