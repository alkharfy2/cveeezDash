'use client';

import { ClientTier, CLIENT_TIERS, calculateClientTier } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Crown, Star, Medal, Gem, User } from 'lucide-react';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';

interface ClientTierBadgeProps {
  tier?: ClientTier;
  totalSpent?: number;
  completedTasks?: number;
  showLabel?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const tierIcons = {
  regular: User,
  silver: Medal,
  gold: Medal,
  vip: Star,
  platinum: Gem,
};

export function ClientTierBadge({
  tier,
  totalSpent = 0,
  completedTasks = 0,
  showLabel = true,
  size = 'md',
  className,
}: ClientTierBadgeProps) {
  // Calculate tier if not provided
  const actualTier = tier || calculateClientTier(totalSpent, completedTasks);
  const tierInfo = CLIENT_TIERS[actualTier];
  const Icon = tierIcons[actualTier];

  const sizeClasses = {
    sm: 'text-xs px-1.5 py-0.5 gap-1',
    md: 'text-sm px-2 py-1 gap-1.5',
    lg: 'text-base px-3 py-1.5 gap-2',
  };

  const iconSizes = {
    sm: 12,
    md: 14,
    lg: 18,
  };

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className={cn(
              'inline-flex items-center rounded-full font-medium transition-all',
              tierInfo.bgColor,
              tierInfo.color,
              sizeClasses[size],
              className
            )}
          >
            <span>{tierInfo.icon}</span>
            {showLabel && <span>{tierInfo.labelAr}</span>}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-center">
          <p className="font-bold">{tierInfo.labelAr} ({tierInfo.label})</p>
          <p className="text-xs text-muted-foreground">
            الحد الأدنى: {tierInfo.minSpent} جنيه | {tierInfo.minTasks} مهام
          </p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

// Tier selector for manual assignment
interface TierSelectorProps {
  currentTier?: ClientTier;
  onSelect: (tier: ClientTier) => void;
  disabled?: boolean;
}

export function TierSelector({ currentTier = 'regular', onSelect, disabled }: TierSelectorProps) {
  const tiers: ClientTier[] = ['regular', 'silver', 'gold', 'vip', 'platinum'];

  return (
    <div className="flex flex-wrap gap-2">
      {tiers.map((tier) => {
        const info = CLIENT_TIERS[tier];
        const isSelected = currentTier === tier;

        return (
          <button
            key={tier}
            onClick={() => onSelect(tier)}
            disabled={disabled}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium transition-all',
              'border-2',
              isSelected
                ? `${info.bgColor} ${info.color} border-current`
                : 'bg-background border-border hover:border-current',
              disabled && 'opacity-50 cursor-not-allowed'
            )}
          >
            <span>{info.icon}</span>
            <span>{info.labelAr}</span>
          </button>
        );
      })}
    </div>
  );
}

// Tier progress indicator
interface TierProgressProps {
  totalSpent: number;
  completedTasks: number;
  currentTier: ClientTier;
}

export function TierProgress({ totalSpent, completedTasks, currentTier }: TierProgressProps) {
  const tiers: ClientTier[] = ['regular', 'silver', 'gold', 'vip', 'platinum'];
  const currentIndex = tiers.indexOf(currentTier);
  const nextTier = currentIndex < tiers.length - 1 ? tiers[currentIndex + 1] : null;

  if (!nextTier) {
    return (
      <div className="text-center p-2 rounded-lg bg-gradient-to-r from-cyan-100 to-blue-100 dark:from-cyan-900/30 dark:to-blue-900/30">
        <span className="text-lg">💎</span>
        <p className="font-bold text-xs text-cyan-600 dark:text-cyan-400">أعلى مستوى!</p>
      </div>
    );
  }

  const nextTierInfo = CLIENT_TIERS[nextTier];
  const spentProgress = Math.min((totalSpent / nextTierInfo.minSpent) * 100, 100);
  const tasksProgress = Math.min((completedTasks / nextTierInfo.minTasks) * 100, 100);

  return (
    <div className="space-y-2 p-2 rounded-lg bg-muted/50 min-w-[180px]">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium">التقدم نحو {nextTierInfo.labelAr}</span>
        <span>{nextTierInfo.icon}</span>
      </div>

      <div className="space-y-1.5">
        <div>
          <div className="flex justify-between text-[10px] mb-0.5">
            <span>المبلغ المدفوع</span>
            <span>{totalSpent.toLocaleString()} / {nextTierInfo.minSpent} جنيه</span>
          </div>
          <div className="h-1.5 bg-muted rounded-full overflow-hidden">
            <div
              className="h-full bg-green-500 transition-all duration-500"
              style={{ width: `${spentProgress}%` }}
            />
          </div>
        </div>

        <div>
          <div className="flex justify-between text-[10px] mb-0.5">
            <span>المهام المكتملة</span>
            <span>{completedTasks} / {nextTierInfo.minTasks} مهمة</span>
          </div>
          <div className="h-1.5 bg-muted rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-500 transition-all duration-500"
              style={{ width: `${tasksProgress}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
