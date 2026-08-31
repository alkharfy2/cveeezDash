'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { getAuth } from 'firebase/auth';
import { getActiveConversation } from '@/lib/active-conversation-signal';
import {
  trackActivity,
  isIdle,
  sampleLocationSilently,
  shouldSampleLocation,
  IDLE_AFTER_MS,
  type ActivityTracker,
} from '@/lib/attendance/presence-signals';

// 3min visible (was 60s, originally 30s). Each beat costs a Firestore read + write per moderator,
// and at 60s this endpoint alone was roughly half the project's entire 20k/day write allowance —
// for a "who is online" dot. MUST stay comfortably below OFFLINE_THRESHOLD_MS in
// moderator-presence-utils.ts (6min), or everyone flickers to "offline" while actually working.
// Change the two together.
const HEARTBEAT_INTERVAL_MS = 3 * 60_000;
const HIDDEN_HEARTBEAT_INTERVAL_MS = 5 * 60_000;

// Minimum gap between visibility-driven beats. Was 5s, which let rapid alt-tabbing fire a burst of
// writes — a real contributor to the observed 56-requests-per-minute spikes.
const VISIBILITY_MIN_GAP_MS = 60_000;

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
/**
 * تنبيه الموظف إنه مش نشط من ربع ساعة.
 *
 * إشعار متصفح لو الإذن متدي، وإلا عنوان التاب بيرمش — التاب هو الحتة الوحيدة
 * اللي بتوصل لموظف سايب الصفحة على شاشة تانية، وهي بالظبط الحالة اللي التنبيه
 * ده موجود عشانها. لو استخدمنا toast جوّه الصفحة كان محدش هيشوفه.
 */
function notifyIdle() {
  const text = '⏸️ إنت مش نشط من ربع ساعة — وقت الشاشة موقوف';
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification('cveeez', { body: text, tag: 'idle-warning' });
      return;
    }
  } catch { /* بعض المتصفحات بترمي جوّه iframe — نكمل للبديل */ }

  // البديل: رمش عنوان التاب 10 مرات ورجّعه زي ما كان.
  const original = document.title;
  let flips = 0;
  const id = setInterval(() => {
    document.title = flips % 2 === 0 ? '⏸️ مش نشط' : original;
    if (++flips >= 10) {
      clearInterval(id);
      document.title = original;
    }
  }, 1_000);
}

export function usePresenceHeartbeat({ activeConversationId }: Options = {}) {
  const pathname = usePathname();
  const overrideRef = useRef<string | null | undefined>(activeConversationId);
  const lastSentAtRef = useRef<number>(0);
  // Read inside send() via the ref so `pathname` does NOT have to be an effect dependency.
  const pathnameRef = useRef(pathname);

  useEffect(() => {
    overrideRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  function readActiveConv(): string | null {
    if (overrideRef.current !== undefined) return overrideRef.current ?? null;
    return getActiveConversation();
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    // تتبّع النشاط البشري. ده مش رفاهية: `onScreenMinutes` (اللي خصم نقص
    // الساعات مبني عليه) بيتحسب من «التاب ظاهر»، وتاب مفتوح على شاشة تانية كان
    // بيجيب 7 ساعات كاملة من غير شغل. السيرفر بيوقّف العدّاد لما يشوف idle.
    const activity: ActivityTracker = trackActivity();
    let lastLocationSampleMs = 0;
    let idleNotifiedAt = 0;

    async function send(goingOffline = false) {
      if (cancelled) return;
      try {
        const auth = getAuth();
        const user = auth.currentUser;
        if (!user) return;
        const token = await user.getIdToken();
        if (!token) return;

        const now = Date.now();
        const idle = !goingOffline && isIdle(activity.lastActivityMs(), now);

        // تنبيه الموظف إنه مش نشط — مرة واحدة كل فترة خمول، مش كل نبضة.
        // بننبّه من غير ما نحسبه غشاش: أغلب الوقت ده تاب اتنسي مفتوح.
        if (idle && now - idleNotifiedAt > IDLE_AFTER_MS) {
          idleNotifiedAt = now;
          notifyIdle();
        }
        if (!idle) idleNotifiedAt = 0;

        // عيّنة لوكيشن كل ساعة — صامتة تماماً (بتترفض لوحدها لو الإذن مش
        // متدي). بتتخطى وقت الخمول: مفيش قيمة من إثبات مكان تاب سايب.
        let location = null;
        if (!goingOffline && !idle && shouldSampleLocation(lastLocationSampleMs, now)) {
          lastLocationSampleMs = now; // بنعلّم قبل المحاولة عشان الفشل ما يعملش لوب
          location = await sampleLocationSilently();
        }

        const payload = {
          tabVisible: document.visibilityState === 'visible',
          currentPage: window.location.pathname || pathnameRef.current || '',
          activeConversationId: readActiveConv(),
          goingOffline,
          idle,
          location,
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
      // Fire on visibility flips so the server learns quickly — but rate-limited. At the old 5s gap
      // a moderator switching between the dashboard and WhatsApp Web produced a write per switch.
      if (Date.now() - lastSentAtRef.current > VISIBILITY_MIN_GAP_MS) {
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
      activity.stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onBeforeUnload);
    };
    // Deliberately NOT [pathname]: this effect used to tear down and rebuild on every in-app
    // navigation, and its 2s startup beat (below) fired again each time — so a moderator clicking
    // through the dashboard produced a heartbeat per click on top of the timer. The current page is
    // still reported accurately via pathnameRef/window.location at send time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
