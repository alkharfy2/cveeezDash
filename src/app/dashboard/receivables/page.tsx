'use client';

import { apiFetch } from '@/lib/api-client';
import { receivablesTab } from '@/lib/receivables-policy';
import { businessYmd } from '@/lib/tz';

import React, { useMemo, useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, where, getDocs } from 'firebase/firestore';
import type { Task } from '@/lib/types';
import { toDate } from '@/lib/date-utils';
import { AlertTriangle, DollarSign, Clock, Users, RefreshCw } from 'lucide-react';

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" />
        <Skeleton className="h-28" /><Skeleton className="h-28" />
      </div>
      <Skeleton className="h-96" />
    </div>
  );
}

type Bucket = '0-30' | '31-60' | '61-90' | '90+';

interface ReceivableRow {
  taskId: string;
  docId: string;
  clientName: string;
  clientPhone: string;
  total: number;
  paid: number;
  remaining: number;
  ageDays: number;
  bucket: Bucket;
  dateMs: number;
}

const BUCKET_LABEL: Record<Bucket, string> = {
  '0-30': '0–30 يوم',
  '31-60': '31–60 يوم',
  '61-90': '61–90 يوم',
  '90+': '+90 يوم',
};

export default function ReceivablesPage() {
  const { user, loading: userLoading } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const [bucketFilter, setBucketFilter] = useState<Bucket | 'all'>('all');

  const [settings, setSettings] = useState<{ writeOffBefore: string; monthlyClose: boolean; frozenTotal: number } | null>(null);
  const [cutoffDate, setCutoffDate] = useState('2026-10-08');
  const [monthlyClose, setMonthlyClose] = useState(true);
  const [tab, setTab] = useState<'current' | 'overdue' | 'written-off'>('current');
  const [settingsError, setSettingsError] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const hasAccess = user?.role === 'admin';

  // المهام اللي لسه عليها مبلغ متبقي (غير المدفوعة بالكامل).
  // قراءة لقطة واحدة (مش listener حي) — المستحقات مش بتحتاج تحديث لحظي، فبنوفّر قراءات.
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [tasksLoading, setTasksLoading] = useState(true);

  const loadTasks = useCallback(async () => {
    if (!firestore || !hasAccess) { setTasksLoading(false); return; }
    setTasksLoading(true);
    try {
      const snap = await getDocs(query(
        collection(firestore, 'tasks'),
        where('paymentStatus', 'in', ['unpaid', 'partial'])
      ));
      setTasks(snap.docs.map(d => ({ id: d.id, ...d.data() } as Task)));
    } catch (e) {
      console.error('Error loading receivables:', e);
      setTasks([]);
    } finally {
      setTasksLoading(false);
    }
  }, [firestore, hasAccess]);

  useEffect(() => { loadTasks(); }, [loadTasks]);
  const loadSettings = useCallback(async () => {
    if (!hasAccess) return;
    setSettingsError('');
    await apiFetch('/api/finance/receivables-settings').then(async res => {
      if (!res.ok) throw new Error('تعذّر تحميل إعدادات المستحقات');
      const data = await res.json();
      setSettings(data); setCutoffDate(businessYmd(Date.parse(data.writeOffBefore))); setMonthlyClose(data.monthlyClose);
    }).catch(e => setSettingsError(e.message));
  }, [hasAccess]);
  useEffect(() => { loadSettings(); }, [loadSettings]);
  const saveSettings = async () => {
    setSavingSettings(true); setSettingsError('');
    try {
      const res = await apiFetch('/api/finance/receivables-settings', { method: 'PUT', body: JSON.stringify({ writeOffBefore: cutoffDate, monthlyClose }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل الحفظ');
      setSettings(data);
      if (!data.monthlyClose && tab === 'overdue') setTab('current');
    } catch (e) { setSettingsError(e instanceof Error ? e.message : 'فشل الحفظ'); }
    finally { setSavingSettings(false); }
  };

  const allRows = useMemo<ReceivableRow[]>(() => {
    if (!tasks) return [];
    const now = new Date();
    return tasks
      // مهمة ملغية مش دين نطارده: الشغل وقف والفلوس رجعت (قرار المالك). الاستعلام بيجيب
      // paymentStatus in [unpaid, partial] والإلغاء ما بيغيّرش الحقل ده، فمن غير الفلتر
      // كانت بتظهر هنا كمستحق متأخر — بينما صفحة التقارير بتستبعدها من المستحقات أصلاً،
      // فالصفحتين كانوا بيقولوا رقمين مختلفين لنفس «إجمالي المستحقات».
      .filter(t => t.status !== 'cancelled')
      .map(t => {
        const total = t.financialTotal || 0;
        const paid = t.financialPaid || 0;
        const remaining = t.financialRemaining != null ? t.financialRemaining : Math.max(0, total - paid);
        const dateSrc = t.taskDate || t.createdAt;
        const ageDays = dateSrc ? Math.max(0, Math.floor((now.getTime() - toDate(dateSrc).getTime()) / 86400000)) : 0;
        const bucket: Bucket = ageDays > 90 ? '90+' : ageDays > 60 ? '61-90' : ageDays > 30 ? '31-60' : '0-30';
        return {
          taskId: t.taskId || t.id,
          docId: t.id,
          clientName: t.clientName || '-',
          clientPhone: t.clientPhone || '-',
          total,
          paid,
          remaining,
          ageDays,
          bucket,
          dateMs: dateSrc ? toDate(dateSrc).getTime() : NaN,
        };
      })
      .filter(r => r.remaining > 0)
      .sort((a, b) => b.ageDays - a.ageDays);
  }, [tasks]);

  const tabRows = useMemo(() => {
    if (!settings) return { current: [], overdue: [], 'written-off': [] };
    const cutoff = Date.parse(settings.writeOffBefore);

    return {
      current: allRows.filter(r => receivablesTab(r.dateMs, cutoff, settings.monthlyClose) === 'current'),
      overdue: allRows.filter(r => receivablesTab(r.dateMs, cutoff, settings.monthlyClose) === 'overdue'),
      'written-off': allRows.filter(r => receivablesTab(r.dateMs, cutoff, settings.monthlyClose) === 'written-off'),
    };
  }, [allRows, settings]);
  const rows = tabRows[tab];
  const summary = useMemo(() => {
    const acc = {
      total: 0,
      count: rows.length,
      buckets: { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 } as Record<Bucket, number>,
    };
    rows.forEach(r => {
      acc.total += r.remaining;
      acc.buckets[r.bucket] += r.remaining;
    });
    return acc;
  }, [rows]);

  const filteredRows = useMemo(
    () => (bucketFilter === 'all' ? rows : rows.filter(r => r.bucket === bucketFilter)),
    [rows, bucketFilter]
  );

  useEffect(() => {
    if (!userLoading && user && !hasAccess) {
      router.push('/dashboard');
    }
  }, [userLoading, user, hasAccess, router]);

  if (userLoading || tasksLoading || (hasAccess && !settings && !settingsError)) return <PageSkeleton />;
  if (!user || !hasAccess) return <PageSkeleton />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold">المستحقات والديون</h1>
          <p className="text-muted-foreground">المبالغ المتبقية على العملاء حسب عمر الدين — الرواتب بتتحسب على المحصّل فعلاً مش على ده</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => { loadTasks(); loadSettings(); }} disabled={tasksLoading} className="gap-2 shrink-0">
          <RefreshCw className={`h-4 w-4 ${tasksLoading ? 'animate-spin' : ''}`} />
          تحديث
        </Button>
      </div>

      <Card><CardHeader><CardTitle>قفلة المستحقات</CardTitle></CardHeader><CardContent className="space-y-3">
        <label className="flex items-center gap-2">إعدام الديون قبل <input aria-label="تاريخ قفلة المستحقات" type="date" value={cutoffDate} onChange={e => setCutoffDate(e.target.value)} className="border rounded p-2 bg-background" /></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={monthlyClose} onChange={e => setMonthlyClose(e.target.checked)} /> قفل شهري</label>
        <Button onClick={saveSettings} disabled={savingSettings || !settings}>حفظ</Button>
        {settingsError && <p role="alert" className="text-destructive">{settingsError}</p>}
      </CardContent></Card>
      {settings && <div role="tablist" aria-label="المستحقات" className="flex gap-2 flex-wrap">
        {(['current', ...(settings.monthlyClose ? ['overdue'] : []), 'written-off'] as const).map(value => {
          const key = value as typeof tab;
          const total = key === 'written-off' ? settings.frozenTotal : tabRows[key].reduce((sum, row) => sum + row.remaining, 0);
          return <Button key={key} role="tab" aria-selected={tab === key} variant={tab === key ? 'default' : 'outline'} onClick={() => { setTab(key); setBucketFilter('all'); }}>{key === 'current' ? 'الحالية' : key === 'overdue' ? 'متأخرات' : 'معدومة'} — {Math.round(total).toLocaleString()} جنيه</Button>;
        })}
      </div>}
      {tab === 'written-off' && <p className="text-muted-foreground">للقراءة فقط — الإجمالي المجمّد وقت القفلة: {Math.round(settings?.frozenTotal || 0).toLocaleString()} جنيه</p>}
      {/* ملخص */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2">
              <DollarSign className="h-5 w-5 text-emerald-600" />
              <div>
                <p className="text-xs text-muted-foreground">إجمالي المستحقات</p>
                <p className="text-lg font-bold text-emerald-700">{Math.round(tab === 'written-off' ? settings?.frozenTotal || 0 : summary.total).toLocaleString()} جنيه</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2">
              <Users className="h-5 w-5 text-blue-600" />
              <div>
                <p className="text-xs text-muted-foreground">عدد المهام</p>
                <p className="text-lg font-bold">{summary.count}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        {(['0-30', '31-60', '61-90', '90+'] as Bucket[]).map(b => (
          <Card
            key={b}
            className={`cursor-pointer transition-shadow hover:shadow-md ${bucketFilter === b ? 'ring-2 ring-primary' : ''} ${b === '90+' ? 'border-red-300 dark:border-red-800' : ''}`}
            onClick={() => setBucketFilter(prev => (prev === b ? 'all' : b))}
          >
            <CardContent className="p-4">
              <div className="flex items-center gap-2">
                {b === '90+' ? <AlertTriangle className="h-5 w-5 text-red-600" /> : <Clock className="h-5 w-5 text-amber-600" />}
                <div>
                  <p className="text-xs text-muted-foreground">{BUCKET_LABEL[b]}</p>
                  <p className={`text-lg font-bold ${b === '90+' ? 'text-red-600' : 'text-amber-700'}`}>
                    {Math.round(summary.buckets[b]).toLocaleString()} جنيه
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* الجدول */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>
              {bucketFilter === 'all' ? 'كل المستحقات' : BUCKET_LABEL[bucketFilter]} ({filteredRows.length})
            </CardTitle>
            {bucketFilter !== 'all' && (
              <Button variant="outline" size="sm" onClick={() => setBucketFilter('all')}>عرض الكل</Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {filteredRows.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground">
              <DollarSign className="h-12 w-12 mx-auto mb-3 opacity-50" />
              <p>لا توجد مستحقات في هذه الفئة 🎉</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>رقم المهمة</TableHead>
                    <TableHead>العميل</TableHead>
                    <TableHead className="text-center">الهاتف</TableHead>
                    <TableHead className="text-center">الإجمالي</TableHead>
                    <TableHead className="text-center">المدفوع</TableHead>
                    <TableHead className="text-center">المتبقي</TableHead>
                    <TableHead className="text-center">العمر</TableHead>
                    <TableHead className="text-center">الفئة</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredRows.map(r => (
                    <TableRow key={r.docId} className={r.bucket === '90+' ? 'bg-red-50/60 dark:bg-red-950/20' : ''}>
                      <TableCell className="font-medium">{r.taskId}</TableCell>
                      <TableCell>{r.clientName}</TableCell>
                      <TableCell className="text-center" dir="ltr">{r.clientPhone}</TableCell>
                      <TableCell className="text-center">{Math.round(r.total).toLocaleString()}</TableCell>
                      <TableCell className="text-center text-emerald-600">{Math.round(r.paid).toLocaleString()}</TableCell>
                      <TableCell className="text-center font-bold text-red-600">{Math.round(r.remaining).toLocaleString()}</TableCell>
                      <TableCell className="text-center">{r.ageDays} يوم</TableCell>
                      <TableCell className="text-center">
                        <span className={`text-xs px-2 py-0.5 rounded ${r.bucket === '90+' ? 'bg-red-100 text-red-700' : r.bucket === '61-90' ? 'bg-orange-100 text-orange-700' : 'bg-amber-100 text-amber-700'}`}>
                          {BUCKET_LABEL[r.bucket]}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
