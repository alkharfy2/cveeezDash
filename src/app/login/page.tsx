'use client';

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { Lock, Mail } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import React from "react";
import { getAuth, signInWithEmailAndPassword, setPersistence, onAuthStateChanged, signOut } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { Capacitor } from "@capacitor/core";
import { useFirebaseApp, useFirestore } from "@/firebase";
import { authPersistenceOrder } from "@/firebase/auth/persistence";

export default function LoginPage() {
  const app = useFirebaseApp();
  const auth = getAuth(app);
  const firestore = useFirestore();
  const router = useRouter();
  const { toast } = useToast();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  // True while handleLogin is running, so the auto-redirect below doesn't bounce
  // a user to /dashboard before we've checked isActive (avoids a flash for
  // deactivated accounts).
  const signingInRef = React.useRef(false);

  // If user is already signed in (e.g., bridge restored their session), go to dashboard
  React.useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (user && !signingInRef.current) router.replace('/dashboard');
    });
    return () => unsubscribe();
  }, [auth, router]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    signingInRef.current = true;
    try {
      // JS SDK FIRST — this is what useUser/Firestore depends on. MUST succeed before navigating.
      const [persistence, fallback] = authPersistenceOrder();
      try {
        await setPersistence(auth, persistence);
      } catch {
        await setPersistence(auth, fallback).catch(() => {});
      }
      const cred = await signInWithEmailAndPassword(auth, email, password);

      // Block deactivated accounts before going any further — never save
      // credentials or navigate for a user the admin has turned off. If the
      // check itself fails (e.g. offline), the dashboard layout gate catches it.
      try {
        const snap = await getDoc(doc(firestore, 'users', cred.user.uid));
        if (snap.exists() && snap.data()?.isActive === false) {
          await signOut(auth);
          toast({
            variant: "destructive",
            title: "الحساب معطّل",
            description: "تم تعطيل هذا الحساب من قِبل المدير. برجاء التواصل مع المدير.",
          });
          return;
        }
      } catch {
        /* check failed — let the dashboard layout enforce the block */
      }

      // Native plugin (best-effort — for native session restoration on app restart)
      if (Capacitor.isNativePlatform()) {
        try {
          const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
          await FirebaseAuthentication.signInWithEmailAndPassword({ email, password });
        } catch (nativeErr: any) {
          console.warn('[auth] native plugin failed (non-critical):', nativeErr?.message);
        }
      }

      // Save credentials in encrypted Preferences for auto-restore on app restart
      try {
        const { saveCredentials } = await import('@/lib/native/auth-storage');
        await saveCredentials(email, password);
      } catch (storeErr) {
        console.warn('[auth] save credentials failed:', storeErr);
      }
      router.push('/dashboard');
    } catch (error: any) {
      // Map Firebase auth errors to clear Arabic messages instead of raw codes.
      const code: string = error?.code || '';
      const isDisabled = code === 'auth/user-disabled';
      const messages: Record<string, string> = {
        'auth/user-disabled': 'تم تعطيل هذا الحساب من قِبل المدير. برجاء التواصل مع المدير.',
        'auth/invalid-credential': 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
        'auth/wrong-password': 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
        'auth/user-not-found': 'لا يوجد حساب بهذا البريد الإلكتروني.',
        'auth/invalid-email': 'صيغة البريد الإلكتروني غير صحيحة.',
        'auth/too-many-requests': 'محاولات كثيرة جدًا. برجاء المحاولة بعد قليل.',
        'auth/network-request-failed': 'تعذّر الاتصال بالخادم. تحقّق من الإنترنت وحاول مجددًا.',
      };
      toast({
        variant: "destructive",
        title: isDisabled ? "الحساب معطّل" : "فشل تسجيل الدخول",
        description: messages[code] || 'تعذّر تسجيل الدخول. برجاء المحاولة مرة أخرى.',
      });
    } finally {
      setLoading(false);
      signingInRef.current = false;
    }
  };

  return (
    <div className="flex items-center justify-center min-h-screen bg-gradient-to-br from-emerald-500 to-teal-700 px-4">
      <Card className="w-full max-w-md sm:w-[380px] bg-white/10 backdrop-blur-md border border-white/20 text-white shadow-2xl">
        <CardHeader className="items-center text-center">
          <div className="p-3 bg-white/20 rounded-full mb-4">
            <Lock className="w-6 h-6 sm:w-8 sm:h-8 text-white" />
          </div>
          <CardTitle className="font-headline text-2xl sm:text-3xl text-white">Welcome Back</CardTitle>
          <CardDescription className="text-sm sm:text-base text-white/80">
            Enter your credentials to access your account.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-6" onSubmit={handleLogin}>
            <div className="space-y-2">
              <Label htmlFor="email" className="text-white/90">Email</Label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-white/50" />
                <Input
                  id="email"
                  type="email"
                  placeholder="m@example.com"
                  required
                  className="pl-10 bg-white/10 border-white/20 focus:bg-white/20 placeholder:text-white/50 text-white"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={loading}
                />
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password" className="text-white/90">Password</Label>
                <Link
                  href="/forgot-password"
                  className="text-sm text-white/70 hover:text-white transition-colors"
                >
                  Forgot your password?
                </Link>
              </div>
              <div className="relative">
                 <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-white/50" />
                <Input
                  id="password"
                  type="password"
                  required
                  className="pl-10 bg-white/10 border-white/20 focus:bg-white/20 placeholder:text-white/50 text-white"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={loading}
                />
              </div>
            </div>
            
            <Button type="submit" className="w-full bg-white text-emerald-600 hover:bg-white/90 font-bold text-base py-6" disabled={loading}>
              {loading ? 'Logging in...' : 'Log In'}
            </Button>
            
          </form>
          <div className="mt-6 text-center text-sm text-white/80">
            <span>تواصل مع الادارة لتعطيك حساب</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
