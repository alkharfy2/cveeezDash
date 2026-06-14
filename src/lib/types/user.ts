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
