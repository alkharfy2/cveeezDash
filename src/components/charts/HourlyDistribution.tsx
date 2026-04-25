'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface HourlyItem {
  hour: number;
  count: number;
  percentage: number;
}

interface HourlyDistributionProps {
  data: HourlyItem[];
  peakHours: number[];
}

export function HourlyDistribution({ data, peakHours }: HourlyDistributionProps) {
  const maxCount = Math.max(...data.map(d => d.count), 1);

  const formatHour = (h: number) => {
    const period = h < 12 ? 'ص' : 'م';
    const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
    return `${h12} ${period}`;
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">التوزيع الساعي للرسائل</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-1">
          {data.map(item => {
            const width = maxCount > 0 ? (item.count / maxCount) * 100 : 0;
            const isPeak = peakHours.includes(item.hour);
            return (
              <div key={item.hour} className="flex items-center gap-2">
                <span className="text-[10px] text-muted-foreground w-8 text-left shrink-0">{formatHour(item.hour)}</span>
                <div className="flex-1 h-4 bg-slate-100 dark:bg-slate-800 rounded-sm overflow-hidden">
                  <div
                    className={cn(
                      'h-full rounded-sm transition-all',
                      isPeak ? 'bg-red-500' : 'bg-emerald-500'
                    )}
                    style={{ width: `${width}%` }}
                  />
                </div>
                <span className={cn(
                  'text-[10px] w-8 text-right shrink-0',
                  isPeak ? 'text-red-600 dark:text-red-400 font-bold' : 'text-muted-foreground'
                )}>
                  {item.count}
                </span>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
