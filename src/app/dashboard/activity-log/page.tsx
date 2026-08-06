'use client';

import { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { 
  Activity as ActivityIcon, 
  Search, 
  Filter, 
  RefreshCw,
  Clock,
  User,
  FileText,
  CreditCard,
  MessageSquare,
  Target,
  Gift,
  Zap,
  ChevronLeft,
  ChevronRight,
  Calendar,
} from 'lucide-react';
import { useFirestore } from '@/firebase';
import { collection, query, orderBy, limit, onSnapshot, where, startAfter, getDocs, Timestamp } from 'firebase/firestore';
import { ACTIVITY_METADATA, type Activity, type ActivityType } from '@/lib/activity-logger';
import { formatDistanceToNow } from 'date-fns';
import { ar } from 'date-fns/locale';
import Link from 'next/link';

const ITEMS_PER_PAGE = 30;

// Activity type filter options
const activityTypeFilters: { value: ActivityType | 'all'; label: string }[] = [
  { value: 'all', label: 'جميع الأنشطة' },
  { value: 'task_created', label: 'إنشاء مهام' },
  { value: 'task_status_changed', label: 'تغيير حالة' },
  { value: 'task_completed', label: 'إكمال مهام' },
  { value: 'task_assigned', label: 'تعيين مهام' },
  { value: 'payment_received', label: 'استلام دفعات' },
  { value: 'comment_added', label: 'تعليقات' },
  { value: 'bulk_action', label: 'إجراءات جماعية' },
  { value: 'goal_completed', label: 'إكمال أهداف' },
];

export default function ActivityLogPage() {
  const firestore = useFirestore();
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<ActivityType | 'all'>('all');
  const [dateFilter, setDateFilter] = useState<'all' | 'today' | 'week' | 'month'>('all');

  // Fetch activities
  useEffect(() => {
    if (!firestore) return;

    setLoading(true);

    let q = query(
      collection(firestore, 'activities'),
      orderBy('createdAt', 'desc'),
      limit(100)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const data = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
      })) as Activity[];
      setActivities(data);
      setLoading(false);
    }, (error) => {
      console.error('Error fetching activities:', error);
      setLoading(false);
    });

    return () => unsubscribe();
  }, [firestore]);

  // Filter activities
  const filteredActivities = useMemo(() => {
    return activities.filter(activity => {
      // Type filter
      if (typeFilter !== 'all' && activity.type !== typeFilter) {
        return false;
      }

      // Date filter
      if (dateFilter !== 'all') {
        const activityDate = activity.createdAt?.toDate?.() || new Date(activity.createdAt);
        const now = new Date();
        
        if (dateFilter === 'today') {
          const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
          if (activityDate < today) return false;
        } else if (dateFilter === 'week') {
          const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          if (activityDate < weekAgo) return false;
        } else if (dateFilter === 'month') {
          const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
          if (activityDate < monthAgo) return false;
        }
      }

      // Search filter
      if (searchQuery) {
        const search = searchQuery.toLowerCase();
        return (
          activity.title?.toLowerCase().includes(search) ||
          activity.description?.toLowerCase().includes(search) ||
          activity.userName?.toLowerCase().includes(search) ||
          activity.entityName?.toLowerCase().includes(search)
        );
      }

      return true;
    });
  }, [activities, typeFilter, dateFilter, searchQuery]);

  // Group activities by date
  const groupedActivities = useMemo(() => {
    const groups: Record<string, Activity[]> = {};
    
    filteredActivities.forEach(activity => {
      const date = activity.createdAt?.toDate?.() || new Date(activity.createdAt);
      const dateKey = date.toLocaleDateString('ar-EG', { 
        year: 'numeric', 
        month: 'long', 
        day: 'numeric' 
      });
      
      if (!groups[dateKey]) {
        groups[dateKey] = [];
      }
      groups[dateKey].push(activity);
    });

    return groups;
  }, [filteredActivities]);

  // Stats
  const stats = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const todayActivities = activities.filter(a => {
      const date = a.createdAt?.toDate?.() || new Date(a.createdAt);
      return date >= today;
    });

    return {
      // القايمة محمّلة بحد limit(100)، فالعدّاد ده «آخر 100» مش إجمالي فعلي —
      // كان معروض تحت مسمى «إجمالي الأنشطة» فبيقرا 100 للأبد. الواجهة بتوضّح كده.
      total: activities.length,
      totalIsCapped: activities.length >= 100,
      today: todayActivities.length,
      tasks: activities.filter(a => a.type.startsWith('task_')).length,
      payments: activities.filter(a => a.type.startsWith('payment_')).length,
    };
  }, [activities]);

  const formatTime = (timestamp: any) => {
    if (!timestamp) return '';
    const date = timestamp.toDate?.() || new Date(timestamp);
    return formatDistanceToNow(date, { addSuffix: true, locale: ar });
  };

  const getActivityIcon = (type: ActivityType) => {
    const iconMap: Record<string, React.ReactNode> = {
      task_: <FileText className="h-4 w-4" />,
      payment_: <CreditCard className="h-4 w-4" />,
      comment_: <MessageSquare className="h-4 w-4" />,
      goal_: <Target className="h-4 w-4" />,
      reward_: <Gift className="h-4 w-4" />,
      bulk_: <Zap className="h-4 w-4" />,
      user_: <User className="h-4 w-4" />,
    };

    for (const [prefix, icon] of Object.entries(iconMap)) {
      if (type.startsWith(prefix)) return icon;
    }
    return <ActivityIcon className="h-4 w-4" />;
  };

  if (loading) {
    return (
      <div className="p-4 md:p-6 space-y-6">
        <div className="flex items-center justify-between">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-10 w-32" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-[500px]" />
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold flex items-center gap-2">
            <ActivityIcon className="h-7 w-7 text-primary" />
            سجل النشاطات
          </h1>
          <p className="text-muted-foreground mt-1">
            تتبع جميع الأحداث والتغييرات في النظام
          </p>
        </div>
        <Button variant="outline" onClick={() => window.location.reload()}>
          <RefreshCw className="h-4 w-4 ml-2" />
          تحديث
        </Button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-blue-100">
                <ActivityIcon className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats.totalIsCapped ? `${stats.total}+` : stats.total}</p>
                <p className="text-xs text-muted-foreground">{stats.totalIsCapped ? 'آخر 100 نشاط' : 'إجمالي الأنشطة'}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-green-100">
                <Clock className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats.today}</p>
                <p className="text-xs text-muted-foreground">أنشطة اليوم</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-purple-100">
                <FileText className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats.tasks}</p>
                <p className="text-xs text-muted-foreground">أنشطة المهام</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-emerald-100">
                <CreditCard className="h-5 w-5 text-emerald-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats.payments}</p>
                <p className="text-xs text-muted-foreground">أنشطة الدفع</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="بحث في الأنشطة..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pr-10"
              />
            </div>

            <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as any)}>
              <SelectTrigger className="w-full md:w-[180px]">
                <SelectValue placeholder="نوع النشاط" />
              </SelectTrigger>
              <SelectContent>
                {activityTypeFilters.map(filter => (
                  <SelectItem key={filter.value} value={filter.value}>
                    {filter.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={dateFilter} onValueChange={(v) => setDateFilter(v as any)}>
              <SelectTrigger className="w-full md:w-[150px]">
                <SelectValue placeholder="الفترة" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل الأوقات</SelectItem>
                <SelectItem value="today">اليوم</SelectItem>
                <SelectItem value="week">آخر أسبوع</SelectItem>
                <SelectItem value="month">آخر شهر</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Activity List */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <span>الأنشطة ({filteredActivities.length})</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {filteredActivities.length === 0 ? (
            <div className="text-center py-12">
              <ActivityIcon className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
              <p className="text-muted-foreground">لا توجد أنشطة</p>
              <p className="text-sm text-muted-foreground mt-1">
                ستظهر هنا جميع الأحداث عند حدوثها
              </p>
            </div>
          ) : (
            <ScrollArea className="h-[400px] sm:h-[600px]">
              <div className="space-y-6">
                {Object.entries(groupedActivities).map(([date, dayActivities]) => (
                  <div key={date}>
                    <div className="sticky top-0 bg-background/95 backdrop-blur py-2 mb-3">
                      <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                        <Calendar className="h-4 w-4" />
                        {date}
                        <Badge variant="secondary" className="text-xs">
                          {dayActivities.length}
                        </Badge>
                      </div>
                    </div>

                    <div className="space-y-3">
                      {dayActivities.map((activity) => {
                        const meta = ACTIVITY_METADATA[activity.type];
                        
                        return (
                          <div
                            key={activity.id}
                            className="flex items-start gap-3 p-3 rounded-lg border bg-card hover:bg-muted/50 transition-colors"
                          >
                            {/* Icon */}
                            <div className={`p-2 rounded-lg ${meta?.color || 'bg-gray-100'}`}>
                              <span className="text-lg">{meta?.icon || '📌'}</span>
                            </div>

                            {/* Content */}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <p className="font-medium">{activity.title}</p>
                                  <p className="text-sm text-muted-foreground mt-0.5">
                                    {activity.description}
                                  </p>
                                </div>
                                <span className="text-xs text-muted-foreground whitespace-nowrap shrink-0">
                                  {formatTime(activity.createdAt)}
                                </span>
                              </div>

                              {/* Meta info */}
                              <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                                <span className="flex items-center gap-1">
                                  <User className="h-3 w-3" />
                                  {activity.userName}
                                </span>
                                {activity.entityId && activity.entityType === 'task' && (
                                  <Link
                                    href={`/dashboard/tasks/${activity.entityId}`}
                                    className="text-primary hover:underline"
                                  >
                                    عرض المهمة
                                  </Link>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
