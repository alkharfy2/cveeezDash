'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { 
  Target, Trophy, Flame, Gift, CheckCircle2, Clock, 
  TrendingUp, Star, Zap, Calendar, Award, Plus 
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { Goal, GoalType, GOAL_TEMPLATES, Reward } from '@/lib/types';
import { Timestamp } from 'firebase/firestore';

// دالة لحساب الوقت المتبقي
const getTimeRemaining = (endDate: Timestamp | Date) => {
  const end = endDate instanceof Timestamp ? endDate.toDate() : endDate;
  const now = new Date();
  const diff = end.getTime() - now.getTime();
  
  if (diff <= 0) return { expired: true, text: 'انتهى' };
  
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
  const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
  
  if (days > 0) return { expired: false, text: `${days} يوم ${hours} ساعة` };
  if (hours > 0) return { expired: false, text: `${hours} ساعة ${minutes} دقيقة` };
  return { expired: false, text: `${minutes} دقيقة` };
};

// دالة لنوع الهدف
const getGoalTypeInfo = (type: GoalType) => {
  const info = {
    daily: { label: 'يومي', color: 'bg-amber-500', bgColor: 'bg-amber-50 dark:bg-amber-900/20', icon: '☀️' },
    weekly: { label: 'أسبوعي', color: 'bg-blue-500', bgColor: 'bg-blue-50 dark:bg-blue-900/20', icon: '📅' },
    monthly: { label: 'شهري', color: 'bg-purple-500', bgColor: 'bg-purple-50 dark:bg-purple-900/20', icon: '🗓️' },
  };
  return info[type];
};

// دالة للمقياس
const getMetricInfo = (metric: string) => {
  const info: Record<string, { label: string; unit: string; icon: string }> = {
    tasks_completed: { label: 'مهام مكتملة', unit: 'مهمة', icon: '✅' },
    revenue_earned: { label: 'إيرادات', unit: 'جنيه', icon: '💰' },
    hours_worked: { label: 'ساعات العمل', unit: 'ساعة', icon: '⏱️' },
    on_time_delivery: { label: 'التسليم في الوقت', unit: '%', icon: '⚡' },
    quality_rating: { label: 'جودة العمل', unit: '%', icon: '✨' },
  };
  return info[metric] || { label: metric, unit: '', icon: '📊' };
};

interface GoalCardProps {
  goal: Goal;
  onClaim?: (goalId: string) => void;
}

// بطاقة الهدف
export function GoalCard({ goal, onClaim }: GoalCardProps) {
  const typeInfo = getGoalTypeInfo(goal.type);
  const metricInfo = getMetricInfo(goal.metric);
  const progress = Math.min((goal.current / goal.target) * 100, 100);
  const timeRemaining = getTimeRemaining(goal.endDate);
  const isComplete = goal.current >= goal.target;
  const exceededTarget = goal.current > goal.target;

  return (
    <Card className={cn(
      "relative overflow-hidden transition-all duration-300",
      isComplete && !goal.isCompleted && "ring-2 ring-emerald-500 shadow-lg shadow-emerald-500/20",
      goal.isCompleted && "opacity-75"
    )}>
      {/* Completion Badge */}
      {goal.isCompleted && (
        <div className="absolute top-2 left-2">
          <Badge className="bg-emerald-500 text-white">
            <CheckCircle2 className="h-3 w-3 ml-1" />
            تم الاستلام
          </Badge>
        </div>
      )}

      {/* Type Badge */}
      <div className="absolute top-2 right-2">
        <Badge variant="outline" className={cn("text-xs", typeInfo.bgColor)}>
          {typeInfo.icon} {typeInfo.label}
        </Badge>
      </div>

      <CardContent className="pt-12 pb-4">
        {/* Goal Info */}
        <div className="text-center mb-4">
          <div className="text-3xl mb-2">{metricInfo.icon}</div>
          <h3 className="font-bold text-lg">{metricInfo.label}</h3>
          <p className="text-sm text-slate-500">
            {goal.current.toLocaleString()} / {goal.target.toLocaleString()} {metricInfo.unit}
          </p>
        </div>

        {/* Progress Bar */}
        <div className="mb-4">
          <Progress 
            value={progress} 
            className={cn(
              "h-3",
              isComplete ? "[&>div]:bg-emerald-500" : "[&>div]:bg-amber-500"
            )} 
          />
          <div className="flex justify-between mt-1 text-xs text-slate-500">
            <span>{Math.round(progress)}%</span>
            {!timeRemaining.expired && (
              <span className="flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {timeRemaining.text}
              </span>
            )}
          </div>
        </div>

        {/* Reward */}
        <div className="flex items-center justify-center gap-2 mb-3">
          <Gift className="h-4 w-4 text-amber-500" />
          <span className="font-bold text-amber-600 dark:text-amber-400">
            +{goal.reward} نقطة
          </span>
          {exceededTarget && goal.bonusReward && (
            <Badge variant="secondary" className="text-xs bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300">
              +{goal.bonusReward} بونص
            </Badge>
          )}
        </div>

        {/* Claim Button */}
        {isComplete && !goal.isCompleted && onClaim && (
          <Button 
            onClick={() => onClaim(goal.id)}
            className="w-full bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600"
          >
            <Trophy className="h-4 w-4 ml-2" />
            استلم المكافأة
          </Button>
        )}

        {goal.isCompleted && (
          <div className="text-center text-sm text-slate-500">
            تم استلام المكافأة ✓
          </div>
        )}

        {!isComplete && timeRemaining.expired && (
          <div className="text-center text-sm text-red-500">
            انتهى الوقت - لم يتم تحقيق الهدف
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface GoalsSummaryProps {
  goals: Goal[];
  totalRewards: number;
  streak: number;
}

// ملخص الأهداف
export function GoalsSummary({ goals, totalRewards, streak }: GoalsSummaryProps) {
  const activeGoals = goals.filter(g => !g.isCompleted && getTimeRemaining(g.endDate).expired === false);
  const completedGoals = goals.filter(g => g.isCompleted);
  const pendingClaim = goals.filter(g => g.current >= g.target && !g.isCompleted);

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <Card className="bg-gradient-to-br from-blue-50 to-cyan-50 dark:from-blue-900/20 dark:to-cyan-900/20 border-blue-200 dark:border-blue-800">
        <CardContent className="p-4 text-center">
          <Target className="h-6 w-6 mx-auto mb-1 text-blue-500" />
          <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">{activeGoals.length}</div>
          <div className="text-xs text-blue-600/80 dark:text-blue-400/80">أهداف نشطة</div>
        </CardContent>
      </Card>

      <Card className="bg-gradient-to-br from-emerald-50 to-green-50 dark:from-emerald-900/20 dark:to-green-900/20 border-emerald-200 dark:border-emerald-800">
        <CardContent className="p-4 text-center">
          <Trophy className="h-6 w-6 mx-auto mb-1 text-emerald-500" />
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{completedGoals.length}</div>
          <div className="text-xs text-emerald-600/80 dark:text-emerald-400/80">أهداف محققة</div>
        </CardContent>
      </Card>

      <Card className="bg-gradient-to-br from-amber-50 to-orange-50 dark:from-amber-900/20 dark:to-orange-900/20 border-amber-200 dark:border-amber-800">
        <CardContent className="p-4 text-center">
          <Gift className="h-6 w-6 mx-auto mb-1 text-amber-500" />
          <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">{totalRewards.toLocaleString()}</div>
          <div className="text-xs text-amber-600/80 dark:text-amber-400/80">نقاط مكتسبة</div>
        </CardContent>
      </Card>

      <Card className="bg-gradient-to-br from-red-50 to-rose-50 dark:from-red-900/20 dark:to-rose-900/20 border-red-200 dark:border-red-800">
        <CardContent className="p-4 text-center">
          <Flame className="h-6 w-6 mx-auto mb-1 text-red-500" />
          <div className="text-2xl font-bold text-red-600 dark:text-red-400">{streak}</div>
          <div className="text-xs text-red-600/80 dark:text-red-400/80">أيام متتالية</div>
        </CardContent>
      </Card>

      {/* Pending Claims Alert */}
      {pendingClaim.length > 0 && (
        <Card className="col-span-2 sm:col-span-4 bg-gradient-to-r from-purple-500 to-pink-500 text-white border-0">
          <CardContent className="p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="bg-white/20 p-2 rounded-lg">
                <Award className="h-6 w-6" />
              </div>
              <div>
                <div className="font-bold">لديك {pendingClaim.length} مكافآت جاهزة للاستلام!</div>
                <div className="text-sm text-white/80">اضغط على الهدف لاستلام المكافأة</div>
              </div>
            </div>
            <Zap className="h-8 w-8 animate-pulse" />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

interface NewGoalDialogProps {
  onCreateGoal: (template: keyof typeof GOAL_TEMPLATES) => void;
  existingGoals: Goal[];
}

// نافذة إنشاء هدف جديد
export function NewGoalDialog({ onCreateGoal, existingGoals }: NewGoalDialogProps) {
  const [open, setOpen] = useState(false);
  const [selectedType, setSelectedType] = useState<GoalType>('daily');

  const templates = Object.entries(GOAL_TEMPLATES).filter(([_, t]) => t.type === selectedType);

  // التحقق من الأهداف الموجودة
  const isGoalActive = (templateKey: string) => {
    const template = GOAL_TEMPLATES[templateKey as keyof typeof GOAL_TEMPLATES];
    return existingGoals.some(g => 
      g.metric === template.metric && 
      g.target === template.target && 
      g.type === template.type &&
      !g.isCompleted &&
      !getTimeRemaining(g.endDate).expired
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="bg-gradient-to-r from-emerald-500 to-teal-500">
          <Plus className="h-4 w-4 ml-2" />
          هدف جديد
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-[95vw] sm:max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Target className="h-5 w-5 text-emerald-500" />
            اختر هدفاً جديداً
          </DialogTitle>
          <DialogDescription>
            حدد نوع الهدف ثم اختر الهدف الذي تريد تحقيقه
          </DialogDescription>
        </DialogHeader>

        {/* Type Tabs */}
        <div className="flex gap-2 mb-4">
          {(['daily', 'weekly', 'monthly'] as GoalType[]).map(type => {
            const info = getGoalTypeInfo(type);
            return (
              <Button
                key={type}
                variant={selectedType === type ? 'default' : 'outline'}
                onClick={() => setSelectedType(type)}
                className={cn(selectedType === type && info.color)}
              >
                {info.icon} {info.label}
              </Button>
            );
          })}
        </div>

        {/* Templates Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {templates.map(([key, template]) => {
            const isActive = isGoalActive(key);
            return (
              <Card 
                key={key}
                className={cn(
                  "cursor-pointer transition-all hover:shadow-md",
                  isActive && "opacity-50 cursor-not-allowed"
                )}
                onClick={() => {
                  if (!isActive) {
                    onCreateGoal(key as keyof typeof GOAL_TEMPLATES);
                    setOpen(false);
                  }
                }}
              >
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <div className="text-2xl">{template.icon}</div>
                    <div className="flex-1">
                      <div className="font-bold">{template.name}</div>
                      <div className="text-sm text-slate-500">
                        الهدف: {template.target.toLocaleString()}
                      </div>
                      <div className="flex items-center gap-1 mt-1 text-amber-600">
                        <Gift className="h-3 w-3" />
                        <span className="text-sm font-medium">+{template.reward} نقطة</span>
                      </div>
                    </div>
                    {isActive && (
                      <Badge variant="secondary" className="text-xs">
                        نشط
                      </Badge>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// قائمة المكافآت الأخيرة
interface RewardsHistoryProps {
  rewards: Reward[];
}

export function RewardsHistory({ rewards }: RewardsHistoryProps) {
  if (rewards.length === 0) {
    return (
      <Card>
        <CardContent className="p-4 sm:p-8 text-center text-slate-500">
          <Gift className="h-12 w-12 mx-auto mb-2 opacity-20" />
          <p>لا توجد مكافآت بعد</p>
          <p className="text-sm">أكمل أهدافك لتحصل على المكافآت!</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Star className="h-4 w-4 text-amber-500" />
          آخر المكافآت
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {rewards.slice(0, 10).map((reward) => (
          <div 
            key={reward.id}
            className="flex items-center justify-between p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50"
          >
            <div className="flex items-center gap-3">
              <div className={cn(
                "w-8 h-8 rounded-full flex items-center justify-center text-white",
                reward.type === 'goal_completion' && "bg-emerald-500",
                reward.type === 'streak_bonus' && "bg-red-500",
                reward.type === 'performance_bonus' && "bg-blue-500",
                reward.type === 'special_achievement' && "bg-purple-500"
              )}>
                {reward.type === 'goal_completion' && <Trophy className="h-4 w-4" />}
                {reward.type === 'streak_bonus' && <Flame className="h-4 w-4" />}
                {reward.type === 'performance_bonus' && <TrendingUp className="h-4 w-4" />}
                {reward.type === 'special_achievement' && <Award className="h-4 w-4" />}
              </div>
              <div>
                <div className="font-medium text-sm">{reward.description}</div>
                <div className="text-xs text-slate-500">
                  {reward.claimedAt?.toDate?.().toLocaleDateString('ar-EG')}
                </div>
              </div>
            </div>
            <Badge className="bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
              +{reward.points}
            </Badge>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export default GoalCard;
