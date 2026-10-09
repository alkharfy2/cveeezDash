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
            "relative h-9 w-9 rounded-full p-2 transition-all duration-300",
            "hover:bg-slate-100 dark:hover:bg-slate-800",
            "focus-visible:ring-2 focus-visible:ring-primary"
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
