'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { GraduationCap, Loader2 } from 'lucide-react';

export default function AcademyLoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [autoTrying, setAutoTrying] = useState(true);

  // Auto-login from an invite link (?token=...)
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('token');
    if (!token) {
      setAutoTrying(false);
      return;
    }
    (async () => {
      try {
        const res = await fetch('/api/academy/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        if (res.ok) {
          router.replace('/academy/welcome');
          return;
        }
      } catch {
        /* fall through to manual login */
      }
      setError('اللينك غير صالح أو منتهي — سجّل دخولك باليوزر والباسورد.');
      setAutoTrying(false);
    })();
  }, [router]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/academy/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (res.ok) {
        router.replace('/academy/welcome');
        return;
      }
      setError(res.status === 403 ? 'الحساب مقفول — كلّم المدير.' : 'البيانات غير صحيحة.');
    } catch {
      setError('تعذّر الاتصال. حاول تاني.');
    } finally {
      setLoading(false);
    }
  };

  if (autoTrying) {
    return (
      <div className="min-h-screen flex items-center justify-center gap-2 text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin" /> جارٍ الدخول…
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <Card className="w-full max-w-md border-emerald-200 dark:border-emerald-900 shadow-xl">
        <CardHeader className="items-center text-center">
          <div className="p-3 bg-emerald-500/10 rounded-full mb-3">
            <GraduationCap className="w-8 h-8 text-emerald-600 dark:text-emerald-400" />
          </div>
          <CardTitle className="text-2xl">أكاديمية المودريتور</CardTitle>
          <CardDescription>سجّل دخولك بالبيانات اللي وصلتك من المدير.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={handleLogin}>
            <div className="space-y-2">
              <Label htmlFor="username">اسم المستخدم</Label>
              <Input
                id="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                required
                disabled={loading}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">كلمة المرور</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
                disabled={loading}
              />
            </div>
            {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <Button type="submit" className="w-full bg-emerald-600 hover:bg-emerald-700 text-white" disabled={loading}>
              {loading ? 'جارٍ الدخول…' : 'دخول'}
            </Button>
          </form>
          <p className="mt-5 text-center text-xs text-slate-500">
            ملف داخلي — للاستخدام المؤسسي فقط
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
