'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useFirestore } from '@/firebase';
import { collection, query, where, getDocs, doc, updateDoc, Timestamp } from 'firebase/firestore';
import { useToast } from '@/hooks/use-toast';
import { Loader2, Save, Users, TrendingUp, Shield, AlertTriangle } from 'lucide-react';
import type { User } from '@/lib/types';
import { filterActiveUsers } from '@/lib/users';
import { businessStartOfDayMs } from '@/lib/tz';

interface DesignerRow {
  docId: string;
  uid: string;
  name: string;
  email: string;
  isTrainee: boolean;
  maxDailyTasks: number;
  priorityWeight: number;
  serviceExpertise: string[];
  // live stats
  activeTasks: number;
  todayTasks: number;
  // dirty tracking
  originalMaxDaily: number;
  originalPriority: number;
}

export default function DesignerCapacityPage() {
  const firestore = useFirestore();
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [designers, setDesigners] = useState<DesignerRow[]>([]);

  const loadData = useCallback(async () => {
    if (!firestore) return;

    try {
      // Fetch designers — الفلترة client-side بـ filterActiveUsers: شرط
      // where('isActive','==',true) كان بيخفي مصمم مستنده ناقص الحقل أصلاً
      // (الفخ الموثّق في src/lib/users.ts) — بيظهر في dropdown الإسناد ويتشال
      // من جدول السعة، فمفيش حد يومي ولا وزن أولوية بيتحسب له.
      const designersQuery = query(
        collection(firestore, 'users'),
        where('role', '==', 'designer'),
      );
      const designersSnap = await getDocs(designersQuery);
      const designerDocs = filterActiveUsers(designersSnap.docs.map((d) => ({ id: d.id, ...d.data() })) as any[]);

      // Fetch active tasks
      const activeTasksQuery = query(
        collection(firestore, 'tasks'),
        where('status', 'in', ['new', 'in_progress', 'submitted', 'to_review', 'revision']),
      );
      const activeTasksSnap = await getDocs(activeTasksQuery);
      const activeTasks = activeTasksSnap.docs.map((d) => d.data());

      // مهام النهارده كلها (بأي حالة) — عدّاد «اليوم» كان بيتحسب من المهام المفتوحة بس،
      // فمصمم خلّص 5 مهام النهارده كان بيقرا 0/5 وياخد السادسة والسابعة في نفس اليوم.
      const todayStartMs = businessStartOfDayMs();
      const todayTasksQuery = query(
        collection(firestore, 'tasks'),
        where('createdAt', '>=', Timestamp.fromMillis(todayStartMs)),
      );
      const todayTasksSnap = await getDocs(todayTasksQuery).catch(() => ({ docs: [] as any[] }));
      const todayAllTasks = todayTasksSnap.docs.map((d: any) => d.data());

      // Today start — بتوقيت القاهرة مش توقيت متصفّح المدير
      const todayStart = new Date(todayStartMs);

      const rows: DesignerRow[] = designerDocs.map((d) => {
        const uid = d.uid;
        const isTrainee = d.isTrainee === true;
        const maxDailyTasks = d.maxDailyTasks ?? (isTrainee ? 3 : 5);
        const priorityWeight = d.priorityWeight ?? 0;

        const activeCt = activeTasks.filter((t) => t.designerId === uid).length;
        // من مهام النهارده بكل الحالات (ما عدا الملغي): الحد اليومي = اللي اتاخد
        // النهارده، مش اللي لسه مفتوح منه.
        const todayCt = todayAllTasks.filter((t) => {
          if (t.designerId !== uid) return false;
          if (t.status === 'cancelled') return false;
          const created = t.createdAt;
          if (!created) return false;
          const dt = created.toDate ? created.toDate() : new Date(created);
          return dt >= todayStart;
        }).length;

        return {
          docId: d.id,
          uid,
          name: d.name || d.email || uid,
          email: d.email || '',
          isTrainee,
          maxDailyTasks,
          priorityWeight,
          serviceExpertise: d.serviceExpertise || [],
          activeTasks: activeCt,
          todayTasks: todayCt,
          originalMaxDaily: maxDailyTasks,
          originalPriority: priorityWeight,
        };
      });

      // Sort by priority desc, then name
      rows.sort((a, b) => b.priorityWeight - a.priorityWeight || a.name.localeCompare(b.name, 'ar'));
      setDesigners(rows);
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: error.message,
      });
    } finally {
      setLoading(false);
    }
  }, [firestore, toast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const updateDesigner = (uid: string, field: 'maxDailyTasks' | 'priorityWeight', value: number) => {
    setDesigners((prev) =>
      prev.map((d) => (d.uid === uid ? { ...d, [field]: value } : d)),
    );
  };

  const hasChanges = designers.some(
    (d) => d.maxDailyTasks !== d.originalMaxDaily || d.priorityWeight !== d.originalPriority,
  );

  const changedDesigners = designers.filter(
    (d) => d.maxDailyTasks !== d.originalMaxDaily || d.priorityWeight !== d.originalPriority,
  );

  const handleSave = async () => {
    if (!firestore || changedDesigners.length === 0) return;

    setSaving(true);
    try {
      const promises = changedDesigners.map((d) =>
        updateDoc(doc(firestore, 'users', d.docId), {
          maxDailyTasks: d.maxDailyTasks,
          priorityWeight: d.priorityWeight,
        }),
      );
      await Promise.all(promises);

      // Update originals
      setDesigners((prev) =>
        prev.map((d) => ({
          ...d,
          originalMaxDaily: d.maxDailyTasks,
          originalPriority: d.priorityWeight,
        })),
      );

      toast({
        title: 'تم الحفظ',
        description: `تم تحديث ${changedDesigners.length} مصمم بنجاح`,
      });
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل الحفظ',
        description: error.message,
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold flex items-center gap-2">
            <Users className="h-7 w-7" />
            سعة المصممين والأولوية
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            تحكم في عدد التاسكات اليومية ووزن الأولوية لكل مصمم — الأولوية الأعلى يحصل على التاسكات أولاً
          </p>
        </div>
        {hasChanges && (
          <Button onClick={handleSave} disabled={saving} className="min-h-[44px] gap-2">
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            حفظ التغييرات ({changedDesigners.length})
          </Button>
        )}
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold">{designers.length}</div>
            <div className="text-xs text-muted-foreground">إجمالي المصممين</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold">
              {designers.reduce((s, d) => s + d.activeTasks, 0)}
            </div>
            <div className="text-xs text-muted-foreground">تاسكات نشطة</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold">
              {designers.reduce((s, d) => s + d.maxDailyTasks, 0)}
            </div>
            <div className="text-xs text-muted-foreground">إجمالي السعة اليومية</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold">
              {designers.filter((d) => d.todayTasks >= d.maxDailyTasks).length}
            </div>
            <div className="text-xs text-muted-foreground">وصلوا الحد اليومي</div>
          </CardContent>
        </Card>
      </div>

      {/* Designer Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">المصممين</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-right py-3 px-2 font-medium">المصمم</th>
                  <th className="text-center py-3 px-2 font-medium">الحالة</th>
                  <th className="text-center py-3 px-2 font-medium">نشطة</th>
                  <th className="text-center py-3 px-2 font-medium">اليوم</th>
                  <th className="text-center py-3 px-2 font-medium min-w-[120px]">الحد اليومي</th>
                  <th className="text-center py-3 px-2 font-medium min-w-[140px]">
                    <span className="flex items-center justify-center gap-1">
                      <TrendingUp className="h-3.5 w-3.5" />
                      وزن الأولوية
                    </span>
                  </th>
                  <th className="text-center py-3 px-2 font-medium">التخصصات</th>
                </tr>
              </thead>
              <tbody>
                {designers.map((d) => {
                  const isChanged =
                    d.maxDailyTasks !== d.originalMaxDaily ||
                    d.priorityWeight !== d.originalPriority;
                  const atLimit = d.todayTasks >= d.maxDailyTasks;

                  return (
                    <tr
                      key={d.uid}
                      className={`border-b transition-colors ${
                        isChanged ? 'bg-yellow-50 dark:bg-yellow-950/20' : ''
                      } ${atLimit ? 'opacity-60' : ''}`}
                    >
                      {/* Name */}
                      <td className="py-3 px-2">
                        <div className="flex flex-col">
                          <span className="font-medium">{d.name}</span>
                          <span className="text-xs text-muted-foreground">{d.email}</span>
                        </div>
                      </td>

                      {/* Status */}
                      <td className="py-3 px-2 text-center">
                        {d.isTrainee ? (
                          <Badge variant="outline" className="text-xs">متدرب</Badge>
                        ) : (
                          <Badge variant="secondary" className="text-xs">محترف</Badge>
                        )}
                      </td>

                      {/* Active tasks */}
                      <td className="py-3 px-2 text-center">
                        <span className={`font-mono font-bold ${d.activeTasks > 5 ? 'text-red-500' : ''}`}>
                          {d.activeTasks}
                        </span>
                      </td>

                      {/* Today tasks */}
                      <td className="py-3 px-2 text-center">
                        <span className={`font-mono ${atLimit ? 'text-red-500 font-bold' : ''}`}>
                          {d.todayTasks}/{d.maxDailyTasks}
                        </span>
                        {atLimit && (
                          <AlertTriangle className="inline h-3.5 w-3.5 text-red-500 mr-1" />
                        )}
                      </td>

                      {/* Max daily */}
                      <td className="py-3 px-2">
                        <Input
                          type="number"
                          min={1}
                          max={100}
                          value={d.maxDailyTasks}
                          onChange={(e) =>
                            updateDesigner(d.uid, 'maxDailyTasks', Math.min(100, Math.max(1, parseInt(e.target.value) || 1)))
                          }
                          className="w-20 mx-auto text-center h-9"
                        />
                      </td>

                      {/* Priority Weight */}
                      <td className="py-3 px-2">
                        <div className="flex items-center gap-2 justify-center">
                          <Input
                            type="number"
                            min={0}
                            max={100}
                            value={d.priorityWeight}
                            onChange={(e) =>
                              updateDesigner(d.uid, 'priorityWeight', Math.min(100, Math.max(0, parseInt(e.target.value) || 0)))
                            }
                            className="w-20 text-center h-9"
                          />
                          <div className="w-16 h-2 rounded-full bg-muted overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all"
                              style={{
                                width: `${d.priorityWeight}%`,
                                backgroundColor:
                                  d.priorityWeight >= 70
                                    ? '#22c55e'
                                    : d.priorityWeight >= 40
                                    ? '#eab308'
                                    : d.priorityWeight > 0
                                    ? '#f97316'
                                    : '#94a3b8',
                              }}
                            />
                          </div>
                        </div>
                      </td>

                      {/* Expertise */}
                      <td className="py-3 px-2">
                        <div className="flex flex-wrap gap-1 justify-center">
                          {d.serviceExpertise.length > 0 ? (
                            d.serviceExpertise.map((s, i) => (
                              <Badge key={i} variant="outline" className="text-[10px] px-1.5 py-0">
                                {s.replace('سيرة ذاتية ', '').replace('(', '').replace(')', '')}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {designers.length === 0 && (
            <div className="text-center py-8 text-muted-foreground">
              لا يوجد مصممين نشطين
            </div>
          )}
        </CardContent>
      </Card>

      {/* Quick Presets */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Shield className="h-5 w-5" />
            إعدادات سريعة
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setDesigners((prev) =>
                  prev.map((d) => ({ ...d, priorityWeight: 50 })),
                );
              }}
            >
              توزيع متساوي (50 للكل)
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setDesigners((prev) =>
                  prev.map((d) => ({ ...d, priorityWeight: 0 })),
                );
              }}
            >
              إزالة جميع الأولويات
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setDesigners((prev) =>
                  prev.map((d) => ({
                    ...d,
                    maxDailyTasks: d.isTrainee ? 3 : 5,
                  })),
                );
              }}
            >
              إعادة الحد اليومي للافتراضي
            </Button>
          </div>
          <p className="text-xs text-muted-foreground mt-3">
            💡 وزن الأولوية يُضاف مباشرة لدرجة المصمم في خوارزمية التوزيع الذكي.
            مثلاً: مصمم بأولوية 80 سيحصل على +80 نقطة إضافية، مما يجعله يُقترح أولاً.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
