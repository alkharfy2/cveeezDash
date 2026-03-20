'use client';

import { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { AlertTriangle, Search, BarChart3, TrendingDown, Users, Filter } from 'lucide-react';
import { useUser, useFirestore } from '@/firebase';
import { useRouter } from 'next/navigation';
import { getAllRejections, REJECTION_CATEGORIES } from '@/lib/rejection-service';
import { collection, getDocs, query, where } from 'firebase/firestore';
import type { Rejection, RejectionCategory } from '@/lib/types';

export default function RejectionTrackerPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const [rejections, setRejections] = useState<Rejection[]>([]);
  const [designerStats, setDesignerStats] = useState<Record<string, { total: number; byCategory: Record<string, number> }>>({});
  const [designers, setDesigners] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  // التحقق من الصلاحيات
  const hasAccess = user?.role === 'admin' || user?.role === 'team_leader' || user?.role === 'moderator';

  useEffect(() => {
    if (user && !hasAccess) router.push('/dashboard');
  }, [user, hasAccess, router]);

  useEffect(() => {
    if (!hasAccess) return;

    const loadData = async () => {
      try {
        const rejectionsData = await getAllRejections(firestore, 200);
        setRejections(rejectionsData);

        // حساب إحصائيات المصممين
        const stats: Record<string, { total: number; byCategory: Record<string, number> }> = {};
        for (const r of rejectionsData) {
          if (!stats[r.designerId]) {
            stats[r.designerId] = { total: 0, byCategory: {} };
          }
          stats[r.designerId].total++;
          stats[r.designerId].byCategory[r.category] = (stats[r.designerId].byCategory[r.category] || 0) + 1;
        }
        setDesignerStats(stats);

        // جلب أسماء المصممين
        const designerIds = [...new Set(rejectionsData.map((r) => r.designerId))];
        if (designerIds.length > 0) {
          const usersRef = collection(firestore, 'users');
          const batchSize = 10;
          const names: Record<string, string> = {};
          for (let i = 0; i < designerIds.length; i += batchSize) {
            const batch = designerIds.slice(i, i + batchSize);
            const q = query(usersRef, where('uid', 'in', batch));
            const snap = await getDocs(q);
            snap.forEach((doc) => {
              const data = doc.data();
              names[doc.id] = data.name || data.displayName || data.email || doc.id;
            });
          }
          setDesigners(names);
        }
      } catch (error) {
        console.error('Error loading rejection data:', error);
      } finally {
        setLoading(false);
      }
    };

    loadData();
  }, [firestore, hasAccess]);

  // فلترة البيانات
  const filteredRejections = useMemo(() => {
    return rejections.filter((r) => {
      const matchSearch =
        !searchTerm ||
        r.clientName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        r.designerName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        r.reason.toLowerCase().includes(searchTerm.toLowerCase()) ||
        r.taskDisplayId.toLowerCase().includes(searchTerm.toLowerCase());
      const matchCategory = categoryFilter === 'all' || r.category === categoryFilter;
      return matchSearch && matchCategory;
    });
  }, [rejections, searchTerm, categoryFilter]);

  // إحصائيات عامة
  const totalRejections = rejections.length;
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    rejections.forEach((r) => {
      counts[r.category] = (counts[r.category] || 0) + 1;
    });
    return counts;
  }, [rejections]);

  const topCategory = useMemo(() => {
    let max = 0;
    let cat = '';
    Object.entries(categoryCounts).forEach(([k, v]) => {
      if (v > max) {
        max = v;
        cat = k;
      }
    });
    return cat;
  }, [categoryCounts]);

  if (!user || !hasAccess || loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
        <Skeleton className="h-96" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* العنوان */}
      <div>
        <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
          <AlertTriangle className="h-6 w-6 text-red-500" />
          متتبع الرفض
        </h1>
        <p className="text-muted-foreground mt-1">تتبع وتحليل أسباب رفض التاسكات لتقليل نسبة الرفض</p>
      </div>

      {/* بطاقات الإحصائيات */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-red-100 dark:bg-red-900/30">
                <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">إجمالي الرفض</p>
                <p className="text-2xl font-bold">{totalRejections}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-orange-100 dark:bg-orange-900/30">
                <TrendingDown className="h-5 w-5 text-orange-600 dark:text-orange-400" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">أكثر سبب شائع</p>
                <p className="text-lg font-bold">
                  {topCategory ? REJECTION_CATEGORIES[topCategory as RejectionCategory]?.label || topCategory : '—'}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-blue-100 dark:bg-blue-900/30">
                <Users className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">مصممين متأثرين</p>
                <p className="text-2xl font-bold">{Object.keys(designerStats).length}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-xl bg-purple-100 dark:bg-purple-900/30">
                <BarChart3 className="h-5 w-5 text-purple-600 dark:text-purple-400" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">فئات الرفض</p>
                <p className="text-2xl font-bold">{Object.keys(categoryCounts).length}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* توزيع الرفض حسب الفئة */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">توزيع أسباب الرفض</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {Object.entries(REJECTION_CATEGORIES).map(([key, { label, icon }]) => (
              <div
                key={key}
                className="p-3 rounded-lg border bg-slate-50 dark:bg-slate-900 text-center space-y-1"
              >
                <span className="text-2xl">{icon}</span>
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="text-lg font-bold">{categoryCounts[key] || 0}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* إحصائيات المصممين */}
      {Object.keys(designerStats).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">الرفض حسب المصمم</CardTitle>
            <CardDescription>عدد مرات الرفض لكل مصمم مع التوزيع حسب الفئة</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {Object.entries(designerStats)
                .sort(([, a], [, b]) => b.total - a.total)
                .map(([designerId, stats]) => (
                  <div
                    key={designerId}
                    className="flex items-center justify-between p-3 rounded-lg border bg-slate-50 dark:bg-slate-900 flex-wrap gap-2"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center text-red-600 dark:text-red-400 font-bold text-sm">
                        {stats.total}
                      </div>
                      <span className="font-medium text-sm">
                        {designers[designerId] || designerId.slice(0, 8)}
                      </span>
                    </div>
                    <div className="flex gap-1 flex-wrap">
                      {Object.entries(stats.byCategory).map(([cat, count]) => (
                        <Badge key={cat} variant="outline" className="text-xs">
                          {REJECTION_CATEGORIES[cat as RejectionCategory]?.icon}{' '}
                          {REJECTION_CATEGORIES[cat as RejectionCategory]?.label}: {count}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* جدول سجل الرفض */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">سجل الرفض التفصيلي</CardTitle>
          <div className="flex flex-col sm:flex-row gap-3 mt-3">
            <div className="relative flex-1">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="بحث بالاسم أو رقم التاسك أو السبب..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pr-10"
              />
            </div>
            <Select value={categoryFilter} onValueChange={setCategoryFilter}>
              <SelectTrigger className="w-full sm:w-48">
                <Filter className="h-4 w-4 ml-2" />
                <SelectValue placeholder="جميع الفئات" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">جميع الفئات</SelectItem>
                {Object.entries(REJECTION_CATEGORIES).map(([key, { label, icon }]) => (
                  <SelectItem key={key} value={key}>
                    {icon} {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {filteredRejections.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              {searchTerm || categoryFilter !== 'all'
                ? 'لا توجد نتائج مطابقة للبحث'
                : 'لا توجد حالات رفض مسجلة'}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredRejections.map((r) => {
                const catInfo = REJECTION_CATEGORIES[r.category] || { label: r.category, icon: '📝' };
                const date = r.createdAt?.toDate
                  ? r.createdAt.toDate().toLocaleDateString('ar-EG', {
                      year: 'numeric',
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : '';

                return (
                  <div
                    key={r.id}
                    className="p-4 rounded-lg border bg-white dark:bg-slate-900 hover:shadow-md transition-shadow cursor-pointer"
                    onClick={() => router.push(`/dashboard/tasks/${r.taskId}`)}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold">{r.clientName}</span>
                          <Badge variant="outline" className="text-xs">
                            #{r.taskDisplayId.slice(-8)}
                          </Badge>
                          <Badge
                            variant={r.newStatus === 'rejected' ? 'destructive' : 'outline'}
                            className="text-xs"
                          >
                            {r.newStatus === 'rejected' ? 'مرفوض' : 'تعديل'}
                          </Badge>
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {catInfo.icon} {catInfo.label} — {r.reason}
                        </p>
                      </div>
                      <div className="text-xs text-muted-foreground text-start sm:text-end space-y-1">
                        <p>المصمم: {r.designerName}</p>
                        <p>بواسطة: {r.rejectedByName}</p>
                        <p>{date}</p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
