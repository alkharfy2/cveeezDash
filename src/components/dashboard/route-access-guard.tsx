'use client';

import { useEffect, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useUser } from '@/firebase';
import { useToast } from '@/hooks/use-toast';
import { isPathRevoked } from '@/lib/access/routes';
import { isAttendanceTracked } from '@/lib/attendance/employee-config';
import { firstAllowedSidebarHref } from './sidebar';

// A page this person's role opens but their «الصلاحيات» took away — typed URL, old bookmark or a
// link from inside another page — sends them to their first visible tab. Pages the role never opened
// keep their own guard. The home page stays open for tracked staff: check-in/out lives there.
export function RouteAccessGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname() || '';
  const router = useRouter();
  const { user } = useUser();
  const { toast } = useToast();

  const blocked = !!user && isPathRevoked(user, pathname) && !(pathname === '/dashboard' && isAttendanceTracked(user));
  const target = blocked ? firstAllowedSidebarHref(user) : null;

  useEffect(() => {
    if (!blocked || !target || target === pathname) return;
    if (pathname !== '/dashboard') toast({ title: 'الصفحة دي مش متاحة لحسابك' });
    router.replace(target);
  }, [blocked, target, pathname, router, toast]);

  if (!blocked) return <>{children}</>;
  if (target) return null;
  return (
    <div className="mx-auto mt-20 max-w-md text-center text-text-muted">
      مفيش صفحات متاحة لحسابك دلوقتي — كلّم الإدارة.
    </div>
  );
}
