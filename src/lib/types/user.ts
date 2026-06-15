import { Timestamp } from 'firebase/firestore';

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
  customPercentage?: number;
  // نوع الراتب: 'percentage' (افتراضي = نسبة من صافي الربح) أو 'fixed' (مرتب ثابت شهري).
  // الموظف ذو المرتب الثابت (مثل سارة ناصر) يتقاضى fixedSalary بغضّ النظر عن النسبة/الخسارة.
  salaryType?: 'percentage' | 'fixed';
  fixedSalary?: number; // المرتب الثابت الشهري (يُستخدم فقط عندما salaryType === 'fixed')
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
