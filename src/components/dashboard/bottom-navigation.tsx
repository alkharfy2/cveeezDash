'use client';

import { Home, ListTodo, Plus, Bell, CheckSquare } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { useUser } from '@/firebase';
import { useQuickCreate } from '@/contexts/QuickCreateContext';

interface BottomNavigationProps {
  unreadNotifications?: number;
}

export function BottomNavigation({ unreadNotifications = 0 }: BottomNavigationProps) {
  const pathname = usePathname();
  const { user } = useUser();
  const { openQuickCreate } = useQuickCreate();

  const canCreateTask = user?.role === 'admin' || user?.role === 'moderator' || user?.role === 'team_leader' || user?.role === 'designer_manager' || user?.role === 'moderator_manager';

  const navItems = [
    { href: '/dashboard', icon: Home, label: 'الرئيسية', active: pathname === '/dashboard' },
    { href: '/dashboard/my-tasks', icon: CheckSquare, label: 'مهامي', active: pathname?.startsWith('/dashboard/my-tasks') },
    ...(canCreateTask ? [{
      href: '/dashboard/create-task',
      icon: Plus,
      label: 'إنشاء سريع',
      active: pathname === '/dashboard/create-task',
      isCenter: true,
    }] : []),
    { href: '/dashboard/tasks', icon: ListTodo, label: 'المهام', active: pathname?.startsWith('/dashboard/tasks') },
    { href: '/dashboard/notifications', icon: Bell, label: 'الإشعارات', active: pathname === '/dashboard/notifications', badge: unreadNotifications },
  ];

  return (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 z-50">
      <div className="absolute inset-0 bg-gradient-to-t from-background via-background/98 to-background/95 backdrop-blur-xl border-t border-border/50" />
      <div className="absolute left-1/2 -translate-x-1/2 -top-4 w-20 h-20 bg-primary/20 rounded-full blur-2xl" />

      <div
        className="relative flex flex-row items-center justify-around h-[72px] max-w-md mx-auto px-2"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        {navItems.map((item) => {
          const Icon = item.icon;

          if (item.isCenter) {
            return (
              <button
                key="quick-create-fab"
                onClick={() => openQuickCreate()}
                className="flex flex-col items-center justify-end relative flex-1 pb-2"
              >
                <div
                  className={cn(
                    'absolute -top-10 flex items-center justify-center w-14 h-14 rounded-2xl shadow-xl transition-transform active:scale-90 hover:scale-105',
                    'bg-gradient-to-br from-primary via-primary to-primary/80 border-4 border-background',
                    item.active && 'ring-2 ring-primary/30 ring-offset-2 ring-offset-background'
                  )}
                  style={{ boxShadow: '0 8px 32px -4px rgba(var(--primary-rgb, 16, 185, 129), 0.4)' }}
                >
                  <Icon className="h-6 w-6 text-primary-foreground" strokeWidth={2.5} />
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
                item.active ? 'text-primary' : 'text-muted-foreground hover:text-foreground active:text-primary'
              )}
            >
              <div className="relative active:scale-90 transition-transform">
                {item.active && <div className="absolute -inset-2 bg-primary/10 rounded-xl" />}
                <div className="relative p-1.5">
                  <Icon
                    className={cn('h-5 w-5 transition-transform duration-200', item.active && 'scale-110')}
                    strokeWidth={item.active ? 2.5 : 2}
                  />
                  {item.badge !== undefined && item.badge > 0 && (
                    <div className="absolute -top-1 -right-1">
                      <Badge variant="destructive" className="h-4 min-w-4 px-1 text-[9px] flex items-center justify-center animate-pulse">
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
