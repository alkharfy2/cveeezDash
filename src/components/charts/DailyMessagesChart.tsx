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

interface DailyMessagesChartProps {
  data: Array<{
    date: string;
    inbound: number;
    outbound: number;
  }>;
}

export function DailyMessagesChart({ data }: DailyMessagesChartProps) {
  const chartData = useMemo(() => {
    return data.map(d => ({
      ...d,
      label: new Date(d.date).toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' }),
    }));
  }, [data]);

  const totalMessages = data.reduce((sum, d) => sum + d.inbound + d.outbound, 0);

  if (data.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>الرسائل اليومية</CardTitle>
          <CardDescription>عدد الرسائل الواردة والصادرة يومياً</CardDescription>
        </CardHeader>
        <CardContent className="h-[300px] flex items-center justify-center">
          <p className="text-muted-foreground">لا توجد بيانات لعرضها</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>الرسائل اليومية</CardTitle>
        <CardDescription>إجمالي {totalMessages} رسالة</CardDescription>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={300}>
          <BarChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="label" fontSize={12} />
            <YAxis fontSize={12} />
            <Tooltip
              contentStyle={{
                backgroundColor: 'hsl(var(--card))',
                border: '1px solid hsl(var(--border))',
                borderRadius: '8px',
                direction: 'rtl',
              }}
            />
            <Legend />
            <Bar dataKey="inbound" name="واردة" fill="#3b82f6" radius={[4, 4, 0, 0]} />
            <Bar dataKey="outbound" name="صادرة" fill="#10b981" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
