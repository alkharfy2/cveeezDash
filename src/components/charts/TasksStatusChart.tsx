'use client';

import { useMemo } from 'react';
import { PieChart, Pie, Cell, ResponsiveContainer, Legend, Tooltip } from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { Task } from '@/lib/types';

interface TasksStatusChartProps {
  tasks: Task[];
}

const COLORS = {
  pending: '#f59e0b',     // أصفر - قيد الانتظار
  'in-progress': '#3b82f6', // أزرق - قيد التنفيذ
  review: '#8b5cf6',      // بنفسجي - مراجعة
  done: '#10b981',        // أخضر - مكتمل
  cancelled: '#ef4444',   // أحمر - ملغي
};

const STATUS_LABELS = {
  pending: 'قيد الانتظار',
  'in-progress': 'قيد التنفيذ',
  review: 'مراجعة',
  done: 'مكتمل',
  cancelled: 'ملغي',
};

export function TasksStatusChart({ tasks }: TasksStatusChartProps) {
  const chartData = useMemo(() => {
    // حساب عدد المهام لكل حالة
    const statusCounts: Record<string, number> = {
      pending: 0,
      'in-progress': 0,
      review: 0,
      done: 0,
      cancelled: 0,
    };

    tasks.forEach((task) => {
      if (statusCounts[task.status] !== undefined) {
        statusCounts[task.status]++;
      }
    });

    // تحويل إلى مصفوفة للرسم البياني
    return Object.entries(statusCounts)
      .filter(([_, count]) => count > 0) // إخفاء الحالات التي لا توجد بها مهام
      .map(([status, count]) => ({
        name: STATUS_LABELS[status as keyof typeof STATUS_LABELS],
        value: count,
        status,
      }));
  }, [tasks]);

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
                  fill={COLORS[entry.status as keyof typeof COLORS]}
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
              formatter={(value, entry: any) => {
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
