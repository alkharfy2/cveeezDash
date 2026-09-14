'use client';

import { useMemo } from 'react';
import { PieChart, Pie, Cell, ResponsiveContainer, Legend, Tooltip } from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useLanguage } from '@/contexts/LanguageContext';
import { statusLabelKey } from '@/lib/status-labels';

interface TasksStatusChartProps {
  /** عدد المهام لكل حالة (من aggregates السيرفر) */
  byStatus: Record<string, number>;
}

// الحالات الحقيقية للمهام — النسخة القديمة كانت بتعدّ pending/in-progress/review اللي مش موجودين أصلًا،
// فالرسم كان بيطلع «مكتمل + ملغي» بس.
const COLORS: Record<string, string> = {
  new: '#f59e0b',
  in_progress: '#3b82f6',
  submitted: '#06b6d4',
  to_review: '#8b5cf6',
  revision: '#f97316',
  rejected: '#64748b',
  done: '#10b981',
  cancelled: '#ef4444',
};
const ORDER = ['new', 'in_progress', 'submitted', 'to_review', 'revision', 'rejected', 'done', 'cancelled'];

export function TasksStatusChart({ byStatus }: TasksStatusChartProps) {
  const { t } = useLanguage();
  const chartData = useMemo(
    () => ORDER
      .filter((status) => (byStatus[status] || 0) > 0) // إخفاء الحالات التي لا توجد بها مهام
      .map((status) => ({ name: t(statusLabelKey(status)), value: byStatus[status], status })),
    [byStatus, t],
  );

  const totalTasks = chartData.reduce((sum, item) => sum + item.value, 0);

  if (totalTasks === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>توزيع المهام حسب الحالة</CardTitle>
          <CardDescription>الرسم البياني الدائري لحالات المهام</CardDescription>
        </CardHeader>
        <CardContent className="h-[300px] flex items-center justify-center">
          <p className="text-muted-foreground">لا توجد مهام لعرضها</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>توزيع المهام حسب الحالة</CardTitle>
        <CardDescription>
          إجمالي {totalTasks} مهمة
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={300}>
          <PieChart>
            <Pie
              data={chartData}
              cx="50%"
              cy="50%"
              labelLine={false}
              outerRadius={70}
              fill="#8884d8"
              dataKey="value"
            >
              {chartData.map((entry, index) => (
                <Cell
                  key={`cell-${index}`}
                  fill={COLORS[entry.status]}
                />
              ))}
            </Pie>
            <Tooltip
              content={({ active, payload }) => {
                if (active && payload && payload.length) {
                  const data = payload[0].payload;
                  return (
                    <div className="bg-background border border-border rounded-lg p-3 shadow-lg">
                      <p className="font-semibold">{data.name}</p>
                      <p className="text-sm text-muted-foreground">
                        {data.value} مهمة ({((data.value / totalTasks) * 100).toFixed(1)}%)
                      </p>
                    </div>
                  );
                }
                return null;
              }}
            />
            <Legend
              verticalAlign="bottom"
              height={60}
              wrapperStyle={{ fontSize: '12px', lineHeight: '20px' }}
              formatter={(value) => {
                const item = chartData.find(d => d.name === value);
                return `${value} (${item?.value || 0})`;
              }}
            />
          </PieChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
