'use client';

import React, { useState, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Calendar as CalendarIcon, Clock, CheckCircle2, AlertCircle, Circle, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { Task, TaskStatus } from '@/lib/types';
import { Timestamp } from 'firebase/firestore';
import Link from 'next/link';

// أسماء الأيام والشهور بالعربية
const DAYS_AR = ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
const MONTHS_AR = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
];

interface TaskCalendarProps {
  tasks: Task[];
  onDateSelect?: (date: Date, tasks: Task[]) => void;
}

// دالة للحصول على لون الحالة
const getStatusColor = (status: TaskStatus) => {
  const colors = {
    new: 'bg-blue-500',
    in_progress: 'bg-amber-500',
    submitted: 'bg-purple-500',
    to_review: 'bg-cyan-500',
    done: 'bg-emerald-500',
    cancelled: 'bg-red-500',
    revision: 'bg-red-400',
    rejected: 'bg-red-600',
  };
  return colors[status] || 'bg-gray-500';
};

const getStatusLabel = (status: TaskStatus) => {
  const labels = {
    new: 'جديدة',
    in_progress: 'قيد التنفيذ',
    submitted: 'تم التسليم',
    to_review: 'للمراجعة',
    done: 'مكتملة',
    cancelled: 'ملغاة',
    revision: 'مطلوب تعديل',
    rejected: 'مرفوض',
  };
  return labels[status] || status;
};

const getStatusIcon = (status: TaskStatus) => {
  switch (status) {
    case 'done':
      return <CheckCircle2 className="h-3 w-3" />;
    case 'cancelled':
      return <AlertCircle className="h-3 w-3" />;
    case 'in_progress':
      return <Clock className="h-3 w-3" />;
    default:
      return <Circle className="h-3 w-3" />;
  }
};

// تحويل Timestamp إلى Date
const timestampToDate = (timestamp: Timestamp | Date | undefined): Date | null => {
  if (!timestamp) return null;
  if (timestamp instanceof Date) return timestamp;
  if (timestamp instanceof Timestamp) return timestamp.toDate();
  return null;
};

// مكون التقويم
export function TaskCalendar({ tasks, onDateSelect }: TaskCalendarProps) {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [viewMode, setViewMode] = useState<'month' | 'week'>('month');

  // حساب بداية ونهاية الشهر
  const { monthStart, monthEnd, calendarDays } = useMemo(() => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    
    const monthStart = new Date(year, month, 1);
    const monthEnd = new Date(year, month + 1, 0);
    
    // البدء من يوم الأحد
    const startDay = new Date(monthStart);
    startDay.setDate(startDay.getDate() - startDay.getDay());
    
    // حتى السبت التالي لنهاية الشهر
    const endDay = new Date(monthEnd);
    endDay.setDate(endDay.getDate() + (6 - endDay.getDay()));
    
    const days: Date[] = [];
    const current = new Date(startDay);
    
    while (current <= endDay) {
      days.push(new Date(current));
      current.setDate(current.getDate() + 1);
    }
    
    return { monthStart, monthEnd, calendarDays: days };
  }, [currentDate]);

  // تجميع المهام حسب التاريخ
  const tasksByDate = useMemo(() => {
    const map = new Map<string, Task[]>();
    
    tasks.forEach(task => {
      // استخدام dueDate أو taskDate
      const date = timestampToDate(task.dueDate) || timestampToDate(task.taskDate);
      if (date) {
        const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
        if (!map.has(key)) {
          map.set(key, []);
        }
        map.get(key)!.push(task);
      }
    });
    
    return map;
  }, [tasks]);

  // المهام للتاريخ المحدد
  const selectedDateTasks = useMemo(() => {
    if (!selectedDate) return [];
    const key = `${selectedDate.getFullYear()}-${selectedDate.getMonth()}-${selectedDate.getDate()}`;
    return tasksByDate.get(key) || [];
  }, [selectedDate, tasksByDate]);

  // التنقل بين الأشهر
  const goToPreviousMonth = () => {
    setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1));
  };

  const goToNextMonth = () => {
    setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1));
  };

  const goToToday = () => {
    setCurrentDate(new Date());
    setSelectedDate(new Date());
  };

  // التحقق من اليوم
  const isToday = (date: Date) => {
    const today = new Date();
    return date.getDate() === today.getDate() &&
           date.getMonth() === today.getMonth() &&
           date.getFullYear() === today.getFullYear();
  };

  const isCurrentMonth = (date: Date) => {
    return date.getMonth() === currentDate.getMonth();
  };

  const isSelected = (date: Date) => {
    if (!selectedDate) return false;
    return date.getDate() === selectedDate.getDate() &&
           date.getMonth() === selectedDate.getMonth() &&
           date.getFullYear() === selectedDate.getFullYear();
  };

  // اختيار تاريخ
  const handleDateClick = (date: Date) => {
    setSelectedDate(date);
    const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    const dateTasks = tasksByDate.get(key) || [];
    onDateSelect?.(date, dateTasks);
  };

  // الحصول على مهام يوم معين
  const getTasksForDay = (date: Date): Task[] => {
    const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    return tasksByDate.get(key) || [];
  };

  // إحصائيات الشهر
  const monthStats = useMemo(() => {
    let total = 0;
    let completed = 0;
    let inProgress = 0;
    let overdue = 0;
    const today = new Date();

    tasks.forEach(task => {
      const date = timestampToDate(task.dueDate) || timestampToDate(task.taskDate);
      if (date && date.getMonth() === currentDate.getMonth() && date.getFullYear() === currentDate.getFullYear()) {
        total++;
        if (task.status === 'done') completed++;
        else if (task.status === 'in_progress') inProgress++;
        
        if (date < today && task.status !== 'done' && task.status !== 'cancelled') {
          overdue++;
        }
      }
    });

    return { total, completed, inProgress, overdue };
  }, [tasks, currentDate]);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={goToPreviousMonth}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          <h2 className="text-lg font-bold min-w-[150px] text-center">
            {MONTHS_AR[currentDate.getMonth()]} {currentDate.getFullYear()}
          </h2>
          <Button variant="outline" size="icon" onClick={goToNextMonth}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
        </div>
        
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={goToToday}>
            <CalendarIcon className="h-4 w-4 ml-1" />
            اليوم
          </Button>
        </div>
      </div>

      {/* Month Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="bg-slate-50 dark:bg-slate-900/50 rounded-lg p-3 text-center">
          <div className="text-2xl font-bold text-slate-900 dark:text-slate-100">{monthStats.total}</div>
          <div className="text-xs text-slate-500">إجمالي المهام</div>
        </div>
        <div className="bg-emerald-50 dark:bg-emerald-900/20 rounded-lg p-3 text-center">
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{monthStats.completed}</div>
          <div className="text-xs text-emerald-600 dark:text-emerald-400">مكتملة</div>
        </div>
        <div className="bg-amber-50 dark:bg-amber-900/20 rounded-lg p-3 text-center">
          <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">{monthStats.inProgress}</div>
          <div className="text-xs text-amber-600 dark:text-amber-400">قيد التنفيذ</div>
        </div>
        <div className="bg-red-50 dark:bg-red-900/20 rounded-lg p-3 text-center">
          <div className="text-2xl font-bold text-red-600 dark:text-red-400">{monthStats.overdue}</div>
          <div className="text-xs text-red-600 dark:text-red-400">متأخرة</div>
        </div>
      </div>

      {/* Calendar Grid */}
      <Card>
        <CardContent className="p-2 sm:p-4">
          {/* Days Header */}
          <div className="grid grid-cols-7 keep-grid mb-2">
            {DAYS_AR.map(day => (
              <div
                key={day}
                className="text-center text-xs font-medium text-slate-500 dark:text-slate-400 py-2"
              >
                {day}
              </div>
            ))}
          </div>

          {/* Calendar Days */}
          <div className="grid grid-cols-7 keep-grid gap-1">
            {calendarDays.map((date, index) => {
              const dayTasks = getTasksForDay(date);
              const hasTasksToday = dayTasks.length > 0;
              const hasOverdue = dayTasks.some(t => {
                const dueDate = timestampToDate(t.dueDate);
                return dueDate && dueDate < new Date() && t.status !== 'done' && t.status !== 'cancelled';
              });

              return (
                <TooltipProvider key={index}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        onClick={() => handleDateClick(date)}
                        className={cn(
                          "relative min-h-[60px] sm:min-h-[80px] p-1 rounded-lg transition-all duration-200 text-right",
                          "hover:bg-slate-100 dark:hover:bg-slate-800",
                          !isCurrentMonth(date) && "opacity-40",
                          isToday(date) && "ring-2 ring-emerald-500",
                          isSelected(date) && "bg-emerald-50 dark:bg-emerald-900/30"
                        )}
                      >
                        {/* Date Number */}
                        <span className={cn(
                          "absolute top-1 right-1 w-6 h-6 flex items-center justify-center text-sm rounded-full",
                          isToday(date) && "bg-emerald-500 text-white font-bold",
                          hasOverdue && !isToday(date) && "text-red-500 font-semibold"
                        )}>
                          {date.getDate()}
                        </span>

                        {/* Task Dots */}
                        {hasTasksToday && (
                          <div className="absolute bottom-1 left-1 right-1">
                            <div className="flex flex-wrap gap-0.5 justify-start">
                              {dayTasks.slice(0, 4).map((task, i) => (
                                <div
                                  key={task.id || i}
                                  className={cn(
                                    "w-2 h-2 rounded-full",
                                    getStatusColor(task.status)
                                  )}
                                />
                              ))}
                              {dayTasks.length > 4 && (
                                <span className="text-[10px] text-slate-500">
                                  +{dayTasks.length - 4}
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                      </button>
                    </TooltipTrigger>
                    {hasTasksToday && (
                      <TooltipContent side="bottom" className="max-w-xs">
                        <div className="space-y-1">
                          <p className="font-medium">{dayTasks.length} مهمة</p>
                          {dayTasks.slice(0, 3).map((task, i) => (
                            <div key={i} className="flex items-center gap-2 text-xs">
                              <div className={cn("w-2 h-2 rounded-full", getStatusColor(task.status))} />
                              <span className="truncate">{task.clientName}</span>
                            </div>
                          ))}
                          {dayTasks.length > 3 && (
                            <p className="text-xs text-slate-400">و {dayTasks.length - 3} مهام أخرى...</p>
                          )}
                        </div>
                      </TooltipContent>
                    )}
                  </Tooltip>
                </TooltipProvider>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Selected Day Tasks */}
      {selectedDate && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-lg flex items-center gap-2">
              <CalendarIcon className="h-5 w-5 text-emerald-500" />
              مهام يوم {selectedDate.getDate()} {MONTHS_AR[selectedDate.getMonth()]}
              <Badge variant="secondary" className="mr-2">
                {selectedDateTasks.length} مهمة
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {selectedDateTasks.length === 0 ? (
              <div className="text-center py-8 text-slate-500">
                <CalendarIcon className="h-12 w-12 mx-auto mb-2 opacity-20" />
                <p>لا توجد مهام في هذا اليوم</p>
              </div>
            ) : (
              <div className="space-y-2">
                {selectedDateTasks.map((task) => (
                  <Link
                    key={task.id}
                    href={`/dashboard/tasks/${task.id}`}
                    className="block"
                  >
                    <div className={cn(
                      "flex items-center gap-3 p-3 rounded-lg transition-all",
                      "bg-slate-50 dark:bg-slate-900/50 hover:bg-slate-100 dark:hover:bg-slate-800",
                      "border border-slate-200 dark:border-slate-800"
                    )}>
                      <div className={cn(
                        "w-3 h-3 rounded-full shrink-0",
                        getStatusColor(task.status)
                      )} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium truncate">{task.clientName}</span>
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-[10px] px-1.5 shrink-0",
                              task.status === 'done' && "border-emerald-500 text-emerald-600",
                              task.status === 'in_progress' && "border-amber-500 text-amber-600",
                              task.status === 'new' && "border-blue-500 text-blue-600"
                            )}
                          >
                            {getStatusLabel(task.status)}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-2 text-xs text-slate-500 mt-1">
                          <span>{task.services?.[0]?.type || 'خدمة'}</span>
                          {task.taskId && (
                            <>
                              <span>•</span>
                              <span className="font-mono">#{task.taskId}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <ChevronLeft className="h-4 w-4 text-slate-400" />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Legend */}
      <div className="flex flex-wrap gap-3 text-xs text-slate-500">
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded-full bg-blue-500" />
          <span>جديدة</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded-full bg-amber-500" />
          <span>قيد التنفيذ</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded-full bg-purple-500" />
          <span>تم التسليم</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded-full bg-cyan-500" />
          <span>للمراجعة</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded-full bg-emerald-500" />
          <span>مكتملة</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded-full bg-red-500" />
          <span>ملغاة</span>
        </div>
      </div>
    </div>
  );
}

export default TaskCalendar;
