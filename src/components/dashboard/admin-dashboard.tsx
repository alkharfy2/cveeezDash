'use client';

import React, { useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useFirestore, useCollection } from '@/firebase';
import { collection, query, where, Timestamp } from 'firebase/firestore';
import type { Task, User as UserType, Invoice, Client } from '@/lib/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Users,
  Briefcase,
  DollarSign,
  TrendingUp,
  UserCheck,
  UserCog,
  Palette,
  UserCircle,
  CheckCircle,
  Clock,
  AlertCircle,
  Activity,
  FileText,
  Settings,
} from 'lucide-react';
import Link from 'next/link';
import { formatDistanceToNow } from 'date-fns';
import { ar } from 'date-fns/locale';
import { startOfMonth, endOfMonth, subMonths } from 'date-fns';
import { TasksStatusChart } from '@/components/charts/TasksStatusChart';
const MonthlyRevenueChart = dynamic(() => import('@/components/charts/MonthlyRevenueChart').then(m => m.MonthlyRevenueChart), { ssr: false });
const DesignersPerformanceChart = dynamic(() => import('@/components/charts/DesignersPerformanceChart').then(m => m.DesignersPerformanceChart), { ssr: false });
const GrowthChart = dynamic(() => import('@/components/charts/GrowthChart').then(m => m.GrowthChart), { ssr: false });

interface StatCardProps {
  title: string;
  value: string | number;
  icon: React.ElementType;
  color: string;
  trend?: string;
  trendUp?: boolean;
}

function StatCard({ title, value, icon: Icon, color, trend, trendUp }: StatCardProps) {
  return (
    <Card>
      <CardContent className="p-4 sm:p-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs sm:text-sm font-medium text-muted-foreground">{title}</p>
            <p className="text-xl sm:text-2xl md:text-3xl font-bold mt-1 sm:mt-2">{value}</p>
            {trend && (
              <p className={`text-xs mt-1 sm:mt-2 flex items-center gap-1 ${trendUp ? 'text-green-600' : 'text-red-600'}`}>
                <TrendingUp className={`h-3 w-3 ${!trendUp && 'rotate-180'}`} />
                {trend}
              </p>
            )}
          </div>
          <div className={`p-2 sm:p-3 rounded-full ${color}`}>
            <Icon className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </div>
    </div>
  );
}

export default function AdminDashboard({ user }: { user: UserType }) {
  const firestore = useFirestore();

  // جلب جميع المستخدمين
  const usersQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'users'));
  }, [firestore]);

  const { data: users, loading: usersLoading } = useCollection<UserType>(usersQuery);

  // جلب جميع المهام
  const tasksQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'tasks'));
  }, [firestore]);

  const { data: tasks, loading: tasksLoading } = useCollection<Task>(tasksQuery);

  // جلب جميع العملاء من جدول clients
  const clientsQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'clients'));
  }, [firestore]);

  const { data: clients, loading: clientsLoading } = useCollection<Client>(clientsQuery);

  // جلب جميع الفواتير
  const invoicesQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'invoices'));
  }, [firestore]);

  const { data: invoices, loading: invoicesLoading } = useCollection<Invoice>(invoicesQuery);

  // حساب الإحصائيات
  const statistics = useMemo(() => {
    if (!users || !tasks) {
      return {
        totalUsers: 0,
        designers: 0,
        moderators: 0,
        clients: 0,
        totalTasks: 0,
        newTasks: 0,
        inProgressTasks: 0,
        completedTasks: 0,
        totalRevenue: 0,
        monthlyRevenue: 0,
        completionRate: 0,
        overdueTasks: 0,
        feedbackAvg: 0,
        feedbackCount: 0,
        feedbackExcellent: 0,
        feedbackGood: 0,
        feedbackPoor: 0,
        moderatorFeedback: [] as { name: string; avg: number; count: number }[],
      };
    }

    // إحصائيات المستخدمين
    const designers = users.filter((u) => u.role === 'designer').length;
    const moderators = users.filter((u) => u.role === 'moderator').length;

    // عدد العملاء الفعليين من جدول clients
    const clientsCount = clients?.length || 0;

    // إحصائيات المهام
    const newTasks = tasks.filter((t) => t.status === 'new').length;
    const inProgressTasks = tasks.filter((t) => t.status === 'in_progress').length;
    const completedTasks = tasks.filter((t) => t.status === 'done').length;

    // الإيرادات من المهام المكتملة
    const tasksRevenue = tasks
      .filter((t) => t.status === 'done')
      .reduce((sum, t) => sum + (t.financialPaid || 0), 0);

    // الإيرادات من الفواتير المدفوعة
    const invoicesRevenue = invoices
      ? invoices
          .filter((inv: any) => inv.status === 'paid')
          .reduce((sum: number, inv: any) => sum + (inv.paidAmount || 0), 0)
      : 0;

    // إجمالي الإيرادات = المهام + الفواتير
    const totalRevenue = tasksRevenue + invoicesRevenue;

    // إيرادات الشهر الحالي
    const now = new Date();
    const monthStart = startOfMonth(now);

    // من المهام المكتملة في الشهر
    const tasksMonthlyRevenue = tasks
      .filter((t) => {
        if (t.status !== 'done' || !t.completedAt) return false;
        const completedDate = t.completedAt instanceof Timestamp ? t.completedAt.toDate() : new Date(t.completedAt);
        return completedDate >= monthStart;
      })
      .reduce((sum, t) => sum + (t.financialPaid || 0), 0);

    // من الفواتير المدفوعة في الشهر
    const invoicesMonthlyRevenue = invoices
      ? invoices
          .filter((inv: any) => {
            if (inv.status !== 'paid' || !inv.paidDate) return false;
            const paidDate = inv.paidDate instanceof Timestamp ? inv.paidDate.toDate() : new Date(inv.paidDate);
            return paidDate >= monthStart;
          })
          .reduce((sum: number, inv: any) => sum + (inv.paidAmount || 0), 0)
      : 0;

    const monthlyRevenue = tasksMonthlyRevenue + invoicesMonthlyRevenue;

    // معدل الإكمال
    const completionRate = tasks.length > 0 ? Math.round((completedTasks / tasks.length) * 100) : 0;

    // المهام المتأخرة
    const overdueTasks = tasks.filter((t) => {
      if (['done', 'cancelled'].includes(t.status)) return false;
      const dueDate = t.dueDate instanceof Timestamp ? t.dueDate.toDate() : new Date(t.dueDate);
      return dueDate < now;
    }).length;

    // إحصائيات تقييم العملاء
    const tasksWithFeedback = tasks.filter((t) => t.clientFeedback?.rating);
    const feedbackCount = tasksWithFeedback.length;
    const feedbackAvg = feedbackCount > 0
      ? Math.round((tasksWithFeedback.reduce((sum, t) => sum + (t.clientFeedback?.rating || 0), 0) / feedbackCount) * 10) / 10
      : 0;
    const feedbackExcellent = tasksWithFeedback.filter((t) => (t.clientFeedback?.rating || 0) >= 5).length;
    const feedbackGood = tasksWithFeedback.filter((t) => { const r = t.clientFeedback?.rating || 0; return r >= 3 && r < 5; }).length;
    const feedbackPoor = tasksWithFeedback.filter((t) => (t.clientFeedback?.rating || 0) < 3).length;

    // تقييمات حسب المشرف
    const modMap = new Map<string, { name: string; total: number; count: number }>();
    for (const t of tasksWithFeedback) {
      const modId = t.moderatorId || 'unknown';
      const modUser = users.find((u) => u.id === modId);
      const modName = modUser?.name || 'غير محدد';
      const existing = modMap.get(modId) || { name: modName, total: 0, count: 0 };
      existing.total += t.clientFeedback?.rating || 0;
      existing.count += 1;
      modMap.set(modId, existing);
    }
    const moderatorFeedback = Array.from(modMap.values())
      .map((m) => ({ name: m.name, avg: Math.round((m.total / m.count) * 10) / 10, count: m.count }))
      .sort((a, b) => b.avg - a.avg);

    return {
      totalUsers: users.length,
      designers,
      moderators,
      clients: clientsCount,
      totalTasks: tasks.length,
      newTasks,
      inProgressTasks,
      completedTasks,
      totalRevenue,
      monthlyRevenue,
      completionRate,
      overdueTasks,
      feedbackAvg,
      feedbackCount,
      feedbackExcellent,
      feedbackGood,
      feedbackPoor,
      moderatorFeedback,
    };
  }, [users, tasks, clients, invoices]);

  // أحدث المهام
  const recentTasks = useMemo(() => {
    if (!tasks) return [];
    return [...tasks]
      .sort((a, b) => {
        const aDate = a.createdAt instanceof Timestamp ? a.createdAt.toDate() : new Date(a.createdAt);
        const bDate = b.createdAt instanceof Timestamp ? b.createdAt.toDate() : new Date(b.createdAt);
        return bDate.getTime() - aDate.getTime();
      })
      .slice(0, 5);
  }, [tasks]);

  // أحدث المستخدمين
  const recentUsers = useMemo(() => {
    if (!users) return [];
    return [...users]
      .sort((a, b) => {
        const aDate = a.createdAt instanceof Timestamp ? a.createdAt.toDate() : new Date(a.createdAt);
        const bDate = b.createdAt instanceof Timestamp ? b.createdAt.toDate() : new Date(b.createdAt);
        return bDate.getTime() - aDate.getTime();
      })
      .slice(0, 5);
  }, [users]);

  const getStatusColor = (status: string) => {
    const colors: Record<string, string> = {
      new: 'bg-teal-100 text-teal-800',
      in_progress: 'bg-amber-100 text-amber-800',
      submitted: 'bg-cyan-100 text-cyan-800',
      to_review: 'bg-emerald-100 text-emerald-800',
      done: 'bg-green-100 text-green-800',
      cancelled: 'bg-red-100 text-red-800',
    };
    return colors[status] || 'bg-gray-100 text-gray-800';
  };

  const getStatusText = (status: string) => {
    const texts: Record<string, string> = {
      new: 'جديد',
      in_progress: 'قيد التنفيذ',
      submitted: 'تم التسليم',
      to_review: 'قيد المراجعة',
      done: 'مكتمل',
      cancelled: 'ملغي',
    };
    return texts[status] || status;
  };

  const getRoleText = (role: string) => {
    const texts: Record<string, string> = {
      admin: 'مدير',
      moderator: 'مشرف',
      designer: 'مصمم',
      client: 'عميل',
      team_leader: 'قائد فريق',
      designer_manager: 'مدير المصممين',
      moderator_manager: 'مدير المودريتور',
    };
    return texts[role] || role;
  };

  const getRoleColor = (role: string) => {
    const colors: Record<string, string> = {
      admin: 'bg-red-100 text-red-800',
      moderator: 'bg-teal-100 text-teal-800',
      designer: 'bg-emerald-100 text-emerald-800',
      client: 'bg-green-100 text-green-800',
      team_leader: 'bg-cyan-100 text-cyan-800',
      designer_manager: 'bg-indigo-100 text-indigo-800',
      moderator_manager: 'bg-amber-100 text-amber-800',
    };
    return colors[role] || 'bg-gray-100 text-gray-800';
  };

  if (usersLoading || tasksLoading || clientsLoading || invoicesLoading) {
    return <DashboardSkeleton />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold">لوحة تحكم المدير</h1>
          <p className="text-sm sm:text-base text-muted-foreground">مرحباً {user?.name}. نظرة شاملة على النظام.</p>
        </div>
        <Link href="/dashboard/users" className="w-full sm:w-auto">
          <Button className="w-full sm:w-auto">
            <Settings className="h-4 w-4 mr-2" />
            إدارة المستخدمين
          </Button>
        </Link>
      </div>

      {/* الإحصائيات الرئيسية */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 sm:gap-3 md:gap-4">
        <StatCard
          title="إجمالي المستخدمين"
          value={statistics.totalUsers}
          icon={Users}
          color="bg-teal-100 text-teal-800"
        />
        <StatCard
          title="إجمالي المهام"
          value={statistics.totalTasks}
          icon={Briefcase}
          color="bg-emerald-100 text-emerald-800"
        />
        <StatCard
          title="الإيرادات الكلية"
          value={`${statistics.totalRevenue.toLocaleString()} جنيه`}
          icon={DollarSign}
          color="bg-green-100 text-green-800"
        />
        <StatCard
          title="معدل الإكمال"
          value={`${statistics.completionRate}%`}
          icon={Activity}
          color="bg-orange-100 text-orange-800"
        />
      </div>

      {/* إحصائيات ثانوية */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2 sm:gap-3 md:gap-4">
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <Palette className="h-4 w-4 text-emerald-600" />
              <div>
                <p className="text-xs text-muted-foreground">مصممين</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.designers}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-teal-600" />
              <div>
                <p className="text-xs text-muted-foreground">مشرفين</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.moderators}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <UserCircle className="h-4 w-4 text-green-600" />
              <div>
                <p className="text-xs text-muted-foreground">عملاء</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.clients}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-teal-600" />
              <div>
                <p className="text-xs text-muted-foreground">جديد</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.newTasks}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-yellow-600" />
              <div>
                <p className="text-xs text-muted-foreground">قيد التنفيذ</p>
                <p className="text-lg sm:text-xl font-bold">{statistics.inProgressTasks}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-red-600" />
              <div>
                <p className="text-xs text-muted-foreground">متأخر</p>
                <p className="text-xl font-bold">{statistics.overdueTasks}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* أحدث المهام والمستخدمين */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        {/* أحدث المهام */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>أحدث المهام</span>
              <Link href="/dashboard/tasks">
                <Button variant="ghost" size="sm">
                  عرض الكل
                </Button>
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {recentTasks.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">لا توجد مهام</p>
            ) : (
              <div className="space-y-4">
                {recentTasks.map((task) => (
                  <Link key={task.id} href={`/dashboard/tasks/${task.id}`}>
                    <div className="flex items-center justify-between p-3 rounded-lg hover:bg-muted/50 transition-colors border">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium truncate">{task.clientName}</p>
                        <p className="text-xs text-muted-foreground">
                          رقم المهمة: #{task.taskId.slice(-8)}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {formatDistanceToNow(
                            task.createdAt instanceof Timestamp
                              ? task.createdAt.toDate()
                              : new Date(task.createdAt),
                            { addSuffix: true, locale: ar }
                          )}
                        </p>
                      </div>
                      <Badge className={getStatusColor(task.status)}>
                        {getStatusText(task.status)}
                      </Badge>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* أحدث المستخدمين */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>أحدث المستخدمين</span>
              <Link href="/dashboard/users">
                <Button variant="ghost" size="sm">
                  عرض الكل
                </Button>
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {recentUsers.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">لا يوجد مستخدمين</p>
            ) : (
              <div className="space-y-4">
                {recentUsers.map((u) => (
                  <div
                    key={u.id}
                    className="flex items-center justify-between p-3 rounded-lg border"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center text-white font-bold">
                        {u.name.charAt(0)}
                      </div>
                      <div>
                        <p className="font-medium">{u.name}</p>
                        <p className="text-xs text-muted-foreground">{u.email}</p>
                      </div>
                    </div>
                    <Badge className={getRoleColor(u.role)}>{getRoleText(u.role)}</Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* الرسوم البيانية */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <TasksStatusChart tasks={tasks || []} />
        <MonthlyRevenueChart tasks={tasks || []} invoices={invoices || []} months={6} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <DesignersPerformanceChart
          tasks={tasks || []}
          designers={(users || []).filter((u) => u.role === 'designer')}
        />
        <GrowthChart tasks={tasks || []} clients={clients || []} months={6} />
      </div>

      {/* إيرادات الشهر */}
      <Card>
        <CardHeader>
          <CardTitle>ملخص الإيرادات</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
            <div className="p-4 bg-green-50 rounded-lg">
              <p className="text-sm text-muted-foreground mb-1">إيرادات الشهر الحالي</p>
              <p className="text-2xl font-bold text-green-700">
                {statistics.monthlyRevenue.toLocaleString()} جنيه
              </p>
            </div>
            <div className="p-4 bg-emerald-50 rounded-lg">
              <p className="text-sm text-muted-foreground mb-1">المهام المكتملة</p>
              <p className="text-2xl font-bold text-emerald-700">{statistics.completedTasks}</p>
            </div>
            <div className="p-4 bg-orange-50 rounded-lg">
              <p className="text-sm text-muted-foreground mb-1">متوسط قيمة المهمة</p>
              <p className="text-2xl font-bold text-orange-700">
                {statistics.completedTasks > 0
                  ? Math.round(statistics.totalRevenue / statistics.completedTasks).toLocaleString()
                  : 0}{' '}
                جنيه
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* تقييمات العملاء */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            ⭐ تقييمات العملاء
            {statistics.feedbackCount > 0 && (
              <Badge variant="outline" className="text-xs">
                {statistics.feedbackCount} تقييم
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {statistics.feedbackCount === 0 ? (
            <p className="text-center text-muted-foreground py-6">لا توجد تقييمات بعد</p>
          ) : (
            <div className="space-y-6">
              {/* ملخص التقييمات */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-center">
                  <p className="text-sm text-muted-foreground mb-1">المتوسط العام</p>
                  <p className="text-3xl font-bold text-blue-700 dark:text-blue-400">{statistics.feedbackAvg}</p>
                  <p className="text-xs text-muted-foreground">من 5</p>
                </div>
                <div className="p-4 bg-green-50 dark:bg-green-900/20 rounded-lg text-center">
                  <p className="text-sm text-muted-foreground mb-1">⭐ ممتاز</p>
                  <p className="text-3xl font-bold text-green-700 dark:text-green-400">{statistics.feedbackExcellent}</p>
                </div>
                <div className="p-4 bg-amber-50 dark:bg-amber-900/20 rounded-lg text-center">
                  <p className="text-sm text-muted-foreground mb-1">👍 جيد</p>
                  <p className="text-3xl font-bold text-amber-700 dark:text-amber-400">{statistics.feedbackGood}</p>
                </div>
                <div className="p-4 bg-red-50 dark:bg-red-900/20 rounded-lg text-center">
                  <p className="text-sm text-muted-foreground mb-1">👎 ضعيف</p>
                  <p className="text-3xl font-bold text-red-700 dark:text-red-400">{statistics.feedbackPoor}</p>
                </div>
              </div>

              {/* تقييمات حسب المشرف */}
              {statistics.moderatorFeedback.length > 0 && (
                <div>
                  <h4 className="text-sm font-medium mb-3">متوسط التقييم حسب المشرف</h4>
                  <div className="space-y-2">
                    {statistics.moderatorFeedback.map((mod) => (
                      <div key={mod.name} className="flex items-center justify-between p-3 rounded-lg border">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center text-white text-xs font-bold">
                            {mod.name.charAt(0)}
                          </div>
                          <div>
                            <p className="text-sm font-medium">{mod.name}</p>
                            <p className="text-xs text-muted-foreground">{mod.count} تقييم</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className={`w-16 h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden`}>
                            <div
                              className={`h-full rounded-full ${
                                mod.avg >= 4 ? 'bg-green-500' : mod.avg >= 3 ? 'bg-amber-500' : 'bg-red-500'
                              }`}
                              style={{ width: `${(mod.avg / 5) * 100}%` }}
                            />
                          </div>
                          <span className={`text-sm font-bold ${
                            mod.avg >= 4 ? 'text-green-600' : mod.avg >= 3 ? 'text-amber-600' : 'text-red-600'
                          }`}>
                            {mod.avg}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
