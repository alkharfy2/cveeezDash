'use client';

import { Home, ListTodo, Plus, Bell, Settings, CheckSquare } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { LazyMotion, domAnimation, m } from 'framer-motion';
import { useUser } from '@/firebase';
import { useQuickCreate } from '@/contexts/QuickCreateContext';

interface BottomNavigationProps {
  unreadNotifications?: number;
}

export function BottomNavigation({ unreadNotifications = 0 }: BottomNavigationProps) {
  const pathname = usePathname();
  const { user } = useUser();
  const { openQuickCreate } = useQuickCreate();

  // التحقق من صلاحية إضافة مهمة (للأدمن والمودريتور وقائد الفريق فقط)
  const canCreateTask = user?.role === 'admin' || user?.role === 'moderator' || user?.role === 'team_leader' || user?.role === 'designer_manager' || user?.role === 'moderator_manager';

  // 5 أزرار: الرئيسية - مهامي - إنشاء سريع (في المنتصف) - المهام - الإشعارات
  const navItems = [
    {
      href: '/dashboard',
      icon: Home,
      label: 'الرئيسية',
      active: pathname === '/dashboard',
    },
    {
      href: '/dashboard/my-tasks',
      icon: CheckSquare,
      label: 'مهامي',
      active: pathname?.startsWith('/dashboard/my-tasks'),
    },
    // زر الإنشاء السريع — يفتح Quick Create Modal (سيتم ربطه في التغيير 2)
    ...(canCreateTask ? [{
      href: '/dashboard/create-task',
      icon: Plus,
      label: 'إنشاء سريع',
      active: pathname === '/dashboard/create-task',
      isCenter: true,
    }] : []),
    {
      href: '/dashboard/tasks',
      icon: ListTodo,
      label: 'المهام',
      active: pathname?.startsWith('/dashboard/tasks'),
    },
    {
      href: '/dashboard/notifications',
      icon: Bell,
      label: 'الإشعارات',
      active: pathname === '/dashboard/notifications',
      badge: unreadNotifications,
    },
  ];

  return (
    <LazyMotion features={domAnimation}>
    <nav className="md:hidden fixed bottom-0 left-0 right-0 z-50">
      {/* Background with blur and gradient */}
      <div className="absolute inset-0 bg-gradient-to-t from-background via-background/98 to-background/95 backdrop-blur-xl border-t border-border/50" />
      
      {/* Glow effect behind center button */}
      <div className="absolute left-1/2 -translate-x-1/2 -top-4 w-20 h-20 bg-primary/20 rounded-full blur-2xl" />
      
      <div className="relative flex flex-row items-center justify-around h-[72px] max-w-md mx-auto px-2" style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
        {navItems.map((item, index) => {
          const Icon = item.icon;
          
          if (item.isCenter) {
            // Center button (Quick Create) - Opens modal instead of navigating
            return (
              <button
                key="quick-create-fab"
                onClick={() => openQuickCreate()}
                className="flex flex-col items-center justify-end relative flex-1 pb-2"
              >
                <m.div
                  whileTap={{ scale: 0.9 }}
                  whileHover={{ scale: 1.05 }}
                  className={cn(
                    "absolute -top-10 flex items-center justify-center w-14 h-14 rounded-2xl shadow-xl",
                    "bg-gradient-to-br from-primary via-primary to-primary/80",
                    "border-4 border-background",
                    item.active && "ring-2 ring-primary/30 ring-offset-2 ring-offset-background"
                  )}
                  style={{
                    boxShadow: '0 8px 32px -4px rgba(var(--primary-rgb, 16, 185, 129), 0.4)',
                  }}
                >
                  <Icon className="h-6 w-6 text-primary-foreground" strokeWidth={2.5} />
                </m.div>
                <span className={cn(
                  "text-[10px] font-semibold text-primary",
                )}>
                  {item.label}
                </span>
              </button>
            );
          }

          // Regular nav items
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                'flex flex-col items-center justify-center gap-1 transition-all duration-200 touch-manipulation flex-1',
                item.active
                  ? 'text-primary'
                  : 'text-muted-foreground hover:text-foreground active:text-primary'
              )}
            >
              <m.div
                whileTap={{ scale: 0.85 }}
                className="relative"
              >
                {/* Active indicator */}
                {item.active && (
                  <m.div
                    layoutId="activeTab"
                    className="absolute -inset-2 bg-primary/10 rounded-xl"
                    transition={{ type: "spring", duration: 0.5 }}
                  />
                )}
                
                <div className="relative p-1.5">
                  <Icon 
                    className={cn(
                      "h-5 w-5 transition-all duration-200",
                      item.active && "scale-110"
                    )} 
                    strokeWidth={item.active ? 2.5 : 2}
                  />
                  
                  {/* Notification badge */}
                  {item.badge !== undefined && item.badge > 0 && (
                    <m.div
                      initial={{ scale: 0 }}
                      animate={{ scale: 1 }}
                      className="absolute -top-1 -right-1"
                    >
                      <Badge
                        variant="destructive"
                        className="h-4 min-w-4 px-1 text-[9px] flex items-center justify-center animate-pulse"
                      >
                        {item.badge > 99 ? '99+' : item.badge}
                      </Badge>
                    </m.div>
                  )}
                </div>
              </m.div>
              
              <span className={cn(
                "text-[10px] font-medium transition-all",
                item.active && "font-bold"
              )}>
                {item.label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
    </LazyMotion>
  );
}
