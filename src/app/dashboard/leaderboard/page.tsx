'use client';

import React, { useMemo } from 'react';
import { useUser, useCollection, useFirestore } from '@/firebase';
import { collection, query, where } from 'firebase/firestore';
import { User, Task, LEVEL_THRESHOLDS, BADGES } from '@/lib/types';
import { Leaderboard, getLevelFromPoints } from '@/components/dashboard/leaderboard';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { 
  Trophy, 
  Users, 
  Star, 
  Award,
  Flame,
  Target,
  TrendingUp,
  Crown
} from 'lucide-react';

export default function LeaderboardPage() {
  const { user: authUser } = useUser();
  const firestore = useFirestore();

  // جلب بيانات المستخدم الحالي من Firestore للحصول على role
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

  // جلب كل المهام
  const tasksQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'tasks'), where('status', '==', 'done'));
  }, [firestore]);

  const { data: tasks, loading: tasksLoading } = useCollection<Task>(tasksQuery);

  // حساب الإحصائيات لكل مستخدم
  const usersWithStats = useMemo(() => {
    if (!users || !tasks) return [];

    return users.map(user => {
      // حساب المهام المكتملة
      const userTasks = tasks.filter(t => 
        (user.role === 'designer' && t.designerId === user.uid) ||
        (user.role === 'moderator' && t.moderatorId === user.uid)
      );

      const totalTasksCompleted = userTasks.length;
      const totalEarnings = userTasks.reduce((sum, t) => sum + (t.financialPaid || 0), 0);

      // إذا لم يكن لديه نقاط محفوظة، نحسب نقاط تقريبية من المهام
      const estimatedPoints = user.points?.totalPoints || (totalTasksCompleted * 10);
      const level = user.points?.level || getLevelFromPoints(estimatedPoints);

      return {
        ...user,
        totalTasksCompleted,
        totalEarnings,
        points: user.points || {
          totalPoints: estimatedPoints,
          currentMonthPoints: 0,
          level,
          tasksCompleted: totalTasksCompleted,
          onTimeDeliveries: 0,
          perfectRatings: 0,
          streak: 0,
          badges: []
        }
      };
    });
  }, [users, tasks]);

  // فصل المصممين والمودريتور
  const designers = usersWithStats.filter(u => u.role === 'designer');
  const moderators = usersWithStats.filter(u => u.role === 'moderator');
  const allStaff = usersWithStats.filter(u => u.role === 'designer' || u.role === 'moderator');

  // إحصائيات عامة
  const stats = useMemo(() => {
    const totalPoints = allStaff.reduce((sum, u) => sum + (u.points?.totalPoints || 0), 0);
    const totalTasks = allStaff.reduce((sum, u) => sum + (u.totalTasksCompleted || 0), 0);
    const topPerformer = allStaff.sort((a, b) => 
      (b.points?.totalPoints || 0) - (a.points?.totalPoints || 0)
    )[0];
    const averageLevel = allStaff.length > 0 
      ? Math.round(allStaff.reduce((sum, u) => sum + (u.points?.totalPoints || 0), 0) / allStaff.length)
      : 0;

    return { totalPoints, totalTasks, topPerformer, averageLevel };
  }, [allStaff]);

  if (usersLoading || tasksLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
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
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl md:text-3xl font-bold flex items-center gap-2">
            <Trophy className="h-8 w-8 text-yellow-500" />
            لوحة المتصدرين
          </h1>
          <p className="text-muted-foreground mt-1">
            تتبع أداء الفريق والمنافسة للوصول للقمة 🏆
          </p>
        </div>
      </div>

      {/* ملاحظة للأدمن */}
      {currentUser?.role === 'admin' && (
        <Card className="border-blue-200 bg-blue-50 dark:bg-blue-950/20 dark:border-blue-900">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 dark:bg-blue-900 rounded-full">
                <Crown className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <p className="font-medium text-blue-800 dark:text-blue-200">أنت مدير النظام</p>
                <p className="text-sm text-blue-600 dark:text-blue-400">
                  لوحة المتصدرين مخصصة للمصممين والمودريتور. الأرقام أدناه تمثل إحصائيات الفريق الإجمالية.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* إحصائيات الفريق */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">إجمالي نقاط الفريق</p>
                <p className="text-2xl font-bold text-primary">{stats.totalPoints.toLocaleString()}</p>
              </div>
              <Star className="h-8 w-8 text-yellow-500" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">إجمالي المهام المكتملة</p>
                <p className="text-2xl font-bold text-green-600">{stats.totalTasks.toLocaleString()}</p>
              </div>
              <Target className="h-8 w-8 text-green-500" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">عدد الفريق</p>
                <p className="text-2xl font-bold text-blue-600">{allStaff.length}</p>
              </div>
              <Users className="h-8 w-8 text-blue-500" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">المتصدر</p>
                <p className="text-lg font-bold truncate">{stats.topPerformer?.name?.split(' ')[0] || '-'}</p>
              </div>
              <Crown className="h-8 w-8 text-amber-500" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* شرح المستويات */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Award className="h-5 w-5" />
            نظام المستويات
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {Object.entries(LEVEL_THRESHOLDS).map(([level, info]) => (
              <div 
                key={level}
                className={`p-3 rounded-lg text-center border ${
                  level === 'master' 
                    ? 'bg-gradient-to-r from-yellow-400 to-amber-500 text-white' 
                    : 'bg-accent'
                }`}
              >
                <p className="font-bold text-lg">{info.titleAr}</p>
                <p className={`text-xs ${level === 'master' ? 'text-white/80' : 'text-muted-foreground'}`}>
                  {info.min.toLocaleString()}+ نقطة
                </p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* شرح الشارات */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Award className="h-5 w-5" />
            شارات الإنجاز
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
            {Object.values(BADGES).map((badge) => (
              <div 
                key={badge.id}
                className="p-3 rounded-lg bg-accent flex items-center gap-2"
              >
                <span className="text-2xl">{badge.icon}</span>
                <div>
                  <p className="font-medium text-sm">{badge.name}</p>
                  <p className="text-xs text-muted-foreground">{badge.description}</p>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* لوحة المتصدرين */}
      <Tabs defaultValue="all" className="w-full">
        <TabsList className="grid w-full grid-cols-3 mb-4 keep-grid">
          <TabsTrigger value="all" className="flex items-center gap-1">
            <Users className="h-4 w-4" />
            الجميع ({allStaff.length})
          </TabsTrigger>
          <TabsTrigger value="designers" className="flex items-center gap-1">
            🎨 المصممين ({designers.length})
          </TabsTrigger>
          <TabsTrigger value="moderators" className="flex items-center gap-1">
            📱 المودريتور ({moderators.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="all">
          <Leaderboard 
            users={allStaff} 
            currentUserId={currentUser?.uid}
            title="ترتيب الفريق"
            showTabs={true}
            maxUsers={20}
          />
        </TabsContent>

        <TabsContent value="designers">
          <Leaderboard 
            users={designers} 
            currentUserId={currentUser?.uid}
            title="ترتيب المصممين"
            showTabs={true}
            maxUsers={20}
          />
        </TabsContent>

        <TabsContent value="moderators">
          <Leaderboard 
            users={moderators} 
            currentUserId={currentUser?.uid}
            title="ترتيب المودريتور"
            showTabs={true}
            maxUsers={20}
          />
        </TabsContent>
      </Tabs>

      {/* كيفية كسب النقاط */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-green-500" />
            كيف تكسب النقاط؟
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 bg-green-50 dark:bg-green-950/20 rounded-lg border border-green-200 dark:border-green-900">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">✅</span>
                <span className="font-bold text-green-700 dark:text-green-400">+10 نقاط</span>
              </div>
              <p className="text-sm text-muted-foreground">إكمال مهمة</p>
            </div>
            
            <div className="p-4 bg-blue-50 dark:bg-blue-950/20 rounded-lg border border-blue-200 dark:border-blue-900">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">⏰</span>
                <span className="font-bold text-blue-700 dark:text-blue-400">+5 نقاط</span>
              </div>
              <p className="text-sm text-muted-foreground">تسليم في الموعد</p>
            </div>
            
            <div className="p-4 bg-purple-50 dark:bg-purple-950/20 rounded-lg border border-purple-200 dark:border-purple-900">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">🚀</span>
                <span className="font-bold text-purple-700 dark:text-purple-400">+10 نقاط</span>
              </div>
              <p className="text-sm text-muted-foreground">تسليم مبكر</p>
            </div>
            
            <div className="p-4 bg-yellow-50 dark:bg-yellow-950/20 rounded-lg border border-yellow-200 dark:border-yellow-900">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">⭐</span>
                <span className="font-bold text-yellow-700 dark:text-yellow-400">+15 نقاط</span>
              </div>
              <p className="text-sm text-muted-foreground">تقييم ممتاز من العميل</p>
            </div>
            
            <div className="p-4 bg-orange-50 dark:bg-orange-950/20 rounded-lg border border-orange-200 dark:border-orange-900">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">🔥</span>
                <span className="font-bold text-orange-700 dark:text-orange-400">+2 نقاط/يوم</span>
              </div>
              <p className="text-sm text-muted-foreground">مكافأة الاستمرارية</p>
            </div>
            
            <div className="p-4 bg-cyan-50 dark:bg-cyan-950/20 rounded-lg border border-cyan-200 dark:border-cyan-900">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">🌅</span>
                <span className="font-bold text-cyan-700 dark:text-cyan-400">+3 نقاط</span>
              </div>
              <p className="text-sm text-muted-foreground">أول مهمة في اليوم</p>
            </div>
            
            <div className="p-4 bg-emerald-50 dark:bg-emerald-950/20 rounded-lg border border-emerald-200 dark:border-emerald-900">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">💎</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">+5 نقاط</span>
              </div>
              <p className="text-sm text-muted-foreground">مهمة بقيمة عالية (&gt;500 ج)</p>
            </div>
            
            <div className="p-4 bg-pink-50 dark:bg-pink-950/20 rounded-lg border border-pink-200 dark:border-pink-900">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">👥</span>
                <span className="font-bold text-pink-700 dark:text-pink-400">+20 نقاط</span>
              </div>
              <p className="text-sm text-muted-foreground">إحالة عميل جديد</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
