import { Timestamp } from 'firebase/firestore';

// نظام المستويات والنقاط (Gamification)
export type UserLevel = 'beginner' | 'junior' | 'mid' | 'senior' | 'expert' | 'master';

export interface UserPoints {
  totalPoints: number;
  currentMonthPoints: number;
  level: UserLevel;
  tasksCompleted: number;
  onTimeDeliveries: number;
  perfectRatings: number;
  streak: number;
  lastActivityDate?: Timestamp;
  badges: string[];
}

export const LEVEL_THRESHOLDS: Record<UserLevel, { min: number; max: number; title: string; titleAr: string }> = {
  beginner: { min: 0, max: 99, title: 'Beginner', titleAr: 'مبتدئ' },
  junior: { min: 100, max: 499, title: 'Junior', titleAr: 'جونيور' },
  mid: { min: 500, max: 1499, title: 'Mid-Level', titleAr: 'متوسط' },
  senior: { min: 1500, max: 3999, title: 'Senior', titleAr: 'سينيور' },
  expert: { min: 4000, max: 9999, title: 'Expert', titleAr: 'خبير' },
  master: { min: 10000, max: Infinity, title: 'Master', titleAr: 'ماستر' },
};

export const POINTS_CONFIG = {
  TASK_COMPLETED: 10,
  ON_TIME_BONUS: 5,
  EARLY_DELIVERY_BONUS: 10,
  PERFECT_RATING_BONUS: 15,
  STREAK_BONUS: 2,
  FIRST_TASK_OF_DAY: 3,
  HIGH_VALUE_TASK_BONUS: 5,
  CLIENT_REFERRAL: 20,
  NEW_CLIENT_BONUS: 10,
};

export const BADGES = {
  FIRST_TASK: { id: 'first_task', name: 'البداية', nameEn: 'First Step', icon: '🎯', description: 'أكملت أول مهمة' },
  SPEED_DEMON: { id: 'speed_demon', name: 'البرق', nameEn: 'Speed Demon', icon: '⚡', description: 'سلمت 10 مهام قبل الموعد' },
  PERFECTIONIST: { id: 'perfectionist', name: 'الكمال', nameEn: 'Perfectionist', icon: '✨', description: 'حصلت على 10 تقييمات ممتازة' },
  STREAK_7: { id: 'streak_7', name: 'أسبوع متواصل', nameEn: '7 Day Streak', icon: '🔥', description: '7 أيام عمل متواصلة' },
  STREAK_30: { id: 'streak_30', name: 'شهر متواصل', nameEn: '30 Day Streak', icon: '💎', description: '30 يوم عمل متواصل' },
  TOP_EARNER: { id: 'top_earner', name: 'الأعلى دخلاً', nameEn: 'Top Earner', icon: '💰', description: 'أعلى دخل في الشهر' },
  TASK_MASTER_50: { id: 'task_master_50', name: 'منجز 50', nameEn: '50 Tasks', icon: '🏅', description: 'أكملت 50 مهمة' },
  TASK_MASTER_100: { id: 'task_master_100', name: 'منجز 100', nameEn: '100 Tasks', icon: '🏆', description: 'أكملت 100 مهمة' },
  TASK_MASTER_500: { id: 'task_master_500', name: 'أسطورة', nameEn: 'Legend', icon: '👑', description: 'أكملت 500 مهمة' },
};

export interface User {
  id: string;
  uid: string;
  email: string;
  name: string;
  role: 'admin' | 'moderator' | 'designer' | 'client' | 'team_leader' | 'designer_manager' | 'moderator_manager';
  createdAt: Timestamp;
  lastLoginAt?: Timestamp;
  isActive: boolean;
  phoneNumber?: string;
  photoURL?: string;
  fcmToken?: string;
  fcmTokenUpdatedAt?: Date;
  points?: UserPoints;
  customPercentage?: number;
  managerType?: 'designer_manager' | 'moderator_manager';
  serviceExpertise?: string[];
  isTrainee?: boolean;
  maxDailyTasks?: number;
  priorityWeight?: number;
}

export interface TimeEntry {
  id: string;
  taskId: string;
  userId: string;
  userName: string;
  startTime: Timestamp;
  endTime?: Timestamp;
  duration: number;
  notes?: string;
  isRunning: boolean;
  createdAt: Timestamp;
}

export interface TaskTimeStats {
  totalTime: number;
  sessions: number;
  averageSessionTime: number;
  lastSession?: Timestamp;
}

export type GoalType = 'daily' | 'weekly' | 'monthly';
export type GoalMetric = 'tasks_completed' | 'revenue_earned' | 'hours_worked' | 'on_time_delivery' | 'quality_rating';

export interface Goal {
  id: string;
  userId: string;
  type: GoalType;
  metric: GoalMetric;
  target: number;
  current: number;
  reward: number;
  bonusReward?: number;
  startDate: Timestamp;
  endDate: Timestamp;
  isCompleted: boolean;
  completedAt?: Timestamp;
  createdAt: Timestamp;
}

export interface Reward {
  id: string;
  userId: string;
  type: 'goal_completion' | 'streak_bonus' | 'performance_bonus' | 'special_achievement';
  points: number;
  description: string;
  goalId?: string;
  claimedAt: Timestamp;
}

export const GOAL_TEMPLATES = {
  daily_tasks_5: { type: 'daily' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 5, reward: 50, name: 'إنجاز 5 مهام', nameEn: 'Complete 5 Tasks', icon: '✅' },
  daily_tasks_10: { type: 'daily' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 10, reward: 120, name: 'إنجاز 10 مهام', nameEn: 'Complete 10 Tasks', icon: '🎯' },
  daily_hours_6: { type: 'daily' as GoalType, metric: 'hours_worked' as GoalMetric, target: 6, reward: 60, name: 'العمل 6 ساعات', nameEn: 'Work 6 Hours', icon: '⏰' },
  weekly_tasks_25: { type: 'weekly' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 25, reward: 300, name: 'إنجاز 25 مهمة', nameEn: 'Complete 25 Tasks', icon: '🏆' },
  weekly_tasks_50: { type: 'weekly' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 50, reward: 700, name: 'إنجاز 50 مهمة', nameEn: 'Complete 50 Tasks', icon: '💎' },
  weekly_ontime_90: { type: 'weekly' as GoalType, metric: 'on_time_delivery' as GoalMetric, target: 90, reward: 400, name: 'تسليم 90% في الوقت', nameEn: '90% On-time', icon: '⚡' },
  monthly_tasks_100: { type: 'monthly' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 100, reward: 1500, name: 'إنجاز 100 مهمة', nameEn: 'Complete 100 Tasks', icon: '🌟' },
  monthly_revenue_10k: { type: 'monthly' as GoalType, metric: 'revenue_earned' as GoalMetric, target: 10000, reward: 2000, name: 'تحقيق 10,000 جنيه', nameEn: 'Earn 10K EGP', icon: '💰' },
  monthly_quality_95: { type: 'monthly' as GoalType, metric: 'quality_rating' as GoalMetric, target: 95, reward: 1000, name: 'جودة 95%', nameEn: '95% Quality', icon: '✨' },
};
