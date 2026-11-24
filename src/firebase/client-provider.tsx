'use client';

import { useMemo, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { FirebaseProvider, initializeFirebase } from ".";

export function FirebaseClientProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  // Public signed status pages use the Admin SDK on the server only.
  if (pathname?.startsWith('/s/')) return <>{children}</>;
  return <InitializedFirebaseProvider>{children}</InitializedFirebaseProvider>;
}

function InitializedFirebaseProvider({ children }: { children: React.ReactNode }) {
  const { app, firestore, auth, storage } = useMemo(() => initializeFirebase(), []);

  // On Capacitor mobile: bridge native auth → JS SDK on app start
  useEffect(() => {
    (async () => {
      try {
        const { Capacitor } = await import('@capacitor/core');
        if (!Capacitor.isNativePlatform()) return;

        // Use the singleton getBridgePromise so useUser awaits the SAME promise
        const { getBridgePromise } = await import('@/lib/native/auth-bridge');
        const result = await getBridgePromise();

        // Diagnostic toast — shows what happened so user can see auth flow
        // Will auto-dismiss after 4 seconds
        if (typeof document !== 'undefined') {
          const banner = document.createElement('div');
          banner.style.cssText = `position:fixed;bottom:80px;right:10px;left:10px;z-index:9999;padding:10px 14px;border-radius:8px;font-size:13px;font-family:system-ui;color:white;text-align:center;direction:rtl;box-shadow:0 4px 16px rgba(0,0,0,0.3);`;
          if (result.bridged) {
            banner.style.background = '#059669';
            banner.textContent = `✅ تم استرجاع الجلسة (${result.reason})`;
          } else {
            banner.style.background = '#dc2626';
            banner.textContent = `⚠️ لم يتم الاسترجاع: ${result.reason}`;
          }
          document.body.appendChild(banner);
          setTimeout(() => banner.remove(), 5000);
        }
      } catch (err) {
        console.warn('[auth-bridge] init failed', err);
      }
    })();
  }, []);

  return (
    <FirebaseProvider app={app} firestore={firestore} auth={auth} storage={storage}>
      {children}
    </FirebaseProvider>
  );
}
