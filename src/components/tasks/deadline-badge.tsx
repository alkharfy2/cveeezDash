'use client';

import { Check, ShieldCheck, Clock, AlertTriangle, AlertOctagon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getDeadlineUrgency, type DeadlineUrgency } from '@/lib/sla';
import type { Service } from '@/lib/types';

const ICONS = {
  check: Check,
  shield: ShieldCheck,
  clock: Clock,
  'alert-triangle': AlertTriangle,
  'alert-octagon': AlertOctagon,
} as const;

interface DeadlineBadgeProps {
  dueDate: any;
  /** Task start time — lets LinkedIn tasks use the real 10-day deadline. */
  taskDate?: any;
  status?: string;
  services?: Service[] | null;
  /** Show even when the task is done/cancelled/has no due date. */
  showNeutral?: boolean;
  className?: string;
  size?: 'sm' | 'md';
}

/**
 * Color-coded deadline pill (green→amber→red) with an icon + Arabic countdown.
 * Color is always paired with an icon and text (WCAG 1.4.1 — not color alone).
 */
export function DeadlineBadge({ dueDate, taskDate, status, services, showNeutral = false, className, size = 'sm' }: DeadlineBadgeProps) {
  const u: DeadlineUrgency = getDeadlineUrgency({ dueDate, taskDate, status, services });
  if (u.bucket === 'neutral' && !showNeutral) return null;

  const Icon = ICONS[u.icon];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md font-medium whitespace-nowrap',
        size === 'sm' ? 'text-[11px] px-1.5 py-0.5' : 'text-xs px-2 py-1',
        u.colorClass,
        className,
      )}
      title={u.label}
    >
      <Icon className={size === 'sm' ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
      <span>{u.label}</span>
    </span>
  );
}
