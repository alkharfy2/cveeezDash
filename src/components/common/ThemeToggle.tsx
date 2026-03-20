'use client';

import { Moon, Sun, Monitor, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { useTheme } from '@/contexts/ThemeContext';
import { cn } from '@/lib/utils';

const themes = [
  { 
    value: 'light' as const, 
    label: 'فاتح', 
    labelEn: 'Light',
    icon: Sun, 
    color: 'text-amber-500',
    bgHover: 'hover:bg-amber-50 dark:hover:bg-amber-950/20'
  },
  { 
    value: 'dark' as const, 
    label: 'داكن', 
    labelEn: 'Dark',
    icon: Moon, 
    color: 'text-indigo-500',
    bgHover: 'hover:bg-indigo-50 dark:hover:bg-indigo-950/20'
  },
  { 
    value: 'system' as const, 
    label: 'تلقائي', 
    labelEn: 'System',
    icon: Monitor, 
    color: 'text-slate-500',
    bgHover: 'hover:bg-slate-50 dark:hover:bg-slate-800'
  },
];

export default function ThemeToggle() {
  const { theme, setTheme, resolvedTheme } = useTheme();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button 
          variant="ghost" 
          size="icon" 
          className={cn(
            "relative h-9 w-9 rounded-lg transition-all duration-300",
            "hover:bg-slate-100 dark:hover:bg-slate-800",
            "focus-visible:ring-2 focus-visible:ring-emerald-500"
          )}
        >
          <Sun className={cn(
            "h-5 w-5 transition-all duration-500 text-amber-500",
            resolvedTheme === 'dark' 
              ? "rotate-90 scale-0 opacity-0" 
              : "rotate-0 scale-100 opacity-100"
          )} />
          <Moon className={cn(
            "absolute h-5 w-5 transition-all duration-500 text-indigo-400",
            resolvedTheme === 'dark' 
              ? "rotate-0 scale-100 opacity-100" 
              : "-rotate-90 scale-0 opacity-0"
          )} />
          <span className="sr-only">
            {resolvedTheme === 'dark' ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن'}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuLabel className="text-xs text-slate-500 dark:text-slate-400">
          المظهر
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {themes.map((t) => (
          <DropdownMenuItem 
            key={t.value}
            onClick={() => setTheme(t.value)}
            className={cn(
              "flex items-center gap-2 cursor-pointer transition-colors",
              t.bgHover,
              theme === t.value && "bg-slate-100 dark:bg-slate-800"
            )}
          >
            <t.icon className={cn("h-4 w-4", t.color)} />
            <span className="flex-1">{t.label}</span>
            {theme === t.value && (
              <Check className="h-4 w-4 text-emerald-500" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Sidebar variant with full theme selector
export function ThemeToggleSidebar({ className }: { className?: string }) {
  const { theme, setTheme, resolvedTheme } = useTheme();

  return (
    <div className={cn(
      "p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800",
      className
    )}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
          المظهر
        </span>
        <div className="flex items-center gap-1.5">
          <div className={cn(
            "w-1.5 h-1.5 rounded-full transition-colors duration-300",
            resolvedTheme === 'dark' ? "bg-indigo-400" : "bg-amber-400"
          )} />
          <span className="text-[10px] text-slate-500 dark:text-slate-400">
            {resolvedTheme === 'dark' ? 'داكن' : 'فاتح'}
          </span>
        </div>
      </div>
      
      <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-200/50 dark:bg-slate-800">
        {themes.map((t) => (
          <button
            key={t.value}
            onClick={() => setTheme(t.value)}
            className={cn(
              "flex-1 flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-[10px] font-medium transition-all duration-200",
              theme === t.value
                ? "bg-white dark:bg-slate-700 shadow-sm text-slate-900 dark:text-slate-100"
                : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300"
            )}
            title={t.label}
          >
            <t.icon className={cn("h-3 w-3", theme === t.value && t.color)} />
          </button>
        ))}
      </div>
    </div>
  );
}
