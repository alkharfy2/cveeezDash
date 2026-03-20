'use client';

import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { 
  Trophy, 
  Medal, 
  Award, 
  Star, 
  TrendingUp,
  Flame,
  Crown,
  Zap
} from 'lucide-react';
import { User, LEVEL_THRESHOLDS, UserLevel, BADGES } from '@/lib/types';
import { cn } from '@/lib/utils';

interface LeaderboardUser extends User {
  rank?: number;
  totalTasksCompleted?: number;
  totalEarnings?: number;
}

interface LeaderboardProps {
  users: LeaderboardUser[];
  currentUserId?: string;
  title?: string;
  showTabs?: boolean;
  maxUsers?: number;
}

// دالة للحصول على المستوى بناءً على النقاط
export function getLevelFromPoints(points: number): UserLevel {
  if (points >= LEVEL_THRESHOLDS.master.min) return 'master';
  if (points >= LEVEL_THRESHOLDS.expert.min) return 'expert';
  if (points >= LEVEL_THRESHOLDS.senior.min) return 'senior';
  if (points >= LEVEL_THRESHOLDS.mid.min) return 'mid';
  if (points >= LEVEL_THRESHOLDS.junior.min) return 'junior';
  return 'beginner';
}

// دالة لحساب التقدم للمستوى التالي
export function getProgressToNextLevel(points: number): { current: number; next: number; progress: number } {
  const currentLevel = getLevelFromPoints(points);
  const levels: UserLevel[] = ['beginner', 'junior', 'mid', 'senior', 'expert', 'master'];
  const currentIndex = levels.indexOf(currentLevel);
  
  if (currentLevel === 'master') {
    return { current: points, next: LEVEL_THRESHOLDS.master.min, progress: 100 };
  }
  
  const nextLevel = levels[currentIndex + 1];
  const currentMin = LEVEL_THRESHOLDS[currentLevel].min;
  const nextMin = LEVEL_THRESHOLDS[nextLevel].min;
  
  const progress = ((points - currentMin) / (nextMin - currentMin)) * 100;
  
  return { current: points, next: nextMin, progress: Math.min(progress, 100) };
}

// ألوان المستويات
const levelColors: Record<UserLevel, string> = {
  beginner: 'bg-gray-100 text-gray-800 border-gray-300',
  junior: 'bg-green-100 text-green-800 border-green-300',
  mid: 'bg-blue-100 text-blue-800 border-blue-300',
  senior: 'bg-purple-100 text-purple-800 border-purple-300',
  expert: 'bg-orange-100 text-orange-800 border-orange-300',
  master: 'bg-gradient-to-r from-yellow-400 to-amber-500 text-white border-yellow-500',
};

// أيقونات المراكز
const rankIcons: Record<number, React.ReactNode> = {
  1: <Crown className="h-6 w-6 text-yellow-500" />,
  2: <Medal className="h-6 w-6 text-gray-400" />,
  3: <Award className="h-6 w-6 text-amber-600" />,
};

// مكون بطاقة المستخدم في الليدربورد
function LeaderboardCard({ 
  user, 
  rank, 
  isCurrentUser 
}: { 
  user: LeaderboardUser; 
  rank: number; 
  isCurrentUser: boolean;
}) {
  const points = user.points?.totalPoints || 0;
  const level = user.points?.level || getLevelFromPoints(points);
  const levelInfo = LEVEL_THRESHOLDS[level];
  const progressInfo = getProgressToNextLevel(points);
  const streak = user.points?.streak || 0;
  const badges = user.points?.badges || [];

  return (
    <div
      className={cn(
        'flex items-center gap-2 sm:gap-4 p-3 sm:p-4 rounded-lg transition-all duration-200',
        isCurrentUser 
          ? 'bg-primary/10 border-2 border-primary ring-2 ring-primary/20' 
          : 'bg-card hover:bg-accent/50',
        rank <= 3 && 'border-l-4',
        rank === 1 && 'border-l-yellow-500',
        rank === 2 && 'border-l-gray-400',
        rank === 3 && 'border-l-amber-600'
      )}
    >
      {/* الترتيب */}
      <div className="flex-shrink-0 w-10 h-10 flex items-center justify-center">
        {rank <= 3 ? (
          rankIcons[rank]
        ) : (
          <span className="text-lg font-bold text-muted-foreground">#{rank}</span>
        )}
      </div>

      {/* الصورة */}
      <Avatar className="h-10 w-10 sm:h-12 sm:w-12 border-2 border-background shadow-md">
        <AvatarImage src={user.photoURL} alt={user.name} />
        <AvatarFallback className="bg-primary/10 text-primary font-semibold">
          {user.name?.charAt(0)?.toUpperCase() || '?'}
        </AvatarFallback>
      </Avatar>

      {/* المعلومات */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-semibold truncate">{user.name}</span>
          {isCurrentUser && (
            <Badge variant="secondary" className="text-xs">أنت</Badge>
          )}
          <Badge className={cn('text-xs', levelColors[level])}>
            {levelInfo.titleAr}
          </Badge>
          {streak >= 7 && (
            <span className="flex items-center gap-1 text-orange-500">
              <Flame className="h-4 w-4" />
              <span className="text-xs font-medium">{streak}</span>
            </span>
          )}
        </div>
        
        {/* شريط التقدم */}
        <div className="mt-2">
          <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
            <span>{points.toLocaleString()} نقطة</span>
            {level !== 'master' && (
              <span>{progressInfo.next.toLocaleString()} للمستوى التالي</span>
            )}
          </div>
          <Progress value={progressInfo.progress} className="h-2" />
        </div>

        {/* الشارات */}
        {badges.length > 0 && (
          <div className="flex gap-1 mt-2 flex-wrap">
            {badges.slice(0, 5).map((badgeId) => {
              const badge = Object.values(BADGES).find(b => b.id === badgeId);
              if (!badge) return null;
              return (
                <span 
                  key={badgeId} 
                  title={badge.description}
                  className="text-lg cursor-help"
                >
                  {badge.icon}
                </span>
              );
            })}
            {badges.length > 5 && (
              <span className="text-xs text-muted-foreground">+{badges.length - 5}</span>
            )}
          </div>
        )}
      </div>

      {/* الإحصائيات */}
      <div className="flex-shrink-0 text-right">
        <div className="flex items-center gap-1 text-primary font-bold text-lg">
          <Star className="h-5 w-5 fill-current" />
          {points.toLocaleString()}
        </div>
        <div className="text-xs text-muted-foreground">
          {user.points?.tasksCompleted || user.totalTasksCompleted || 0} مهمة
        </div>
      </div>
    </div>
  );
}

// مكون أعلى 3 مستخدمين
function TopThree({ users }: { users: LeaderboardUser[] }) {
  const topUsers = users.slice(0, 3);
  
  // ترتيب العرض: 2, 1, 3 للشكل الجمالي
  const orderedUsers = [topUsers[1], topUsers[0], topUsers[2]].filter(Boolean);
  const heights = ['h-24', 'h-32', 'h-20'];
  const bgColors = ['bg-gray-200', 'bg-yellow-100', 'bg-amber-100'];

  return (
    <div className="flex items-end justify-center gap-2 sm:gap-4 mb-6 pt-8">
      {orderedUsers.map((user, index) => {
        if (!user) return null;
        const actualRank = index === 0 ? 2 : index === 1 ? 1 : 3;
        const points = user.points?.totalPoints || 0;
        const level = user.points?.level || getLevelFromPoints(points);

        return (
          <div key={user.uid} className="flex flex-col items-center">
            <div className="relative">
              {actualRank === 1 && (
                <Crown className="absolute -top-6 left-1/2 -translate-x-1/2 h-6 w-6 sm:h-8 sm:w-8 text-yellow-500 animate-bounce" />
              )}
              <Avatar className={cn(
                'border-4 shadow-lg',
                actualRank === 1 ? 'h-16 w-16 sm:h-20 sm:w-20 border-yellow-500' : 'h-12 w-12 sm:h-16 sm:w-16',
                actualRank === 2 && 'border-gray-400',
                actualRank === 3 && 'border-amber-600'
              )}>
                <AvatarImage src={user.photoURL} alt={user.name} />
                <AvatarFallback className="text-lg sm:text-xl font-bold">
                  {user.name?.charAt(0)?.toUpperCase()}
                </AvatarFallback>
              </Avatar>
            </div>
            <div className={cn(
              'mt-2 px-3 sm:px-6 rounded-t-lg flex flex-col items-center justify-end',
              heights[index],
              bgColors[index]
            )}>
              <span className="font-bold text-xl sm:text-2xl text-foreground">{actualRank}</span>
              <span className="font-medium text-xs sm:text-sm truncate max-w-16 sm:max-w-20 text-center">
                {user.name?.split(' ')[0]}
              </span>
              <Badge className={cn('text-xs mt-1 mb-2', levelColors[level])}>
                {points.toLocaleString()}
              </Badge>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// المكون الرئيسي
export function Leaderboard({ 
  users, 
  currentUserId, 
  title = 'لوحة المتصدرين',
  showTabs = true,
  maxUsers = 10
}: LeaderboardProps) {
  // ترتيب المستخدمين حسب النقاط
  const sortedByPoints = [...users]
    .filter(u => u.role === 'designer' || u.role === 'moderator')
    .sort((a, b) => (b.points?.totalPoints || 0) - (a.points?.totalPoints || 0))
    .slice(0, maxUsers);

  // ترتيب حسب المهام المكتملة
  const sortedByTasks = [...users]
    .filter(u => u.role === 'designer' || u.role === 'moderator')
    .sort((a, b) => (b.points?.tasksCompleted || b.totalTasksCompleted || 0) - (a.points?.tasksCompleted || a.totalTasksCompleted || 0))
    .slice(0, maxUsers);

  // ترتيب حسب الـ Streak
  const sortedByStreak = [...users]
    .filter(u => u.role === 'designer' || u.role === 'moderator')
    .sort((a, b) => (b.points?.streak || 0) - (a.points?.streak || 0))
    .slice(0, maxUsers);

  const renderList = (sortedUsers: LeaderboardUser[]) => (
    <div className="space-y-2">
      {sortedUsers.map((user, index) => (
        <LeaderboardCard
          key={user.uid}
          user={user}
          rank={index + 1}
          isCurrentUser={user.uid === currentUserId}
        />
      ))}
    </div>
  );

  if (!showTabs) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Trophy className="h-5 w-5 text-yellow-500" />
            {title}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {sortedByPoints.length >= 3 && <TopThree users={sortedByPoints} />}
          {renderList(sortedByPoints)}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Trophy className="h-5 w-5 text-yellow-500" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="points" className="w-full">
          <TabsList className="grid w-full grid-cols-3 mb-4 keep-grid">
            <TabsTrigger value="points" className="flex items-center gap-1">
              <Star className="h-4 w-4" />
              النقاط
            </TabsTrigger>
            <TabsTrigger value="tasks" className="flex items-center gap-1">
              <TrendingUp className="h-4 w-4" />
              المهام
            </TabsTrigger>
            <TabsTrigger value="streak" className="flex items-center gap-1">
              <Flame className="h-4 w-4" />
              الاستمرارية
            </TabsTrigger>
          </TabsList>
          
          <TabsContent value="points">
            {sortedByPoints.length >= 3 && <TopThree users={sortedByPoints} />}
            {renderList(sortedByPoints)}
          </TabsContent>
          
          <TabsContent value="tasks">
            {renderList(sortedByTasks)}
          </TabsContent>
          
          <TabsContent value="streak">
            {renderList(sortedByStreak)}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

// مكون بطاقة النقاط الشخصية (للداشبورد)
export function PointsCard({ user }: { user: User }) {
  const points = user.points?.totalPoints || 0;
  const level = user.points?.level || getLevelFromPoints(points);
  const levelInfo = LEVEL_THRESHOLDS[level];
  const progressInfo = getProgressToNextLevel(points);
  const streak = user.points?.streak || 0;
  const tasksCompleted = user.points?.tasksCompleted || 0;
  const badges = user.points?.badges || [];

  return (
    <Card className="overflow-hidden">
      <div className={cn(
        'p-4',
        level === 'master' 
          ? 'bg-gradient-to-r from-yellow-400 to-amber-500' 
          : 'bg-gradient-to-r from-primary/10 to-primary/5'
      )}>
        <div className="flex items-center justify-between">
          <div>
            <p className={cn(
              'text-sm font-medium',
              level === 'master' ? 'text-white/80' : 'text-muted-foreground'
            )}>
              مستواك الحالي
            </p>
            <h3 className={cn(
              'text-2xl font-bold flex items-center gap-2',
              level === 'master' ? 'text-white' : 'text-foreground'
            )}>
              {levelInfo.titleAr}
              {level === 'master' && <Crown className="h-6 w-6" />}
            </h3>
          </div>
          <div className={cn(
            'text-right',
            level === 'master' ? 'text-white' : ''
          )}>
            <div className="flex items-center gap-1 text-2xl sm:text-3xl font-bold">
              <Star className={cn('h-8 w-8', level === 'master' ? 'text-white fill-white' : 'text-primary fill-primary')} />
              {points.toLocaleString()}
            </div>
            <p className={cn('text-sm', level === 'master' ? 'text-white/80' : 'text-muted-foreground')}>
              نقطة
            </p>
          </div>
        </div>
      </div>
      
      <CardContent className="pt-4">
        {/* التقدم للمستوى التالي */}
        {level !== 'master' && (
          <div className="mb-4">
            <div className="flex items-center justify-between text-sm mb-2">
              <span className="text-muted-foreground">التقدم للمستوى التالي</span>
              <span className="font-medium">
                {points.toLocaleString()} / {progressInfo.next.toLocaleString()}
              </span>
            </div>
            <Progress value={progressInfo.progress} className="h-3" />
            <p className="text-xs text-muted-foreground mt-1 text-center">
              باقي {(progressInfo.next - points).toLocaleString()} نقطة للوصول لـ {LEVEL_THRESHOLDS[getLevelFromPoints(progressInfo.next)].titleAr}
            </p>
          </div>
        )}

        {/* الإحصائيات */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
          <div className="text-center p-3 bg-primary/10 dark:bg-primary/20 rounded-lg border border-primary/20">
            <div className="flex items-center justify-center gap-1 text-2xl font-bold text-primary dark:text-primary-foreground">
              <Zap className="h-5 w-5" />
              {tasksCompleted}
            </div>
            <p className="text-xs text-foreground/70 dark:text-foreground/80 font-medium">مهمة مكتملة</p>
          </div>
          <div className="text-center p-3 bg-orange-100 dark:bg-orange-900/30 rounded-lg border border-orange-200 dark:border-orange-800">
            <div className="flex items-center justify-center gap-1 text-2xl font-bold text-orange-600 dark:text-orange-400">
              <Flame className="h-5 w-5" />
              {streak}
            </div>
            <p className="text-xs text-foreground/70 dark:text-foreground/80 font-medium">يوم متواصل</p>
          </div>
          <div className="text-center p-3 bg-yellow-100 dark:bg-yellow-900/30 rounded-lg border border-yellow-200 dark:border-yellow-800">
            <div className="flex items-center justify-center gap-1 text-2xl font-bold text-yellow-600 dark:text-yellow-400">
              <Trophy className="h-5 w-5" />
              {badges.length}
            </div>
            <p className="text-xs text-foreground/70 dark:text-foreground/80 font-medium">شارة</p>
          </div>
        </div>

        {/* الشارات */}
        {badges.length > 0 && (
          <div>
            <h4 className="text-sm font-medium mb-2">شاراتك</h4>
            <div className="flex gap-2 flex-wrap">
              {badges.map((badgeId) => {
                const badge = Object.values(BADGES).find(b => b.id === badgeId);
                if (!badge) return null;
                return (
                  <div 
                    key={badgeId}
                    className="flex items-center gap-1 bg-accent px-2 py-1 rounded-full"
                    title={badge.description}
                  >
                    <span className="text-lg">{badge.icon}</span>
                    <span className="text-xs font-medium">{badge.name}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default Leaderboard;
