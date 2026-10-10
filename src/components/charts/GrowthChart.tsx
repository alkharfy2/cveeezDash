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
import type { MonthBucket } from '@/lib/server/admin-overview';

interface GrowthChartProps {
  /** مهام/عملاء/إيراد كل شهر (من aggregates السيرفر، الأقدم الأول) */
  monthly: MonthBucket[];
}

export function GrowthChart({ monthly }: GrowthChartProps) {
  const chartData = useMemo(() => {
    // تحويل إلى مصفوفة مع حساب التراكم
    let cumulativeTasks = 0;
    let cumulativeClients = 0;

    return monthly.map((m) => {
      cumulativeTasks += m.tasks;
      cumulativeClients += m.clients;

      return {
        month: m.label,
        'مهام الشهر': m.tasks,
        'إجمالي المهام': cumulativeTasks,
        'عملاء جدد': m.clients,
        'إجمالي العملاء': cumulativeClients,
        revenue: m.total,
      };
    });
  }, [monthly]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>نمو الأعمال</CardTitle>
        <CardDescription>
          تتبع نمو المهام والعملاء خلال آخر {monthly.length} أشهر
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
                      <p className="text-sm text-green-600 mt-1">
                        عملاء جدد: {data['عملاء جدد']}
                      </p>
                      <p className="text-sm text-green-800 font-semibold">
                        إجمالي العملاء: {data['إجمالي العملاء']}
                      </p>
                      <p className="text-sm mt-1">
                        إيرادات: {data.revenue.toLocaleString('en-US')} ج.م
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
            <Area
              type="monotone"
              dataKey="إجمالي العملاء"
              stroke="#10b981"
              fillOpacity={1}
              fill="url(#colorClients)"
              strokeWidth={2}
            />
          </AreaChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
