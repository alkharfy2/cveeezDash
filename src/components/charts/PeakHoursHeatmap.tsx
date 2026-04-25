'use client';

import { cn } from '@/lib/utils';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface HeatmapItem {
  day: number;
  dayName: string;
  hour: number;
  count: number;
}

interface PeakHoursHeatmapProps {
  data: HeatmapItem[];
}

const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function getColor(count: number, max: number) {
  if (count === 0) return 'bg-slate-100 dark:bg-slate-800';
  const ratio = count / max;
  if (ratio > 0.75) return 'bg-red-500 dark:bg-red-600 text-white';
  if (ratio > 0.5) return 'bg-orange-400 dark:bg-orange-500 text-white';
  if (ratio > 0.25) return 'bg-emerald-400 dark:bg-emerald-500 text-white';
  return 'bg-emerald-200 dark:bg-emerald-800 text-emerald-800 dark:text-emerald-200';
}

export function PeakHoursHeatmap({ data }: PeakHoursHeatmapProps) {
  // Build lookup
  const lookup: Record<string, number> = {};
  let maxCount = 1;
  data.forEach(item => {
    const key = `${item.day}-${item.hour}`;
    lookup[key] = item.count;
    if (item.count > maxCount) maxCount = item.count;
  });

  const hours = Array.from({ length: 24 }, (_, i) => i);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">خريطة الحرارة — الساعات × الأيام</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <div className="min-w-[600px]">
            {/* Hour labels */}
            <div className="flex gap-[2px] mb-1 mr-16">
              {hours.map(h => (
                <div key={h} className="flex-1 text-center text-[9px] text-muted-foreground">
                  {h % 3 === 0 ? `${h}` : ''}
                </div>
              ))}
            </div>

            {/* Grid */}
            {DAY_NAMES.map((day, dayIdx) => (
              <div key={dayIdx} className="flex items-center gap-[2px] mb-[2px]">
                <div className="w-16 text-[10px] text-muted-foreground text-left shrink-0 truncate">{day}</div>
                {hours.map(hour => {
                  const count = lookup[`${dayIdx}-${hour}`] || 0;
                  return (
                    <div
                      key={hour}
                      className={cn(
                        'flex-1 aspect-square rounded-sm flex items-center justify-center text-[8px] font-medium transition-colors cursor-default',
                        getColor(count, maxCount)
                      )}
                      title={`${day} ${hour}:00 — ${count} رسالة`}
                    >
                      {count > 0 ? count : ''}
                    </div>
                  );
                })}
              </div>
            ))}

            {/* Legend */}
            <div className="flex items-center justify-end gap-2 mt-3 text-[10px] text-muted-foreground">
              <span>أقل</span>
              <div className="w-3 h-3 rounded-sm bg-emerald-200 dark:bg-emerald-800" />
              <div className="w-3 h-3 rounded-sm bg-emerald-400 dark:bg-emerald-500" />
              <div className="w-3 h-3 rounded-sm bg-orange-400 dark:bg-orange-500" />
              <div className="w-3 h-3 rounded-sm bg-red-500 dark:bg-red-600" />
              <span>أكثر</span>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
