'use client';

import { useState } from 'react';
import { getAuth, signOut } from 'firebase/auth';
import { useRouter } from 'next/navigation';
import { Capacitor } from '@capacitor/core';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { ShieldAlert, LogOut } from 'lucide-react';
import { useFirebaseApp } from '@/firebase';

/**
 * Full-screen lockout shown when the signed-in user's account has been
 * deactivated by an admin (`users/{uid}.isActive === false`).
 *
 * Rendered by the dashboard layout in place of the dashboard, so a deactivated
 * user can never reach any dashboard page. The sign-out button performs a full
 * logout (native plugin + stored credentials cleared) so the session isn't
 * auto-restored on the next app launch.
 */
export function AccountDisabledScreen() {
  const app = useFirebaseApp();
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  const handleSignOut = async () => {
    setLoading(true);
    try {
      if (Capacitor.isNativePlatform()) {
        try {
          const { FirebaseAuthentication } = await import(
            '@capacitor-firebase/authentication'
          );
          await FirebaseAuthentication.signOut();
        } catch {
          /* non-fatal */
        }
        try {
          const { clearCredentials } = await import('@/lib/native/auth-storage');
          await clearCredentials();
        } catch {
          /* non-fatal */
        }
      }
      await signOut(getAuth(app));
      router.replace('/login');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      dir="rtl"
      className="flex items-center justify-center min-h-screen bg-gradient-to-br from-slate-900 to-slate-800 px-4"
    >
      <Card className="w-full max-w-md bg-white/10 backdrop-blur-md border border-white/20 text-white shadow-2xl">
        <CardHeader className="items-center text-center">
          <div className="p-3 bg-red-500/20 rounded-full mb-4">
            <ShieldAlert className="w-8 h-8 text-red-400" />
          </div>
          <CardTitle className="font-headline text-2xl sm:text-3xl text-white">
            هذا الحساب معطّل
          </CardTitle>
          <CardDescription className="text-sm sm:text-base text-white/80 leading-relaxed">
            تم تعطيل هذا الحساب من قِبل المدير، ولا يمكنك الدخول إلى لوحة التحكم.
            <br />
            برجاء التواصل مع المدير لإعادة تفعيل الحساب.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            onClick={handleSignOut}
            disabled={loading}
            className="w-full bg-white text-slate-900 hover:bg-white/90 font-bold text-base py-6"
          >
            <LogOut className="h-4 w-4 ml-2" />
            {loading ? 'جاري تسجيل الخروج...' : 'تسجيل الخروج'}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
