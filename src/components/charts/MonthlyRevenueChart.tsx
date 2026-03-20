'use client';

import { useMemo } from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { Task, Invoice } from '@/lib/types';
import { toDate } from '@/lib/date-utils';

interface MonthlyRevenueChartProps {
  tasks: Task[];
  invoices?: Invoice[];
  months?: number; // عدد الأشهر للعرض (افتراضي: 6)
}

export function MonthlyRevenueChart({ tasks, invoices, months = 6 }: MonthlyRevenueChartProps) {
  const chartData = useMemo(() => {
    // الحصول على آخر N شهر
    const now = new Date();
    const monthsData: Record<string, { total: number; paid: number; remaining: number }> = {};

    // تهيئة الأشهر
    for (let i = months - 1; i >= 0; i--) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthKey = date.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short' });
      monthsData[monthKey] = { total: 0, paid: 0, remaining: 0 };
    }

    // حساب الإيرادات من المهام لكل شهر
    tasks.forEach((task) => {
      const createdDate = toDate(task.createdAt);
      const monthKey = createdDate.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short' });

      if (monthsData[monthKey]) {
        monthsData[monthKey].total += task.financialTotal || 0;
        monthsData[monthKey].paid += task.financialPaid || 0;
        monthsData[monthKey].remaining += task.financialRemaining || 0;
      }
    });

    // إضافة الإيرادات من الفواتير
    if (invoices) {
      invoices.forEach((invoice) => {
        const issueDate = toDate(invoice.issueDate);
        const monthKey = issueDate.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short' });

        if (monthsData[monthKey]) {
          monthsData[monthKey].total += invoice.total || 0;
          monthsData[monthKey].paid += invoice.paidAmount || 0;
          monthsData[monthKey].remaining += invoice.remainingAmount || 0;
        }
      });
    }

    // تحويل إلى مصفوفة
    return Object.entries(monthsData).map(([month, data]) => ({
      month,
      'الإجمالي': data.total,
      'المدفوع': data.paid,
      'المتبقي': data.remaining,
    }));
  }, [tasks, invoices, months]);

  const totalRevenue = chartData.reduce((sum, item) => sum + item['الإجمالي'], 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>الإيرادات الشهرية</CardTitle>
        <CardDescription>
          تتبع الإيرادات خلال آخر {months} أشهر - الإجمالي: {totalRevenue.toLocaleString()} ج.م
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={350}>
          <LineChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis
              dataKey="month"
              tick={{ fontSize: 12 }}
              angle={-15}
              textAnchor="end"
              height={60}
            />
            <YAxis
              tick={{ fontSize: 12 }}
              tickFormatter={(value) => `${(value / 1000).toFixed(0)}k`}
            />
            <Tooltip
              content={({ active, payload }) => {
                if (active && payload && payload.length) {
                  return (
                    <div className="bg-background border border-border rounded-lg p-3 shadow-lg">
                      <p className="font-semibold mb-2">{payload[0].payload.month}</p>
                      {payload.map((entry, index) => (
                        <p key={index} className="text-sm" style={{ color: entry.color }}>
                          {entry.name}: {Number(entry.value).toLocaleString()} ج.م
                        </p>
                      ))}
                    </div>
                  );
                }
                return null;
              }}
            />
            <Legend />
            <Line
              type="monotone"
              dataKey="الإجمالي"
              stroke="#8b5cf6"
              strokeWidth={2}
              dot={{ r: 4 }}
              activeDot={{ r: 6 }}
            />
            <Line
              type="monotone"
              dataKey="المدفوع"
              stroke="#10b981"
              strokeWidth={2}
              dot={{ r: 4 }}
              activeDot={{ r: 6 }}
            />
            <Line
              type="monotone"
              dataKey="المتبقي"
              stroke="#ef4444"
              strokeWidth={2}
              dot={{ r: 4 }}
              activeDot={{ r: 6 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
