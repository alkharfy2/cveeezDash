'use client';

import { Home, ListTodo, Plus, Bell, CheckSquare, MessageCircle, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { useUser } from '@/firebase';
import { useQuickCreate } from '@/contexts/QuickCreateContext';
import { canOpenPath, isPathRevoked } from '@/lib/access/routes';
import { isAttendanceTracked } from '@/lib/attendance/employee-config';

type NavItem = { href: string; icon: LucideIcon; label: string; active?: boolean; isCenter?: boolean; badge?: number };

interface BottomNavigationProps {
  unreadNotifications?: number;
}

export function BottomNavigation({ unreadNotifications = 0 }: BottomNavigationProps) {
  const pathname = usePathname();
  const { user } = useUser();
  const { openQuickCreate, canCreate } = useQuickCreate();

  // Only a tab taken away in «الصلاحيات» drops out — the rest stays exactly as each role had it.
  const shown = (href: string) => !isPathRevoked(user, href);
  const mainItems: NavItem[] = [
    ...(shown('/dashboard') || (user && isAttendanceTracked(user)) ? [{ href: '/dashboard', icon: Home, label: 'الرئيسية', active: pathname === '/dashboard' }] : []),
    ...(shown('/dashboard/my-tasks') ? [{ href: '/dashboard/my-tasks', icon: CheckSquare, label: 'مهامي', active: pathname?.startsWith('/dashboard/my-tasks') }] : []),
    ...(canCreate ? [{
      href: '/dashboard/create-task',
      icon: Plus,
      label: 'إنشاء سريع',
      active: pathname === '/dashboard/create-task',
      isCenter: true,
    }] : []),
    ...(shown('/dashboard/tasks') ? [{ href: '/dashboard/tasks', icon: ListTodo, label: 'المهام', active: pathname?.startsWith('/dashboard/tasks') }] : []),
  ];
  // Fills a slot the hidden tabs freed (a «واتساب بس» moderator), never squeezes a full bar.
  if (mainItems.length < 4 && user && canOpenPath(user, '/dashboard/whatsapp')) {
    mainItems.push({ href: '/dashboard/whatsapp', icon: MessageCircle, label: 'واتساب', active: pathname?.startsWith('/dashboard/whatsapp') });
  }
  const navItems: NavItem[] = [
    ...mainItems,
    { href: '/dashboard/notifications', icon: Bell, label: 'الإشعارات', active: pathname === '/dashboard/notifications', badge: unreadNotifications },
  ];

  return (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 z-50 bg-white dark:bg-[#111C33] border-t border-slate-200 dark:border-slate-800/80 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)] dark:shadow-none">
      <div className="absolute inset-0 pointer-events-none" />
      <div className="absolute inset-0 pointer-events-none" />

      <div
        className="relative flex flex-row items-center justify-around h-16 max-w-md mx-auto px-2"
      >
        {navItems.map((item) => {
          const Icon = item.icon;

          if (item.isCenter) {
            return (
              <button
                key="quick-create-fab"
                onClick={() => openQuickCreate()}
                className="flex flex-col items-center justify-center gap-1 relative flex-1"
              >
                <div
                  className={cn(
                    'flex items-center justify-center w-8 h-8 rounded-xl transition-transform active:scale-90',
                    'bg-primary/10',
                    item.active && 'ring-2 ring-primary/30 ring-offset-2 ring-offset-background'
                  )}
                >
                  <Icon className="h-6 w-6 text-primary" strokeWidth={2.5} />
                </div>
                <span className="text-[10px] font-semibold text-primary">{item.label}</span>
              </button>
            );
          }

          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                'flex flex-col items-center justify-center gap-1 transition-colors duration-200 touch-manipulation flex-1',
                item.active ? 'text-primary' : 'text-slate-400 hover:text-primary active:text-primary'
              )}
            >
              <div className="relative active:scale-90 transition-transform">
                {item.active && <div className="absolute inset-0 pointer-events-none" />}
                <div className="relative">
                  <Icon
                    className="h-6 w-6 transition-colors duration-200"
                    strokeWidth={item.active ? 2.5 : 2}
                  />
                  {item.badge !== undefined && item.badge > 0 && (
                    <div className="absolute -top-1 -right-1">
                      <Badge variant="destructive" className="bg-red-500 text-white h-4 min-w-4 px-1 text-[9px] flex items-center justify-center font-bold">
                        {item.badge > 99 ? '99+' : item.badge}
                      </Badge>
                    </div>
                  )}
                </div>
              </div>
              <span className={cn('text-[10px] font-medium transition-all', item.active && 'font-bold')}>
                {item.label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
