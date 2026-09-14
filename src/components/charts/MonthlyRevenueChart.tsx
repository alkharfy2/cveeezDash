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
import type { AdminOverview, MonthBucket } from '@/lib/server/admin-overview';
import { businessYmd } from '@/lib/tz';

interface MonthlyRevenueChartProps {
  /** مجاميع المهام لكل شهر (من aggregates السيرفر، الأقدم الأول) */
  monthly: MonthBucket[];
  /** الفواتير بتتضاف على شهر إصدارها — عددها صغير فبتتجمّع هنا */
  invoices?: AdminOverview['invoices'];
}

export function MonthlyRevenueChart({ monthly, invoices }: MonthlyRevenueChartProps) {
  const chartData = useMemo(() => {
    const rows = monthly.map((m) => ({ month: m.label, ym: m.ym, total: m.total, paid: m.paid, remaining: m.remaining }));
    if (invoices) {
      const byYm = new Map(rows.map((r) => [r.ym, r]));
      for (const inv of invoices) {
        if (!inv.issueDateMs) continue;
        // شهر القاهرة زي سلال السيرفر — مش شهر متصفح الأدمن.
        const row = byYm.get(businessYmd(inv.issueDateMs).slice(0, 7));
        if (!row) continue;
        row.total += inv.total;
        row.paid += inv.paidAmount;
        row.remaining += inv.remainingAmount;
      }
    }
    return rows.map((r) => ({
      month: r.month,
      'الإجمالي': r.total,
      'المدفوع': r.paid,
      'المتبقي': r.remaining,
    }));
  }, [monthly, invoices]);

  const totalRevenue = chartData.reduce((sum, item) => sum + item['الإجمالي'], 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>الإيرادات الشهرية</CardTitle>
        <CardDescription>
          تتبع الإيرادات خلال آخر {monthly.length} أشهر - الإجمالي: {totalRevenue.toLocaleString()} ج.م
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
