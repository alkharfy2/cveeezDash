'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { 
  collection, query, where, orderBy, onSnapshot, 
  addDoc, updateDoc, doc, Timestamp, getDocs 
} from 'firebase/firestore';
import { Target, Trophy, Info } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useFirestore, useUser } from '@/firebase';
import { Goal, Reward, GOAL_TEMPLATES, GoalType } from '@/lib/types';
import { 
  GoalCard, 
  GoalsSummary, 
  NewGoalDialog, 
  RewardsHistory 
} from '@/components/dashboard/goals';
import { useToast } from '@/hooks/use-toast';

export default function GoalsPage() {
  const db = useFirestore();
  const { user } = useUser();
  const { toast } = useToast();
  
  const [goals, setGoals] = useState<Goal[]>([]);
  const [rewards, setRewards] = useState<Reward[]>([]);
  const [loading, setLoading] = useState(true);
  const [userStats, setUserStats] = useState({
    completedTasks: 0,
    totalRevenue: 0,
    streak: 0,
  });

  // جلب الأهداف
  useEffect(() => {
    if (!db || !user?.uid) return;

    const q = query(
      collection(db, 'goals'),
      where('userId', '==', user.uid),
      orderBy('createdAt', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const goalsData = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as Goal[];
      setGoals(goalsData);
      setLoading(false);
    }, (error) => {
      console.error('Error fetching goals:', error);
      setLoading(false);
    });

    return () => unsubscribe();
  }, [db, user?.uid]);

  // جلب المكافآت
  useEffect(() => {
    if (!db || !user?.uid) return;

    const q = query(
      collection(db, 'rewards'),
      where('userId', '==', user.uid),
      orderBy('claimedAt', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const rewardsData = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as Reward[];
      setRewards(rewardsData);
    }, (error) => {
      console.error('Error fetching rewards:', error);
    });

    return () => unsubscribe();
  }, [db, user?.uid]);

  // جلب إحصائيات المستخدم
  useEffect(() => {
    if (!db || !user?.uid) return;

    const fetchStats = async () => {
      // المهام المكتملة هذا الشهر
      const now = new Date();
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      
      const tasksQuery = query(
        collection(db, 'tasks'),
        where('designerId', '==', user.uid),
        where('status', '==', 'done')
      );

      const tasksSnapshot = await getDocs(tasksQuery);
      let completedTasks = 0;
      let totalRevenue = 0;

      tasksSnapshot.docs.forEach(doc => {
        const task = doc.data();
        const completedAt = task.completedAt?.toDate?.();
        if (completedAt && completedAt >= startOfMonth) {
          completedTasks++;
          // حساب نصيب المصمم (30%)
          const adCostWithVAT = (task.financialTotal - task.financialPaid) * 1.18;
          const netProfit = task.financialPaid - adCostWithVAT;
          totalRevenue += netProfit > 0 ? netProfit * 0.3 : 0;
        }
      });

      setUserStats(prev => ({
        ...prev,
        completedTasks,
        totalRevenue: Math.round(totalRevenue),
      }));
    };

    fetchStats();
  }, [db, user?.uid]);

  // حساب إجمالي المكافآت
  const totalRewards = useMemo(() => {
    return rewards.reduce((sum, r) => sum + r.points, 0);
  }, [rewards]);

  // إنشاء هدف جديد
  const handleCreateGoal = async (templateKey: keyof typeof GOAL_TEMPLATES) => {
    if (!db || !user?.uid) return;

    const template = GOAL_TEMPLATES[templateKey];
    const now = new Date();
    
    // حساب تاريخ الانتهاء
    let endDate: Date;
    if (template.type === 'daily') {
      endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    } else if (template.type === 'weekly') {
      endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
    } else {
      endDate = new Date(now.getFullYear(), now.getMonth() + 1, now.getDate());
    }

    // حساب التقدم الحالي
    let currentProgress = 0;
    if (template.metric === 'tasks_completed') {
      currentProgress = userStats.completedTasks;
    } else if (template.metric === 'revenue_earned') {
      currentProgress = userStats.totalRevenue;
    }

    try {
      await addDoc(collection(db, 'goals'), {
        userId: user.uid,
        type: template.type,
        metric: template.metric,
        target: template.target,
        current: currentProgress,
        reward: template.reward,
        bonusReward: Math.round(template.reward * 0.5), // 50% بونص لتجاوز الهدف
        startDate: Timestamp.now(),
        endDate: Timestamp.fromDate(endDate),
        isCompleted: false,
        createdAt: Timestamp.now(),
      });

      toast({
        title: '🎯 تم إنشاء الهدف',
        description: `هدف "${template.name}" تم إضافته بنجاح`,
      });
    } catch (error) {
      console.error('Error creating goal:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء إنشاء الهدف',
        variant: 'destructive',
      });
    }
  };

  // استلام المكافأة
  const handleClaimReward = async (goalId: string) => {
    if (!db || !user?.uid) return;

    const goal = goals.find(g => g.id === goalId);
    if (!goal || goal.isCompleted) return;

    try {
      // تحديث الهدف
      await updateDoc(doc(db, 'goals', goalId), {
        isCompleted: true,
        completedAt: Timestamp.now(),
      });

      // إنشاء المكافأة
      const totalPoints = goal.reward + (goal.current > goal.target ? (goal.bonusReward || 0) : 0);
      
      await addDoc(collection(db, 'rewards'), {
        userId: user.uid,
        type: 'goal_completion',
        points: totalPoints,
        description: `إتمام هدف: ${goal.metric === 'tasks_completed' ? 'إنجاز المهام' : goal.metric}`,
        goalId: goalId,
        claimedAt: Timestamp.now(),
      });

      // تحديث نقاط المستخدم
      if (user.points && user.id) {
        const userRef = doc(db, 'users', user.id);
        await updateDoc(userRef, {
          'points.totalPoints': (user.points.totalPoints || 0) + totalPoints,
          'points.currentMonthPoints': (user.points.currentMonthPoints || 0) + totalPoints,
        });
      }

      toast({
        title: '🎉 تهانينا!',
        description: `حصلت على ${totalPoints} نقطة`,
      });
    } catch (error) {
      console.error('Error claiming reward:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء استلام المكافأة',
        variant: 'destructive',
      });
    }
  };

  // تصنيف الأهداف
  const activeGoals = goals.filter(g => !g.isCompleted);
  const completedGoals = goals.filter(g => g.isCompleted);
  const dailyGoals = activeGoals.filter(g => g.type === 'daily');
  const weeklyGoals = activeGoals.filter(g => g.type === 'weekly');
  const monthlyGoals = activeGoals.filter(g => g.type === 'monthly');

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-emerald-500 mx-auto mb-4"></div>
          <p className="text-slate-500">جاري تحميل الأهداف...</p>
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
            <Target className="h-7 w-7 text-emerald-500" />
            الأهداف والمكافآت
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            حدد أهدافك وحقق المكافآت
          </p>
        </div>

        <NewGoalDialog 
          onCreateGoal={handleCreateGoal}
          existingGoals={goals}
        />
      </div>

      {/* Info Alert for Admin */}
      {user?.role === 'admin' && (
        <Alert className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
          <Info className="h-4 w-4 text-blue-500" />
          <AlertDescription className="text-blue-700 dark:text-blue-300">
            أنت مدير النظام - هذه الصفحة مصممة للمصممين والمشرفين لتتبع أهدافهم.
            يمكنك إنشاء أهداف تجريبية لاختبار النظام.
          </AlertDescription>
        </Alert>
      )}

      {/* Summary */}
      <GoalsSummary 
        goals={goals}
        totalRewards={totalRewards}
        streak={userStats.streak}
      />

      {/* Goals Tabs */}
      <Tabs defaultValue="active" className="space-y-4">
        <TabsList className="grid w-full max-w-md grid-cols-3 keep-grid">
          <TabsTrigger value="active" className="gap-1">
            <Target className="h-4 w-4" />
            نشطة ({activeGoals.length})
          </TabsTrigger>
          <TabsTrigger value="completed" className="gap-1">
            <Trophy className="h-4 w-4" />
            مكتملة ({completedGoals.length})
          </TabsTrigger>
          <TabsTrigger value="rewards" className="gap-1">
            🎁 المكافآت
          </TabsTrigger>
        </TabsList>

        {/* Active Goals */}
        <TabsContent value="active" className="space-y-6">
          {activeGoals.length === 0 ? (
            <Card>
              <CardContent className="p-4 sm:p-8 text-center text-slate-500">
                <Target className="h-12 w-12 mx-auto mb-2 opacity-20" />
                <p className="font-medium">لا توجد أهداف نشطة</p>
                <p className="text-sm">اضغط على "هدف جديد" لإنشاء هدف</p>
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Daily Goals */}
              {dailyGoals.length > 0 && (
                <div>
                  <h3 className="font-bold mb-3 flex items-center gap-2">
                    ☀️ الأهداف اليومية
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {dailyGoals.map(goal => (
                      <GoalCard 
                        key={goal.id} 
                        goal={goal} 
                        onClaim={handleClaimReward}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Weekly Goals */}
              {weeklyGoals.length > 0 && (
                <div>
                  <h3 className="font-bold mb-3 flex items-center gap-2">
                    📅 الأهداف الأسبوعية
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {weeklyGoals.map(goal => (
                      <GoalCard 
                        key={goal.id} 
                        goal={goal} 
                        onClaim={handleClaimReward}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Monthly Goals */}
              {monthlyGoals.length > 0 && (
                <div>
                  <h3 className="font-bold mb-3 flex items-center gap-2">
                    🗓️ الأهداف الشهرية
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {monthlyGoals.map(goal => (
                      <GoalCard 
                        key={goal.id} 
                        goal={goal} 
                        onClaim={handleClaimReward}
                      />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </TabsContent>

        {/* Completed Goals */}
        <TabsContent value="completed">
          {completedGoals.length === 0 ? (
            <Card>
              <CardContent className="p-4 sm:p-8 text-center text-slate-500">
                <Trophy className="h-12 w-12 mx-auto mb-2 opacity-20" />
                <p className="font-medium">لا توجد أهداف مكتملة بعد</p>
                <p className="text-sm">أكمل أهدافك لتظهر هنا!</p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {completedGoals.map(goal => (
                <GoalCard key={goal.id} goal={goal} />
              ))}
            </div>
          )}
        </TabsContent>

        {/* Rewards History */}
        <TabsContent value="rewards">
          <RewardsHistory rewards={rewards} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
