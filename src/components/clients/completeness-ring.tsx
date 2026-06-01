'use client';

import { cn } from '@/lib/utils';
import { scoreClientCompleteness, type CompletenessBucket } from '@/lib/data-completeness';
import type { Service } from '@/lib/types';

const RING_COLOR: Record<CompletenessBucket, string> = {
  high: 'text-emerald-500',
  medium: 'text-amber-500',
  low: 'text-red-500',
};

const TEXT_COLOR: Record<CompletenessBucket, string> = {
  high: 'text-emerald-600 dark:text-emerald-400',
  medium: 'text-amber-600 dark:text-amber-400',
  low: 'text-red-600 dark:text-red-400',
};

const BADGE_COLOR: Record<CompletenessBucket, string> = {
  high: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  medium: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  low: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
};

interface Props {
  services?: Service[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: Record<string, any>;
  size?: number;
  showNextStep?: boolean;
  className?: string;
}

/** SVG progress ring showing weighted client-data completeness. */
export function CompletenessRing({ services, data, size = 72, showNextStep = true, className }: Props) {
  const result = scoreClientCompleteness(services, data);
  const stroke = 6;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - result.score / 100);

  return (
    <div className={cn('flex items-center gap-3', className)}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={radius} strokeWidth={stroke} className="stroke-slate-200 dark:stroke-slate-700" fill="none" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            strokeWidth={stroke}
            strokeLinecap="round"
            className={cn('fill-none transition-all duration-500', RING_COLOR[result.bucket])}
            stroke="currentColor"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={cn('font-bold leading-none', TEXT_COLOR[result.bucket])} style={{ fontSize: size * 0.26 }}>
            {result.score}%
          </span>
        </div>
      </div>
      <div className="min-w-0">
        <p className="text-sm font-medium">اكتمال بيانات العميل</p>
        {showNextStep && result.topMissing ? (
          <p className="text-xs text-muted-foreground">
            أضِف <span className="font-medium">{result.topMissing.label}</span> (+{result.topMissing.weight}%) لرفع الجاهزية
          </p>
        ) : (
          <p className="text-xs text-emerald-600 dark:text-emerald-400">البيانات كافية لبدء العمل ✅</p>
        )}
      </div>
    </div>
  );
}

interface BadgeProps {
  services?: Service[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: Record<string, any>;
  className?: string;
}

/** Compact pill for task cards/lists. */
export function CompletenessBadge({ services, data, className }: BadgeProps) {
  const result = scoreClientCompleteness(services, data);
  return (
    <span
      className={cn('inline-flex items-center gap-1 rounded-md text-[11px] px-1.5 py-0.5 font-medium', BADGE_COLOR[result.bucket], className)}
      title={result.topMissing ? `أهم حقل ناقص: ${result.topMissing.label}` : 'البيانات كافية'}
    >
      البيانات {result.score}%
    </span>
  );
}
