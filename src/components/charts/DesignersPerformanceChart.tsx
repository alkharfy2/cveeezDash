'use client';

import { useMemo } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { DesignerRow } from '@/lib/server/admin-overview';

interface DesignersPerformanceChartProps {
  /** عدّادات كل مصمم (من count() السيرفر، مرتّبة بالإجمالي) */
  designers: DesignerRow[];
}

export function DesignersPerformanceChart({ designers }: DesignersPerformanceChartProps) {
  const chartData = useMemo(
    () => designers.map((d) => ({
      name: d.name,
      'إجمالي': d.total,
      'مكتمل': d.done,
      'قيد التنفيذ': d.inProgress,
      'قيد الانتظار': d.pending,
      completionRate: d.total > 0 ? (d.done / d.total) * 100 : 0,
    })),
    [designers],
  );

  if (chartData.length === 0 || chartData.every((d) => d['إجمالي'] === 0)) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>أداء المصممين</CardTitle>
          <CardDescription>مقارنة أداء المصممين وإنجازاتهم</CardDescription>
        </CardHeader>
        <CardContent className="h-[350px] flex items-center justify-center">
          <p className="text-muted-foreground">لا توجد بيانات لعرضها</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>أداء المصممين</CardTitle>
        <CardDescription>مقارنة أداء المصممين وإنجازاتهم</CardDescription>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={350}>
          <BarChart data={chartData} margin={{ top: 20, right: 30, left: 20, bottom: 60 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis
              dataKey="name"
              angle={-15}
              textAnchor="end"
              height={80}
              tick={{ fontSize: 11 }}
            />
            <YAxis tick={{ fontSize: 12 }} />
            <Tooltip
              content={({ active, payload }) => {
                if (active && payload && payload.length) {
                  const data = payload[0].payload;
                  return (
                    <div className="bg-background border border-border rounded-lg p-3 shadow-lg">
                      <p className="font-semibold mb-2">{data.name}</p>
                      <p className="text-sm">إجمالي المهام: {data['إجمالي']}</p>
                      <p className="text-sm text-green-600">مكتمل: {data['مكتمل']}</p>
                      <p className="text-sm text-blue-600">قيد التنفيذ: {data['قيد التنفيذ']}</p>
                      <p className="text-sm text-yellow-600">قيد الانتظار: {data['قيد الانتظار']}</p>
                      <p className="text-sm font-semibold mt-1">
                        معدل الإنجاز: {data.completionRate.toFixed(1)}%
                      </p>
                    </div>
                  );
                }
                return null;
              }}
            />
            <Legend />
            <Bar dataKey="مكتمل" stackId="a" fill="#10b981" />
            <Bar dataKey="قيد التنفيذ" stackId="a" fill="#3b82f6" />
            <Bar dataKey="قيد الانتظار" stackId="a" fill="#f59e0b" />
          </BarChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
