'use client';

import { useMemo } from 'react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { Task, Client } from '@/lib/types';
import { toDate } from '@/lib/date-utils';

interface GrowthChartProps {
  tasks: Task[];
  clients?: Client[];
  months?: number;
}

export function GrowthChart({ tasks, clients, months = 6 }: GrowthChartProps) {
  const chartData = useMemo(() => {
    const now = new Date();
    const monthsData: Record<string, { tasks: number; clients: number; revenue: number }> = {};

    // تهيئة الأشهر
    for (let i = months - 1; i >= 0; i--) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthKey = date.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short' });
      monthsData[monthKey] = { tasks: 0, clients: 0, revenue: 0 };
    }

    // حساب المهام والإيرادات لكل شهر
    tasks.forEach((task) => {
      const createdDate = toDate(task.createdAt);
      const monthKey = createdDate.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short' });

      if (monthsData[monthKey]) {
        monthsData[monthKey].tasks++;
        monthsData[monthKey].revenue += task.financialTotal || 0;
      }
    });

    // حساب العملاء الجدد لكل شهر (إذا كانت البيانات متوفرة)
    if (clients) {
      clients.forEach((client) => {
        const createdDate = toDate(client.createdAt);
        const monthKey = createdDate.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short' });

        if (monthsData[monthKey]) {
          monthsData[monthKey].clients++;
        }
      });
    }

    // تحويل إلى مصفوفة مع حساب التراكم
    let cumulativeTasks = 0;
    let cumulativeClients = 0;

    return Object.entries(monthsData).map(([month, data]) => {
      cumulativeTasks += data.tasks;
      cumulativeClients += data.clients;

      return {
        month,
        'مهام الشهر': data.tasks,
        'إجمالي المهام': cumulativeTasks,
        'عملاء جدد': data.clients,
        'إجمالي العملاء': cumulativeClients,
        revenue: data.revenue,
      };
    });
  }, [tasks, clients, months]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>نمو الأعمال</CardTitle>
        <CardDescription>
          تتبع نمو المهام والعملاء خلال آخر {months} أشهر
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={350}>
          <AreaChart data={chartData}>
            <defs>
              <linearGradient id="colorTasks" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.8} />
                <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0.1} />
              </linearGradient>
              <linearGradient id="colorClients" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#10b981" stopOpacity={0.8} />
                <stop offset="95%" stopColor="#10b981" stopOpacity={0.1} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis
              dataKey="month"
              tick={{ fontSize: 12 }}
              angle={-15}
              textAnchor="end"
              height={60}
            />
            <YAxis tick={{ fontSize: 12 }} />
            <Tooltip
              content={({ active, payload }) => {
                if (active && payload && payload.length) {
                  const data = payload[0].payload;
                  return (
                    <div className="bg-background border border-border rounded-lg p-3 shadow-lg">
                      <p className="font-semibold mb-2">{data.month}</p>
                      <p className="text-sm text-purple-600">
                        مهام الشهر: {data['مهام الشهر']}
                      </p>
                      <p className="text-sm text-purple-800 font-semibold">
                        إجمالي المهام: {data['إجمالي المهام']}
                      </p>
                      {clients && (
                        <>
                          <p className="text-sm text-green-600 mt-1">
                            عملاء جدد: {data['عملاء جدد']}
                          </p>
                          <p className="text-sm text-green-800 font-semibold">
                            إجمالي العملاء: {data['إجمالي العملاء']}
                          </p>
                        </>
                      )}
                      <p className="text-sm mt-1">
                        إيرادات: {data.revenue.toLocaleString()} ج.م
                      </p>
                    </div>
                  );
                }
                return null;
              }}
            />
            <Legend />
            <Area
              type="monotone"
              dataKey="إجمالي المهام"
              stroke="#8b5cf6"
              fillOpacity={1}
              fill="url(#colorTasks)"
              strokeWidth={2}
            />
            {clients && (
              <Area
                type="monotone"
                dataKey="إجمالي العملاء"
                stroke="#10b981"
                fillOpacity={1}
                fill="url(#colorClients)"
                strokeWidth={2}
              />
            )}
          </AreaChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
