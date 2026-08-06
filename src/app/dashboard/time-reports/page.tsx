'use client';

import React, { useMemo, useState } from 'react';
import { useUser, useCollection, useFirestore } from '@/firebase';
import { collection, query, where, orderBy, Timestamp } from 'firebase/firestore';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Progress } from '@/components/ui/progress';
import { formatDuration } from '@/components/dashboard/time-tracker';
import { TimeEntry, User, Task } from '@/lib/types';
import { format, startOfMonth, endOfMonth, subMonths, isWithinInterval, startOfWeek, endOfWeek } from 'date-fns';
import { ar } from 'date-fns/locale';
import { 
  Clock, 
  Users, 
  Timer,
  TrendingUp,
  Calendar,
  BarChart3,
  Award
} from 'lucide-react';

export default function TimeReportsPage() {
  const { user: authUser } = useUser();
  const firestore = useFirestore();
  const [dateRange, setDateRange] = useState<'week' | 'month' | 'last_month' | 'all'>('month');

  // جلب بيانات المستخدم الحالي
  const currentUserQuery = useMemo(() => {
    if (!firestore || !authUser) return null;
    return query(collection(firestore, 'users'), where('uid', '==', authUser.uid));
  }, [firestore, authUser]);

  const { data: currentUserData } = useCollection<User>(currentUserQuery);
  const currentUser = currentUserData?.[0];

  // جلب كل المستخدمين
  const usersQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'users'));
  }, [firestore]);

  const { data: users, loading: usersLoading } = useCollection<User>(usersQuery);

  // جلب كل سجلات الوقت
  const timeEntriesQuery = useMemo(() => {
    if (!firestore) return null;
    return query(
      collection(firestore, 'timeEntries'),
      orderBy('startTime', 'desc')
    );
  }, [firestore]);

  const { data: timeEntries, loading: entriesLoading } = useCollection<TimeEntry>(timeEntriesQuery);

  // جلب المهام
  const tasksQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'tasks'));
  }, [firestore]);

  const { data: tasks } = useCollection<Task>(tasksQuery);

  // تصفية حسب التاريخ
  const filteredEntries = useMemo(() => {
    if (!timeEntries) return [];

    const now = new Date();
    let startDate: Date;
    let endDate: Date = now;

    switch (dateRange) {
      case 'week':
        startDate = startOfWeek(now, { locale: ar });
        endDate = endOfWeek(now, { locale: ar });
        break;
      case 'month':
        startDate = startOfMonth(now);
        endDate = endOfMonth(now);
        break;
      case 'last_month':
        startDate = startOfMonth(subMonths(now, 1));
        endDate = endOfMonth(subMonths(now, 1));
        break;
      case 'all':
      default:
        return timeEntries;
    }

    return timeEntries.filter(entry => {
      const entryDate = entry.startTime instanceof Timestamp 
        ? entry.startTime.toDate() 
        : new Date(entry.startTime);
      return isWithinInterval(entryDate, { start: startDate, end: endDate });
    });
  }, [timeEntries, dateRange]);

  // إحصائيات عامة
  const stats = useMemo(() => {
    // الجلسات المكتملة بس هي اللي تدخل المتوسط: الجلسة الجارية متخزنة بـ duration=0،
    // فكانت بتضيف 1 للمقام وصفر للبسط — جلستين ساعة + جلسة شغالة = «متوسط 40 دقيقة».
    const finished = filteredEntries.filter(e => (e.duration || 0) > 0);
    const totalTime = finished.reduce((sum, e) => sum + (e.duration || 0), 0);
    const totalSessions = filteredEntries.length;
    const uniqueUsers = new Set(filteredEntries.map(e => e.userId)).size;
    const uniqueTasks = new Set(filteredEntries.map(e => e.taskId)).size;
    const averageSessionTime = finished.length > 0 ? totalTime / finished.length : 0;

    return {
      totalTime,
      totalSessions,
      uniqueUsers,
      uniqueTasks,
      averageSessionTime
    };
  }, [filteredEntries]);

  // إحصائيات لكل مستخدم
  const userStats = useMemo(() => {
    if (!users || !filteredEntries) return [];

    const statsMap = new Map<string, { 
      userId: string; 
      userName: string; 
      totalTime: number; 
      sessions: number;
      tasks: Set<string>;
    }>();

    // تجميع الإحصائيات
    filteredEntries.forEach(entry => {
      const existing = statsMap.get(entry.userId);
      if (existing) {
        existing.totalTime += entry.duration || 0;
        existing.sessions += 1;
        existing.tasks.add(entry.taskId);
      } else {
        statsMap.set(entry.userId, {
          userId: entry.userId,
          userName: entry.userName,
          totalTime: entry.duration || 0,
          sessions: 1,
          tasks: new Set([entry.taskId])
        });
      }
    });

    // تحويل لمصفوفة مرتبة
    return Array.from(statsMap.values())
      .map(stat => ({
        ...stat,
        tasksCount: stat.tasks.size,
        averageTime: stat.sessions > 0 ? stat.totalTime / stat.sessions : 0
      }))
      .sort((a, b) => b.totalTime - a.totalTime);
  }, [users, filteredEntries]);

  // إحصائيات لكل مهمة
  const taskStats = useMemo(() => {
    if (!tasks || !filteredEntries) return [];

    const statsMap = new Map<string, {
      taskId: string;
      taskName: string;
      totalTime: number;
      sessions: number;
      users: Set<string>;
    }>();

    filteredEntries.forEach(entry => {
      const task = tasks.find(t => t.id === entry.taskId);
      const taskName = task?.clientName || 'مهمة غير معروفة';

      const existing = statsMap.get(entry.taskId);
      if (existing) {
        existing.totalTime += entry.duration || 0;
        existing.sessions += 1;
        existing.users.add(entry.userId);
      } else {
        statsMap.set(entry.taskId, {
          taskId: entry.taskId,
          taskName,
          totalTime: entry.duration || 0,
          sessions: 1,
          users: new Set([entry.userId])
        });
      }
    });

    return Array.from(statsMap.values())
      .map(stat => ({
        ...stat,
        usersCount: stat.users.size
      }))
      .sort((a, b) => b.totalTime - a.totalTime)
      .slice(0, 20);
  }, [tasks, filteredEntries]);

  // أحدث الجلسات
  const recentSessions = filteredEntries.slice(0, 20);

  // التحقق من الصلاحيات — كانت محسوبة ومش مستخدمة، فأي موظف مسجّل دخول كان بيشوف
  // ساعات كل الفريق. الصفحة إدارية: أدمن + المديرين.
  const isAdmin =
    currentUser?.role === 'admin' ||
    currentUser?.role === 'team_leader' ||
    currentUser?.role === 'designer_manager' ||
    currentUser?.role === 'moderator_manager';

  if (currentUser && !isAdmin) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
        <p className="text-lg font-semibold">هذه الصفحة للإدارة فقط</p>
        <p className="text-sm text-muted-foreground">تقارير وقت الفريق متاحة للأدمن والمديرين.</p>
      </div>
    );
  }

  if (usersLoading || entriesLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <Skeleton key={i} className="h-32" />
          ))}
        </div>
        <Skeleton className="h-96" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-2">
            <Timer className="h-8 w-8 text-primary" />
            تقارير الوقت
          </h1>
          <p className="text-muted-foreground mt-1">
            تتبع وتحليل وقت العمل على المهام
          </p>
        </div>
        <Select value={dateRange} onValueChange={(v: any) => setDateRange(v)}>
          <SelectTrigger className="w-full sm:w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="week">هذا الأسبوع</SelectItem>
            <SelectItem value="month">هذا الشهر</SelectItem>
            <SelectItem value="last_month">الشهر الماضي</SelectItem>
            <SelectItem value="all">كل الأوقات</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* إحصائيات سريعة */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">إجمالي الوقت</p>
                <p className="text-2xl font-bold text-primary">
                  {formatDuration(stats.totalTime)}
                </p>
              </div>
              <Clock className="h-8 w-8 text-primary/30" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">عدد الجلسات</p>
                <p className="text-2xl font-bold text-blue-600">{stats.totalSessions}</p>
              </div>
              <Timer className="h-8 w-8 text-blue-500/30" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">متوسط الجلسة</p>
                <p className="text-2xl font-bold text-green-600">
                  {formatDuration(Math.round(stats.averageSessionTime))}
                </p>
              </div>
              <TrendingUp className="h-8 w-8 text-green-500/30" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">المهام</p>
                <p className="text-2xl font-bold text-purple-600">{stats.uniqueTasks}</p>
              </div>
              <BarChart3 className="h-8 w-8 text-purple-500/30" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">المستخدمين</p>
                <p className="text-2xl font-bold text-orange-600">{stats.uniqueUsers}</p>
              </div>
              <Users className="h-8 w-8 text-orange-500/30" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* التفاصيل */}
      <Tabs defaultValue="users" className="w-full">
        <TabsList className="grid w-full grid-cols-3 mb-4 keep-grid">
          <TabsTrigger value="users" className="flex items-center gap-1">
            <Users className="h-4 w-4" />
            حسب المستخدم
          </TabsTrigger>
          <TabsTrigger value="tasks" className="flex items-center gap-1">
            <BarChart3 className="h-4 w-4" />
            حسب المهمة
          </TabsTrigger>
          <TabsTrigger value="sessions" className="flex items-center gap-1">
            <Calendar className="h-4 w-4" />
            الجلسات الأخيرة
          </TabsTrigger>
        </TabsList>

        {/* حسب المستخدم */}
        <TabsContent value="users">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Award className="h-5 w-5 text-yellow-500" />
                ترتيب المستخدمين حسب وقت العمل
              </CardTitle>
            </CardHeader>
            <CardContent>
              {userStats.length === 0 ? (
                <p className="text-center text-muted-foreground py-8">
                  لا توجد سجلات وقت في هذه الفترة
                </p>
              ) : (
                <div className="space-y-4">
                  {userStats.map((stat, index) => {
                    const maxTime = userStats[0]?.totalTime || 1;
                    const percentage = (stat.totalTime / maxTime) * 100;

                    return (
                      <div key={stat.userId} className="p-4 bg-accent rounded-lg">
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-3">
                            <span className="text-2xl font-bold text-muted-foreground">
                              #{index + 1}
                            </span>
                            <div>
                              <p className="font-medium">{stat.userName}</p>
                              <p className="text-xs text-muted-foreground">
                                {stat.sessions} جلسة · {stat.tasksCount} مهمة
                              </p>
                            </div>
                          </div>
                          <div className="text-right">
                            <p className="text-xl font-bold text-primary">
                              {formatDuration(stat.totalTime)}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              متوسط: {formatDuration(Math.round(stat.averageTime))}
                            </p>
                          </div>
                        </div>
                        <Progress value={percentage} className="h-2" />
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* حسب المهمة */}
        <TabsContent value="tasks">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <BarChart3 className="h-5 w-5 text-blue-500" />
                المهام الأكثر استهلاكاً للوقت
              </CardTitle>
            </CardHeader>
            <CardContent>
              {taskStats.length === 0 ? (
                <p className="text-center text-muted-foreground py-8">
                  لا توجد سجلات وقت في هذه الفترة
                </p>
              ) : (
                <div className="space-y-3">
                  {taskStats.map((stat, index) => {
                    const maxTime = taskStats[0]?.totalTime || 1;
                    const percentage = (stat.totalTime / maxTime) * 100;

                    return (
                      <div key={stat.taskId} className="p-4 bg-accent rounded-lg">
                        <div className="flex items-center justify-between mb-2">
                          <div>
                            <p className="font-medium">{stat.taskName}</p>
                            <p className="text-xs text-muted-foreground">
                              {stat.sessions} جلسة · {stat.usersCount} مستخدم
                            </p>
                          </div>
                          <Badge variant="outline" className="text-lg font-bold">
                            {formatDuration(stat.totalTime)}
                          </Badge>
                        </div>
                        <Progress value={percentage} className="h-2" />
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* الجلسات الأخيرة */}
        <TabsContent value="sessions">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Calendar className="h-5 w-5 text-green-500" />
                آخر الجلسات المسجلة
              </CardTitle>
            </CardHeader>
            <CardContent>
              {recentSessions.length === 0 ? (
                <p className="text-center text-muted-foreground py-8">
                  لا توجد جلسات مسجلة
                </p>
              ) : (
                <div className="space-y-2">
                  {recentSessions.map((session) => {
                    const task = tasks?.find(t => t.id === session.taskId);
                    const startTime = session.startTime instanceof Timestamp
                      ? session.startTime.toDate()
                      : new Date(session.startTime);

                    return (
                      <div 
                        key={session.id}
                        className={`p-3 rounded-lg border ${
                          session.isRunning 
                            ? 'bg-green-50 border-green-200 dark:bg-green-950/20 dark:border-green-900' 
                            : 'bg-accent'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="font-medium">{session.userName}</p>
                            <p className="text-sm text-muted-foreground">
                              {task?.clientName || 'مهمة غير معروفة'}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {format(startTime, 'EEEE d MMMM yyyy - hh:mm a', { locale: ar })}
                            </p>
                          </div>
                          <div className="text-right">
                            <Badge variant={session.isRunning ? 'default' : 'secondary'}>
                              {session.isRunning ? (
                                <span className="flex items-center gap-1">
                                  <span className="w-2 h-2 bg-white rounded-full animate-pulse" />
                                  جاري
                                </span>
                              ) : (
                                formatDuration(session.duration || 0)
                              )}
                            </Badge>
                          </div>
                        </div>
                        {session.notes && (
                          <p className="text-xs text-muted-foreground mt-2 border-t pt-2">
                            {session.notes}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
