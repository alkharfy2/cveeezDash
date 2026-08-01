'use client';

import React, { useState, useEffect } from 'react';
import { collection, query, orderBy, onSnapshot, where, Timestamp } from 'firebase/firestore';
import { Calendar, Filter, Download, RefreshCw } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useFirestore, useUser } from '@/firebase';
import { Task, TaskStatus, User } from '@/lib/types';
import { filterActiveUsers } from '@/lib/users';
import { TaskCalendar } from '@/components/dashboard/task-calendar';

export default function CalendarPage() {
  const db = useFirestore();
  const { user } = useUser();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [filteredTasks, setFilteredTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<User[]>([]);
  
  // Filters
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [designerFilter, setDesignerFilter] = useState<string>('all');
  const [moderatorFilter, setModeratorFilter] = useState<string>('all');

  // جلب المهام
  useEffect(() => {
    if (!db || !user) return;

    let q;
    
    // للمشرف والأدمن: جلب كل المهام
    // للمصمم: جلب مهامه فقط
    if (user.role === 'admin' || user.role === 'moderator' || user.role === 'team_leader' || user.role === 'designer_manager' || user.role === 'moderator_manager') {
      q = query(
        collection(db, 'tasks'),
        orderBy('taskDate', 'desc')
      );
    } else {
      q = query(
        collection(db, 'tasks'),
        where('designerId', '==', user.uid),
        orderBy('taskDate', 'desc')
      );
    }

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const tasksData = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as Task[];
      setTasks(tasksData);
      setFilteredTasks(tasksData);
      setLoading(false);
    });

    return () => unsubscribe();
    // Depend on the two FIELDS this effect actually branches on, not the whole `user` object.
    // useUser emits a new object for the cached profile, then the live one, and again on every
    // users/{uid} write — each emission tore down and re-attached an UNBOUNDED listener on the
    // tasks collection.
  }, [db, user?.uid, user?.role]);

  // جلب المستخدمين للفلترة
  useEffect(() => {
    if (!db || user?.role !== 'admin') return;

    const q = query(collection(db, 'users'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const usersData = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as User[];
      setUsers(usersData);
    });

    return () => unsubscribe();
    // Same reason as above — this only ever reads user.role.
  }, [db, user?.role]);

  // تطبيق الفلاتر
  useEffect(() => {
    let result = [...tasks];

    if (statusFilter !== 'all') {
      result = result.filter(t => t.status === statusFilter);
    }

    if (designerFilter !== 'all') {
      result = result.filter(t => t.designerId === designerFilter);
    }

    if (moderatorFilter !== 'all') {
      result = result.filter(t => t.moderatorId === moderatorFilter);
    }

    setFilteredTasks(result);
  }, [tasks, statusFilter, designerFilter, moderatorFilter]);

  // إحصائيات سريعة
  const stats = React.useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const weekEnd = new Date(today);
    weekEnd.setDate(weekEnd.getDate() + 7);

    let todayTasks = 0;
    let thisWeekTasks = 0;
    let overdueTasks = 0;

    filteredTasks.forEach(task => {
      const dueDate = task.dueDate?.toDate?.() || null;
      if (dueDate) {
        if (dueDate >= today && dueDate < tomorrow) {
          todayTasks++;
        }
        if (dueDate >= today && dueDate < weekEnd) {
          thisWeekTasks++;
        }
        if (dueDate < today && task.status !== 'done' && task.status !== 'cancelled') {
          overdueTasks++;
        }
      }
    });

    return { todayTasks, thisWeekTasks, overdueTasks };
  }, [filteredTasks]);

  const designers = filterActiveUsers(users.filter(u => u.role === 'designer'));
  const moderators = filterActiveUsers(users.filter(u => u.role === 'moderator'));

  const resetFilters = () => {
    setStatusFilter('all');
    setDesignerFilter('all');
    setModeratorFilter('all');
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-emerald-500 mx-auto mb-4"></div>
          <p className="text-slate-500">جاري تحميل التقويم...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
            <Calendar className="h-7 w-7 text-emerald-500" />
            تقويم المهام
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            عرض جميع المهام حسب تواريخ التسليم
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-sm">
            {filteredTasks.length} مهمة
          </Badge>
        </div>
      </div>

      {/* Quick Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card className="bg-gradient-to-br from-amber-50 to-orange-50 dark:from-amber-900/20 dark:to-orange-900/20 border-amber-200 dark:border-amber-800">
          <CardContent className="p-4 text-center">
            <div className="text-2xl sm:text-3xl font-bold text-amber-600 dark:text-amber-400">
              {stats.todayTasks}
            </div>
            <div className="text-sm text-amber-600/80 dark:text-amber-400/80">
              مهام اليوم
            </div>
          </CardContent>
        </Card>
        <Card className="bg-gradient-to-br from-blue-50 to-cyan-50 dark:from-blue-900/20 dark:to-cyan-900/20 border-blue-200 dark:border-blue-800">
          <CardContent className="p-4 text-center">
            <div className="text-2xl sm:text-3xl font-bold text-blue-600 dark:text-blue-400">
              {stats.thisWeekTasks}
            </div>
            <div className="text-sm text-blue-600/80 dark:text-blue-400/80">
              هذا الأسبوع
            </div>
          </CardContent>
        </Card>
        <Card className="bg-gradient-to-br from-red-50 to-rose-50 dark:from-red-900/20 dark:to-rose-900/20 border-red-200 dark:border-red-800">
          <CardContent className="p-4 text-center">
            <div className="text-2xl sm:text-3xl font-bold text-red-600 dark:text-red-400">
              {stats.overdueTasks}
            </div>
            <div className="text-sm text-red-600/80 dark:text-red-400/80">
              متأخرة
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Filter className="h-4 w-4" />
            فلترة المهام
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-3">
            {/* Status Filter */}
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-full sm:w-[150px]">
                <SelectValue placeholder="الحالة" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">جميع الحالات</SelectItem>
                <SelectItem value="new">جديدة</SelectItem>
                <SelectItem value="in_progress">قيد التنفيذ</SelectItem>
                <SelectItem value="submitted">تم التسليم</SelectItem>
                <SelectItem value="to_review">للمراجعة</SelectItem>
                <SelectItem value="done">مكتملة</SelectItem>
                <SelectItem value="cancelled">ملغاة</SelectItem>
              </SelectContent>
            </Select>

            {/* Designer Filter - Admin only */}
            {user?.role === 'admin' && designers.length > 0 && (
              <Select value={designerFilter} onValueChange={setDesignerFilter}>
                <SelectTrigger className="w-full sm:w-[150px]">
                  <SelectValue placeholder="المصمم" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">جميع المصممين</SelectItem>
                  {designers.map(d => (
                    <SelectItem key={d.id} value={d.uid}>
                      {d.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {/* Moderator Filter - Admin only */}
            {user?.role === 'admin' && moderators.length > 0 && (
              <Select value={moderatorFilter} onValueChange={setModeratorFilter}>
                <SelectTrigger className="w-full sm:w-[150px]">
                  <SelectValue placeholder="المشرف" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">جميع المشرفين</SelectItem>
                  {moderators.map(m => (
                    <SelectItem key={m.id} value={m.uid}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {/* Reset Button */}
            {(statusFilter !== 'all' || designerFilter !== 'all' || moderatorFilter !== 'all') && (
              <Button variant="ghost" size="sm" onClick={resetFilters}>
                <RefreshCw className="h-4 w-4 ml-1" />
                إعادة ضبط
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Calendar */}
      <TaskCalendar tasks={filteredTasks} />
    </div>
  );
}
