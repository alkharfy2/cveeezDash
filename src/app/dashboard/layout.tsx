'use client';

import {
  SidebarProvider,
  SidebarInset,
} from "@/components/ui/sidebar";
import DashboardHeader from "@/components/dashboard/header";
import { DashboardSidebar } from "@/components/dashboard/sidebar";
import { BottomNavigation } from "@/components/dashboard/bottom-navigation";
import { RouteAccessGuard } from "@/components/dashboard/route-access-guard";
import { useUser } from "@/firebase";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { QuickCreateProvider } from "@/contexts/QuickCreateContext";
import { usePresenceHeartbeat } from "@/hooks/use-presence-heartbeat";
import { AccountDisabledScreen } from "@/components/auth/account-disabled";
import { useMediaQuery } from "@/hooks/use-media-query";
import { installAlertSoundUnlock } from "@/lib/alert-sound";

function DashboardContent({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, loading } = useUser();
  const router = useRouter();
  // md+ (the sidebar is persistent there): bell + language live in the sidebar and the top bar is
  // not rendered at all (owner, Oct-10) — rendered, not CSS-hidden, so the notifications listener
  // mounts exactly once. Below md the top bar stays (it holds the sidebar trigger).
  const isDesktop = useMediaQuery('(min-width: 768px)');

  // Presence heartbeat — runs for moderator / team_leader / moderator_manager;
  // the API silently no-ops for other roles.
  usePresenceHeartbeat();

  useEffect(() => {
    if (!loading && !user) {
      router.push('/login');
    }
  }, [user, loading, router]);

  // The loud new-message alert can only play after the first click/tap on the page (browser
  // autoplay policy) — prime it on the first gesture so it works from a background tab afterwards.
  useEffect(() => installAlertSoundUnlock(), []);

  // One-time native init (status bar, splash, back button) — no-op on web
  useEffect(() => {
    import('@/lib/native/setup').then(({ setupNative }) => {
      setupNative();
    }).catch(() => {});
  }, []);

  // Register FCM push token once user is loaded — works on any dashboard page
  useEffect(() => {
    if (!user) return;
    const uid = (user as { uid?: string })?.uid;
    if (!uid) return;
    import('@/lib/native/push').then(({ initPushNotifications }) => {
      initPushNotifications(uid).catch(() => {});
    }).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [(user as { uid?: string })?.uid]);

  // Prefetch most-visited routes when idle — makes navigation feel instant
  useEffect(() => {
    if (!user) return;
    const role = (user as { role?: string })?.role;
    const idle = (cb: () => void) => {
      const w = window as Window & { requestIdleCallback?: (cb: () => void) => void };
      if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(cb);
      else setTimeout(cb, 1500);
    };
    idle(() => {
      const whatsappRoles = ['admin', 'moderator', 'team_leader', 'moderator_manager'];
      const routes: string[] = ['/dashboard/my-tasks', '/dashboard/tasks', '/dashboard/notifications'];
      if (whatsappRoles.includes(role || '')) routes.push('/dashboard/whatsapp');
      routes.forEach((href) => {
        try { router.prefetch(href); } catch { /* ignore */ }
      });
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [(user as { uid?: string })?.uid]);

  if (loading || !user) {
    return (
        <div className="flex items-center justify-center min-h-screen">
            <div className="text-2xl">Loading...</div>
        </div>
    )
  }

  // Account deactivated by an admin → block all dashboard access entirely.
  // `isActive` streams live from Firestore (useUser onSnapshot), so flipping the
  // toggle locks the user out instantly, even mid-session. Only an explicit
  // `false` blocks — undefined (cached/offline fallback) stays open.
  if ((user as { isActive?: boolean }).isActive === false) {
    return <AccountDisabledScreen />;
  }

  return (
    <SidebarProvider>
      <QuickCreateProvider>
        <DashboardSidebar />
        <SidebarInset className="overflow-x-hidden max-w-full">
          {!isDesktop && <DashboardHeader />}
          <main className="p-3 sm:p-4 md:p-6 lg:p-8 pb-28 md:pb-8 min-w-0 max-w-full overflow-x-hidden">
            <ErrorBoundary>
              <RouteAccessGuard>{children}</RouteAccessGuard>
            </ErrorBoundary>
          </main>
          <BottomNavigation />
        </SidebarInset>
      </QuickCreateProvider>
    </SidebarProvider>
  );
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <DashboardContent>{children}</DashboardContent>;
}
