'use client';

import { useEffect, useMemo, useState } from 'react';
import { collection, query, where } from 'firebase/firestore';
import { useUser, useFirestore } from '@/firebase';
import { useCollection } from '@/firebase/firestore/use-collection';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Progress } from '@/components/ui/progress';
import {
  Activity, CheckCircle, Clock, AlertTriangle, Timer, CalendarCheck, TrendingUp, ThumbsDown,
} from 'lucide-react';
import { toDate } from '@/lib/date-utils';
import { getRejectionsByDesigner, calculateDesignerRejectionStats, REJECTION_CATEGORIES } from '@/lib/rejection-service';
import type { Task, Rejection } from '@/lib/types';

function Stat({ icon: Icon, label, value, tone = 'default' }: { icon: any; label: string; value: string | number; tone?: 'default' | 'good' | 'warn' | 'bad' }) {
  const toneClass = {
    default: 'text-foreground',
    good: 'text-emerald-600 dark:text-emerald-400',
    warn: 'text-amber-600 dark:text-amber-400',
    bad: 'text-red-600 dark:text-red-400',
  }[tone];
  return (
    <Card>
      <CardContent className="pt-5">
        <div className="flex items-center gap-3">
          <Icon className={`h-5 w-5 ${toneClass}`} />
          <div>
            <p className={`text-2xl font-bold ${toneClass}`}>{value}</p>
            <p className="text-xs text-muted-foreground">{label}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export default function MyPerformancePage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const [rejections, setRejections] = useState<Rejection[]>([]);

  const tasksQuery = useMemo(() => {
    if (!firestore || !user) return null;
    return query(collection(firestore, 'tasks'), where('designerId', '==', user.uid));
  }, [firestore, user?.uid]);

  const { data: tasks, loading } = useCollection<Task>(tasksQuery);

  useEffect(() => {
    if (!firestore || !user) return;
    getRejectionsByDesigner(firestore, user.uid).then(setRejections).catch(() => setRejections([]));
  }, [firestore, user?.uid]);

  const stats = useMemo(() => {
    const list = tasks || [];
    const now = Date.now();
    const weekAgo = now - 7 * 24 * 3600 * 1000;
    const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);

    const done = list.filter((t) => t.status === 'done');
    const inProgress = list.filter((t) => t.status === 'in_progress').length;
    const overdue = list.filter((t) => !['done', 'cancelled'].includes(t.status) && toDate(t.dueDate).getTime() < now).length;
    const weekDone = done.filter((t) => t.completedAt && toDate(t.completedAt).getTime() >= weekAgo).length;
    const monthDone = done.filter((t) => t.completedAt && toDate(t.completedAt).getTime() >= monthStart.getTime()).length;

    let onTime = 0;
    let measurable = 0; // مهام ليها completedAt + dueDate — هي بس اللي ينفع نحكم عليها
    let totalHours = 0;
    let hoursCount = 0;
    for (const t of done) {
      if (t.completedAt && t.dueDate) {
        measurable++;
        if (toDate(t.completedAt).getTime() <= toDate(t.dueDate).getTime()) onTime++;
      }
      if (t.completedAt && t.createdAt) {
        const h = (toDate(t.completedAt).getTime() - toDate(t.createdAt).getTime()) / 3600000;
        if (h >= 0) { totalHours += h; hoursCount++; }
      }
    }
    // المقام = المهام القابلة للقياس، مش كل المكتمل: مهمة قديمة من غير تاريخ تسليم كانت
    // بتتحسب «متأخرة» ضمنياً — مصمم سلّم 6/6 في معادهم ومعاه 4 مهام بلا تاريخ كان بيشوف 60%.
    const onTimeRate = measurable > 0 ? Math.round((onTime / measurable) * 100) : 0;
    const avgHours = hoursCount > 0 ? Math.round(totalHours / hoursCount) : 0;

    return {
      total: list.length,
      doneCount: done.length,
      inProgress,
      overdue,
      weekDone,
      monthDone,
      onTimeRate,
      avgHours,
    };
  }, [tasks]);

  const rejStats = useMemo(() => calculateDesignerRejectionStats(rejections), [rejections]);

  if (loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24" />)}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-headline font-bold flex items-center gap-2">
          <Activity className="h-6 w-6" /> أدائي
        </h1>
        <p className="text-muted-foreground">نظرة على إنتاجيتك وجودتك ومواعيد تسليمك</p>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Stat icon={CheckCircle} label="مكتملة (الكل)" value={stats.doneCount} tone="good" />
        <Stat icon={Clock} label="قيد التنفيذ" value={stats.inProgress} />
        <Stat icon={AlertTriangle} label="متأخرة" value={stats.overdue} tone={stats.overdue > 0 ? 'bad' : 'default'} />
        <Stat icon={CalendarCheck} label="مكتملة هذا الأسبوع" value={stats.weekDone} />
        <Stat icon={TrendingUp} label="مكتملة هذا الشهر" value={stats.monthDone} />
        <Stat icon={Timer} label="متوسط وقت التسليم (ساعة)" value={stats.avgHours} />
        <Stat icon={CheckCircle} label="التسليم في الوقت" value={`${stats.onTimeRate}%`} tone={stats.onTimeRate >= 80 ? 'good' : stats.onTimeRate >= 50 ? 'warn' : 'bad'} />
        <Stat icon={ThumbsDown} label="مرات الرفض" value={rejStats.total} tone={rejStats.total > 0 ? 'warn' : 'good'} />
      </div>

      {/* On-time progress */}
      <Card>
        <CardHeader><CardTitle className="text-base">معدل التسليم في الوقت</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <Progress value={stats.onTimeRate} />
          <p className="text-sm text-muted-foreground">{stats.onTimeRate}% من مهامك المكتملة سُلِّمت قبل الموعد</p>
        </CardContent>
      </Card>

      {/* Rejection learning loop */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <ThumbsDown className="h-4 w-4" /> أكثر أسباب الرفض تكراراً
          </CardTitle>
        </CardHeader>
        <CardContent>
          {rejStats.total === 0 ? (
            <p className="text-sm text-emerald-600 dark:text-emerald-400">لا توجد حالات رفض — عمل ممتاز! 🎉</p>
          ) : (
            <div className="space-y-2">
              {Object.entries(rejStats.byCategory)
                .sort(([, a], [, b]) => b - a)
                .map(([cat, count]) => {
                  const meta = REJECTION_CATEGORIES[cat as keyof typeof REJECTION_CATEGORIES];
                  const pct = Math.round((count / rejStats.total) * 100);
                  return (
                    <div key={cat} className="flex items-center gap-3">
                      <span className="text-sm w-40 shrink-0">{meta?.icon} {meta?.label || cat}</span>
                      <Progress value={pct} className="flex-1" />
                      <span className="text-xs text-muted-foreground w-10 text-left">{count}</span>
                    </div>
                  );
                })}
              {rejStats.topCategory && (
                <p className="text-xs text-muted-foreground pt-2">
                  💡 ركّز على تفادي: {REJECTION_CATEGORIES[rejStats.topCategory.category]?.label}
                </p>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
