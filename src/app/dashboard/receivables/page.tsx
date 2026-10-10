'use client';

import { apiFetch } from '@/lib/api-client';
import { receivablesTab } from '@/lib/receivables-policy';
import { businessYmd } from '@/lib/tz';

import React, { useMemo, useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader, Section } from '@/components/ds';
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
    <div className="space-y-6 text-start text-text min-w-0">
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
    <div className="space-y-6 text-start text-text min-w-0">
      <PageHeader title="المستحقات والديون" description="المبالغ المتبقية على العملاء حسب عمر الدين — الرواتب بتتحسب على المحصّل فعلاً مش على ده" actions={
        <Button variant="outline" size="sm" onClick={() => { loadTasks(); loadSettings(); }} disabled={tasksLoading} className="gap-2 shrink-0">
          <RefreshCw className={`h-4 w-4 ${tasksLoading ? 'animate-spin' : ''}`} />
          تحديث
        </Button>
      } />

      <Section title="قفلة المستحقات" className="rounded-xl">
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-end gap-3">
          <label className="flex flex-col sm:flex-row sm:items-center gap-2">إعدام الديون قبل <input aria-label="تاريخ قفلة المستحقات" type="date" value={cutoffDate} onChange={e => setCutoffDate(e.target.value)} className="w-full sm:w-auto border border-border rounded-lg p-2 bg-surface text-text" /></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={monthlyClose} onChange={e => setMonthlyClose(e.target.checked)} /> قفل شهري</label>
          <Button onClick={saveSettings} disabled={savingSettings || !settings}>حفظ</Button>
          {settingsError && <p role="alert" className="text-danger">{settingsError}</p>}
        </div>
      </Section>
      {settings && <div role="tablist" aria-label="المستحقات" className="flex gap-2 overflow-x-auto pb-1 [&>button]:shrink-0">
        {(['current', ...(settings.monthlyClose ? ['overdue'] : []), 'written-off'] as const).map(value => {
          const key = value as typeof tab;
          const total = key === 'written-off' ? settings.frozenTotal : tabRows[key].reduce((sum, row) => sum + row.remaining, 0);
          return <Button key={key} role="tab" aria-selected={tab === key} variant={tab === key ? 'default' : 'outline'} onClick={() => { setTab(key); setBucketFilter('all'); }}>{key === 'current' ? 'الحالية' : key === 'overdue' ? 'متأخرات' : 'معدومة'} — {Math.round(total).toLocaleString()} جنيه</Button>;
        })}
      </div>}
      {tab === 'written-off' && <p className="text-text-muted">للقراءة فقط — الإجمالي المجمّد وقت القفلة: {Math.round(settings?.frozenTotal || 0).toLocaleString()} جنيه</p>}
      {/* ملخص */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 md:gap-4">
        <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
          <CardContent className="p-4">
            <div className="flex items-center gap-2">
              <DollarSign className="h-5 w-5 text-success" />
              <div>
                <p className="text-xs text-text-muted">إجمالي المستحقات</p>
                <p className="text-lg font-bold text-success">{Math.round(tab === 'written-off' ? settings?.frozenTotal || 0 : summary.total).toLocaleString()} جنيه</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
          <CardContent className="p-4">
            <div className="flex items-center gap-2">
              <Users className="h-5 w-5 text-info" />
              <div>
                <p className="text-xs text-text-muted">عدد المهام</p>
                <p className="text-lg font-bold">{summary.count}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        {(['0-30', '31-60', '61-90', '90+'] as Bucket[]).map(b => (
          <Card
            key={b}
            className={`min-w-0 rounded-xl border-border bg-surface text-text shadow-sm ${`cursor-pointer transition-shadow hover:shadow-md rounded-xl border-border bg-surface text-text shadow-sm ${bucketFilter === b ? 'ring-2 ring-primary' : ''}  ${b === '90+' ? 'border-danger/40' : ''} `}`}
            onClick={() => setBucketFilter(prev => (prev === b ? 'all' : b))}
          >
            <CardContent className="p-4">
              <div className="flex items-center gap-2">
                {b === '90+' ? <AlertTriangle className="h-5 w-5 text-danger" /> : <Clock className="h-5 w-5 text-warning" />}
                <div>
                  <p className="text-xs text-text-muted">{BUCKET_LABEL[b]}</p>
                  <p className={`text-lg font-bold ${b === '90+' ? 'text-danger' : 'text-warning'}`}>
                    {Math.round(summary.buckets[b]).toLocaleString()} جنيه
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* الجدول */}
      <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="text-start text-text">
              {bucketFilter === 'all' ? 'كل المستحقات' : BUCKET_LABEL[bucketFilter]} ({filteredRows.length})
            </CardTitle>
            {bucketFilter !== 'all' && (
              <Button variant="outline" size="sm" onClick={() => setBucketFilter('all')}>عرض الكل</Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {filteredRows.length === 0 ? (
            <div className="text-center py-10 text-text-muted">
              <DollarSign className="h-12 w-12 mx-auto mb-3 opacity-50" />
              <p>لا توجد مستحقات في هذه الفئة 🎉</p>
            </div>
          ) : (
            <div className="min-w-0 rounded-xl md:border md:border-border bg-surface md:overflow-x-auto [&>div]:mx-0 [&>div]:px-0">
              <Table className="block md:table w-full text-start text-text [&>tbody>tr>td]:text-start [&>tbody>tr>td]:min-w-0 [&>tbody>tr>td]:break-words [&>tbody>tr>td]:block md:[&>tbody>tr>td]:table-cell [&>tbody>tr>td]:px-2 md:[&>tbody>tr>td]:px-4 [&>tbody>tr>td]:py-2 md:[&>tbody>tr>td]:py-3 [&>tbody>tr>td:last-child]:col-span-2">
                <TableHeader className="hidden md:table-header-group sticky top-0 z-10 bg-surface [&_th]:text-text-muted [&_tr]:border-border">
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
                <TableBody className="block space-y-3 md:table-row-group md:space-y-0 [&>tr]:grid [&>tr]:grid-cols-2 [&>tr]:gap-2 [&>tr]:rounded-xl [&>tr]:border [&>tr]:border-border [&>tr]:p-3 [&>tr:last-child]:border md:[&>tr]:table-row md:[&>tr]:rounded-none md:[&>tr]:border-x-0 md:[&>tr]:border-t-0 md:[&>tr]:p-0">
                  {filteredRows.map(r => (
                    <TableRow key={r.docId} className={r.bucket === '90+' ? 'bg-danger/10' : ''}>
                      <TableCell className="font-medium"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">رقم المهمة</span><div className="min-w-0">{r.taskId}</div></TableCell>
                      <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">العميل</span><div className="min-w-0">{r.clientName}</div></TableCell>
                      <TableCell className="text-center" dir="ltr"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الهاتف</span><div className="min-w-0">{r.clientPhone}</div></TableCell>
                      <TableCell className="text-center"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الإجمالي</span><div className="min-w-0">{Math.round(r.total).toLocaleString()}</div></TableCell>
                      <TableCell className="text-center text-success"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المدفوع</span><div className="min-w-0">{Math.round(r.paid).toLocaleString()}</div></TableCell>
                      <TableCell className="text-center font-bold text-danger"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المتبقي</span><div className="min-w-0">{Math.round(r.remaining).toLocaleString()}</div></TableCell>
                      <TableCell className="text-center"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">العمر</span><div className="min-w-0">{r.ageDays} يوم</div></TableCell>
                      <TableCell className="text-center"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الفئة</span><div className="min-w-0">
                        <span className={`text-xs px-2 py-0.5 rounded ${r.bucket === '90+' ? 'bg-danger/10 text-danger' : r.bucket === '61-90' ? 'bg-warning/10 text-warning' : 'bg-warning/10 text-warning'}`}>
                          {BUCKET_LABEL[r.bucket]}
                        </span>
                      </div></TableCell>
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
