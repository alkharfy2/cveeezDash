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

interface ModeratorPerformanceChartProps {
  data: Array<{
    moderatorId: string;
    moderatorName: string;
    conversationCount: number;
    messageCount: number;
    avgResponseTime: number;
  }>;
}

function formatResponseTime(seconds: number): string {
  if (seconds < 60) return `${seconds} ث`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} د`;
  return `${Math.round(seconds / 3600)} س`;
}

export function ModeratorPerformanceChart({ data }: ModeratorPerformanceChartProps) {
  const chartData = useMemo(() => {
    return data.map(d => ({
      name: d.moderatorName,
      محادثات: d.conversationCount,
      رسائل: d.messageCount,
      'وقت الرد (دقيقة)': Math.round(d.avgResponseTime / 60),
    }));
  }, [data]);

  if (data.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>أداء المشرفين</CardTitle>
          <CardDescription>مقارنة أداء المشرفين في واتساب</CardDescription>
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
        <CardTitle>أداء المشرفين</CardTitle>
        <CardDescription>{data.length} مشرفين نشطين</CardDescription>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={300}>
          <BarChart data={chartData} layout="vertical">
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis type="number" fontSize={12} />
            <YAxis dataKey="name" type="category" fontSize={12} width={100} />
            <Tooltip
              contentStyle={{
                backgroundColor: 'hsl(var(--card))',
                border: '1px solid hsl(var(--border))',
                borderRadius: '8px',
                direction: 'rtl',
              }}
            />
            <Legend />
            <Bar dataKey="محادثات" fill="#8b5cf6" radius={[0, 4, 4, 0]} />
            <Bar dataKey="رسائل" fill="#3b82f6" radius={[0, 4, 4, 0]} />
          </BarChart>
        </ResponsiveContainer>

        {/* Response time table */}
        <div className="mt-4 border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-right p-2 font-medium">المشرف</th>
                <th className="text-center p-2 font-medium">المحادثات</th>
                <th className="text-center p-2 font-medium">متوسط وقت الرد</th>
              </tr>
            </thead>
            <tbody>
              {data.map(mod => (
                <tr key={mod.moderatorId} className="border-t">
                  <td className="p-2">{mod.moderatorName}</td>
                  <td className="text-center p-2">{mod.conversationCount}</td>
                  <td className="text-center p-2">
                    {mod.avgResponseTime > 0 ? formatResponseTime(mod.avgResponseTime) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
