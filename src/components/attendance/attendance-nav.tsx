'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useUser } from '@/firebase';
import { getAttendanceNavLinks } from '@/lib/attendance/attendance-nav-links';

export function AttendanceNav() {
  const pathname = usePathname();
  const { user } = useUser();
  return (
    <nav className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto no-scrollbar [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-xl border border-border bg-surface p-1.5 text-sm" aria-label="أقسام الحضور">
      {getAttendanceNavLinks(user).map(link => (
        <Link
          key={link.href}
          href={link.href}
          aria-current={pathname === link.href ? 'page' : undefined}
          className={pathname === link.href
            ? 'shrink-0 whitespace-nowrap bg-primary text-primary-foreground shadow-sm font-semibold rounded-lg px-3.5 py-1.5 transition-colors'
            : 'shrink-0 text-text-muted hover:text-text hover:bg-surface/60 rounded-lg px-3.5 py-1.5 transition-colors whitespace-nowrap'}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
