'use client';

import { useState, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { PageHeader, StatCard, FilterBar, EmptyState, MoneyText, fmtNumber } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, where } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import {
  Search,
  Filter,
  Calendar,
  Phone,
  Mail,
  Briefcase,
  Grid3x3,
  List,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Task } from '@/lib/types';
import { DeadlineBadge } from '@/components/tasks/deadline-badge';
import { CompletenessBadge } from '@/components/clients/completeness-ring';
import { getDeadlineUrgency, effectiveDueMs } from '@/lib/sla';
import Link from 'next/link';

// دالة للحصول على لون الحالة
const getStatusColor = (status: string) => {
  const colors: Record<string, string> = {
    new: 'bg-info/10 text-info border-info/20',
    in_progress: 'bg-warning/10 text-warning border-warning/20',
    submitted: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20',
    to_review: 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/20',
    done: 'bg-success/10 text-success border-success/20',
    cancelled: 'bg-surface text-text-muted border-border',
    // كانوا ناقصين: المصمم كان بيشوف شارة رمادية مكتوب فيها «rejected» بالإنجليزي
    revision: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
    rejected: 'bg-danger/10 text-danger border-danger/20',
  };
  return colors[status] || 'bg-surface text-text-muted border-border';
};

// دالة للحصول على نص الحالة بالعربية
const getStatusText = (status: string) => {
  const texts: Record<string, string> = {
    new: 'جديد',
    in_progress: 'قيد التنفيذ',
    submitted: 'تم التسليم',
    to_review: 'قيد المراجعة',
    done: 'مكتمل',
    cancelled: 'ملغي',
    revision: 'مطلوب تعديل',
    rejected: 'مرفوض',
  };
  return texts[status] || status;
};

// دالة لتنسيق التاريخ
const formatDate = (date: any) => {
  if (!date) return 'غير محدد';
  const d = date.toDate ? date.toDate() : new Date(date);
  return d.toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

export default function MyTasksPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  // الحالة
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 12;

  // تحميل المهام الخاصة بالمستخدم فقط
  const tasksQuery = useMemo(() => {
    if (!firestore || !user) return null;

    // Moderator: يرى المهام التي هو مشرف عليها
    if (user.role === 'moderator') {
      return query(
        collection(firestore, 'tasks'),
        where('moderatorId', '==', user.uid)
      );
    }

    // Designer: يرى مهامه فقط
    if (user.role === 'designer') {
      return query(
        collection(firestore, 'tasks'),
        where('designerId', '==', user.uid)
      );
    }

    // Team Leader / Manager: يرى المهام الخاصة بفريقه
    if (user.role === 'team_leader' || user.role === 'designer_manager' || user.role === 'moderator_manager') {
      return query(
        collection(firestore, 'tasks'),
        where('teamLeaderId', '==', user.uid)
      );
    }

    return null;
  }, [firestore, user]);

  const { data: tasks, loading } = useCollection<Task>(tasksQuery);

  // تصفية المهام
  const filteredTasks = useMemo(() => {
    if (!tasks) return [];

    // المؤرشف (المحذوف ناعماً) مستبعد — صفحة «المهام» الرئيسية بتستبعده وهنا كان
    // بيفضل ظاهر لصاحب المهمة بس، فيشوف مهمة «اتحذفت» لسه قدامه.
    let filtered = tasks.filter((task) => !task.archived);

    // تصفية حسب البحث
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (task) =>
          task.clientName?.toLowerCase().includes(query) ||
          task.clientPhone?.includes(query) ||
          task.clientEmail?.toLowerCase().includes(query)
      );
    }

    // تصفية حسب الحالة
    if (statusFilter !== 'all') {
      filtered = filtered.filter((task) => task.status === statusFilter);
    }

    return filtered;
  }, [tasks, searchQuery, statusFilter]);

  // Pagination
  const totalPages = Math.ceil(filteredTasks.length / itemsPerPage);
  const paginatedTasks = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    const end = start + itemsPerPage;
    return filteredTasks.slice(start, end);
  }, [filteredTasks, currentPage, itemsPerPage]);

  // إحصائيات
  const stats = useMemo(() => {
    if (!tasks) return { total: 0, new: 0, inProgress: 0, done: 0 };

    return {
      total: tasks.length,
      new: tasks.filter((t) => t.status === 'new').length,
      inProgress: tasks.filter((t) => t.status === 'in_progress').length,
      done: tasks.filter((t) => t.status === 'done').length,
    };
  }, [tasks]);

  if (loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-full" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-6 text-start text-text">
      {/* Header */}
      <PageHeader title="مهامي" description={[
        user?.role === 'moderator' && 'المهام المسندة لي كمشرف',
        user?.role === 'designer' && 'المهام المسندة لي كمصمم',
        (user?.role === 'team_leader' || user?.role === 'designer_manager' || user?.role === 'moderator_manager') && 'المهام المسندة لفريقي',
      ].filter(Boolean).join('')} />

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="[&>div]:h-full [&>div]:rounded-2xl [&>div]:p-5 [&>div]:shadow-sm"><StatCard value={fmtNumber(stats.total)} label="إجمالي مهامي" /></div>
        <div className="[&>div]:h-full [&>div]:rounded-2xl [&>div]:p-5 [&>div]:shadow-sm [&>div]:border-info/20 [&>div]:bg-info/10 [&_p]:text-info"><StatCard value={fmtNumber(stats.new)} label="جديد" /></div>
        <div className="[&>div]:h-full [&>div]:rounded-2xl [&>div]:p-5 [&>div]:shadow-sm [&>div]:border-warning/20 [&>div]:bg-warning/10 [&_p]:text-warning"><StatCard value={fmtNumber(stats.inProgress)} label="قيد التنفيذ" /></div>
        <StatCard value={fmtNumber(stats.done)} label="مكتمل" variant="emerald" />
      </div>

      {/* Filters */}
      <FilterBar>
        <div className="flex w-full flex-col md:flex-row gap-4">
          {/* البحث */}
          <div className="flex-1 relative">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted" />
            <Input
              placeholder="ابحث بالاسم أو رقم الهاتف..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="ps-10 bg-surface border-border text-text"
            />
          </div>

          {/* تصفية الحالة */}
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full md:w-[200px]">
              <Filter className="h-4 w-4 me-2" />
              <SelectValue placeholder="تصفية الحالة..." />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">الكل</SelectItem>
              <SelectItem value="new">جديد</SelectItem>
              <SelectItem value="in_progress">قيد التنفيذ</SelectItem>
              <SelectItem value="submitted">تم التسليم</SelectItem>
              <SelectItem value="to_review">قيد المراجعة</SelectItem>
              <SelectItem value="done">مكتمل</SelectItem>
              <SelectItem value="revision">مطلوب تعديل</SelectItem>
              <SelectItem value="rejected">مرفوض</SelectItem>
              <SelectItem value="cancelled">ملغي</SelectItem>
            </SelectContent>
          </Select>

          {/* تبديل العرض */}
          <div className="flex gap-2">
            <Button
              variant={viewMode === 'grid' ? 'default' : 'outline'}
              size="icon"
              onClick={() => setViewMode('grid')}
            >
              <Grid3x3 className="h-4 w-4" />
            </Button>
            <Button
              variant={viewMode === 'table' ? 'default' : 'outline'}
              size="icon"
              onClick={() => setViewMode('table')}
            >
              <List className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </FilterBar>

      {/* المهام */}
      {paginatedTasks.length === 0 ? (
        <Card className="bg-surface rounded-2xl border-border py-8">
          <EmptyState icon={Briefcase} title="لا توجد مهام مسندة لك" description="" />
        </Card>
      ) : viewMode === 'grid' ? (
        // Grid View
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4">
          {paginatedTasks.map((task) => {
            const urgency = getDeadlineUrgency({ dueDate: task.dueDate, taskDate: task.taskDate, status: task.status, services: task.services });
            return (
            <Link key={task.id} href={`/dashboard/tasks/${task.id}`}>
              <Card className={cn('bg-surface rounded-2xl border border-border p-4 shadow-sm hover:shadow-md transition-all cursor-pointer h-full border-s-4', urgency.borderClass
                .replace('border-l-emerald-500', 'border-s-success')
                .replace('border-l-amber-500', 'border-s-warning')
                .replace('border-l-red-500', 'border-s-danger')
                .replace('border-l-red-700', 'border-s-red-700')
                .replace('border-l-slate-300 dark:border-l-slate-700', 'border-s-border'))}>
                <CardHeader className="p-0 pb-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex-1 min-w-0 break-words">
                      <CardTitle className="text-lg">{task.clientName}</CardTitle>
                      <p className="text-sm text-text-muted mt-1">
                        #{task.taskId?.slice(-8)}
                      </p>
                    </div>
                    <Badge className={cn('border', getStatusColor(task.status))}>
                      {getStatusText(task.status)}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="p-0 space-y-3">
                  <div className="flex items-center gap-2 text-sm">
                    <Phone className="h-4 w-4 text-text-muted" />
                    <span>{task.clientPhone}</span>
                  </div>

                  {task.clientEmail && (
                    <div className="flex items-center gap-2 text-sm">
                      <Mail className="h-4 w-4 text-text-muted" />
                      <span className="truncate">{task.clientEmail}</span>
                    </div>
                  )}

                  {task.clientJobTitle && (
                    <div className="flex items-center gap-2 text-sm">
                      <Briefcase className="h-4 w-4 text-text-muted" />
                      <span>{task.clientJobTitle}</span>
                    </div>
                  )}

                  <div className="flex items-center gap-2 text-sm flex-wrap">
                    <Calendar className="h-4 w-4 text-text-muted" />
                    <span>{formatDate(effectiveDueMs({ dueDate: task.dueDate, taskDate: task.taskDate, services: task.services }) ?? null)}</span>
                    <DeadlineBadge dueDate={task.dueDate} taskDate={task.taskDate} status={task.status} services={task.services} />
                    <CompletenessBadge services={task.services} data={task} />
                    {task.autoQcResult && (
                      <span className={cn(
                        'inline-flex items-center gap-1 rounded-md text-[11px] px-1.5 py-0.5 font-medium',
                        task.autoQcResult.passed
                          ? 'bg-success/10 text-success border border-success/20'
                          : 'bg-danger/10 text-danger border border-danger/20',
                      )}>
                        QC <bdi className="tabular-nums">{fmtNumber(task.autoQcResult.score)}</bdi>
                      </span>
                    )}
                  </div>

                  {task.services && task.services.length > 0 && (
                    <div className="pt-2 border-t border-border">
                      <p className="text-xs text-text-muted mb-2">الخدمات:</p>
                      <div className="flex flex-wrap gap-1">
                        {task.services.slice(0, 2).map((service, idx) => (
                          <Badge key={idx} variant="secondary" className="text-xs">
                            {service.type}
                          </Badge>
                        ))}
                        {task.services.length > 2 && (
                          <Badge variant="secondary" className="text-xs">
                            +<bdi className="tabular-nums">{fmtNumber(task.services.length - 2)}</bdi>
                          </Badge>
                        )}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            </Link>
            );
          })}
        </div>
      ) : (
        // Table View
        <Card className="rounded-2xl border-border bg-surface shadow-sm min-w-0">
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="border-b border-border bg-surface/50">
                  <tr>
                    <th className="px-2 py-2 sm:px-4 sm:py-3 text-start text-xs sm:text-sm font-medium">العميل</th>
                    <th className="px-2 py-2 sm:px-4 sm:py-3 text-start text-xs sm:text-sm font-medium">التليفون</th>
                    <th className="px-2 py-2 sm:px-4 sm:py-3 text-start text-xs sm:text-sm font-medium">الخدمات</th>
                    <th className="px-2 py-2 sm:px-4 sm:py-3 text-start text-xs sm:text-sm font-medium">موعد التسليم</th>
                    <th className="px-2 py-2 sm:px-4 sm:py-3 text-start text-xs sm:text-sm font-medium">الحالة</th>
                    <th className="px-2 py-2 sm:px-4 sm:py-3 text-start text-xs sm:text-sm font-medium">المبلغ</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedTasks.map((task) => (
                    <tr
                      key={task.id}
                      onClick={() => router.push(`/dashboard/tasks/${task.id}`)}
                      className="border-b border-border hover:bg-surface/50 cursor-pointer transition-colors"
                    >
                      <td className="px-2 py-2 sm:px-4 sm:py-3">
                        <div>
                          <p className="font-medium">{task.clientName}</p>
                          <p className="text-sm text-text-muted">
                            #{task.taskId?.slice(-8)}
                          </p>
                        </div>
                      </td>
                      <td className="px-2 py-2 sm:px-4 sm:py-3 text-xs sm:text-sm">{task.clientPhone}</td>
                      <td className="px-2 py-2 sm:px-4 sm:py-3">
                        <div className="flex flex-wrap gap-1">
                          {task.services?.slice(0, 1).map((service, idx) => (
                            <Badge key={idx} variant="secondary" className="text-xs">
                              {service.type}
                            </Badge>
                          ))}
                          {task.services && task.services.length > 1 && (
                            <Badge variant="secondary" className="text-xs">
                              +<bdi className="tabular-nums">{fmtNumber(task.services.length - 1)}</bdi>
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-2 py-2 sm:px-4 sm:py-3 text-xs sm:text-sm">
                        <div className="flex flex-col gap-1">
                          <span>{formatDate(effectiveDueMs({ dueDate: task.dueDate, taskDate: task.taskDate, services: task.services }) ?? null)}</span>
                          <DeadlineBadge dueDate={task.dueDate} taskDate={task.taskDate} status={task.status} services={task.services} />
                        </div>
                      </td>
                      <td className="px-2 py-2 sm:px-4 sm:py-3">
                        <Badge className={cn('border', getStatusColor(task.status))}>
                          {getStatusText(task.status)}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-sm font-medium">
                        <MoneyText amount={task.financialTotal} currency={task.financialCurrency} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 flex-wrap">
          <Button
            variant="outline"
            size="icon"
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            disabled={currentPage === 1}
            className="min-h-[44px] min-w-[44px]"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>

          <div className="flex items-center gap-1 flex-wrap">
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
              <Button
                key={page}
                variant={currentPage === page ? 'default' : 'outline'}
                size="sm"
                onClick={() => setCurrentPage(page)}
                className="min-w-[40px] min-h-[40px]"
              >
                <bdi className="tabular-nums">{fmtNumber(page)}</bdi>
              </Button>
            ))}
          </div>

          <Button
            variant="outline"
            size="icon"
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            disabled={currentPage === totalPages}
            className="min-h-[44px] min-w-[44px]"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
        </div>
      )}

      {/* Results count */}
      <p className="text-center text-sm text-text-muted">
        عرض <bdi className="tabular-nums">{fmtNumber(paginatedTasks.length)}</bdi> من <bdi className="tabular-nums">{fmtNumber(filteredTasks.length)}</bdi> مهمة
      </p>
    </div>
  );
}
