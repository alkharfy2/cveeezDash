'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface DailyItem {
  day: string;
  dayIndex: number;
  count: number;
  percentage: number;
}

interface DailyDistributionProps {
  data: DailyItem[];
  peakDays: string[];
}

export function DailyDistribution({ data, peakDays }: DailyDistributionProps) {
  const maxCount = Math.max(...data.map(d => d.count), 1);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">التوزيع اليومي للرسائل</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex items-end gap-3 h-40">
          {data.map(item => {
            const height = maxCount > 0 ? (item.count / maxCount) * 100 : 0;
            const isPeak = peakDays.includes(item.day);
            return (
              <div key={item.dayIndex} className="flex-1 flex flex-col items-center gap-1">
                <span className={cn(
                  'text-[10px] font-medium',
                  isPeak ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'
                )}>
                  {item.count}
                </span>
                <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-t-sm" style={{ height: '100%' }}>
                  <div
                    className={cn(
                      'w-full rounded-t-sm transition-all mt-auto',
                      isPeak ? 'bg-red-500' : 'bg-blue-500'
                    )}
                    style={{ height: `${height}%`, marginTop: `${100 - height}%` }}
                  />
                </div>
                <span className="text-[9px] text-muted-foreground truncate max-w-full">{item.day}</span>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
