'use client';

import { Plus } from 'lucide-react';
import { Button } from './button';
import { cn } from '@/lib/utils';
import Link from 'next/link';

interface FloatingActionButtonProps {
  href: string;
  label?: string;
  icon?: React.ReactNode;
  className?: string;
}

export function FloatingActionButton({
  href,
  label = 'إنشاء',
  icon = <Plus className="h-6 w-6" />,
  className,
}: FloatingActionButtonProps) {
  return (
    <Link
      href={href}
      className={cn(
        'fixed bottom-24 right-4 z-40',
        'md:hidden', // Hide on desktop
        className
      )}
    >
      <Button
        size="lg"
        className="h-14 w-14 rounded-full shadow-lg hover:shadow-xl transition-all active:scale-95 bg-primary text-primary-foreground"
        aria-label={label}
      >
        {icon}
      </Button>
    </Link>
  );
}
