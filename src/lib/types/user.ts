import { Timestamp } from 'firebase/firestore';

// نوع الدوام لتسجيل الحضور عبر واتساب:
//  - 'office'  = أوف لاين (بالمكتب)  → آخر ميعاد للحضور 10:00 بتوقيت القاهرة
//  - 'remote'  = أون لاين (ريموت)   → آخر ميعاد للحضور 09:00 بتوقيت القاهرة
export type AttendanceWorkMode = 'office' | 'remote';

// سياسة الحضور الشهرية:
//  - 'office_only' = مكتب دائم → نصيب أيام البيت = 0 (أي يوم بيت = خصم).
//  - 'hybrid'      = هايبرد → نصيب أيام البيت = نص أيام الشغل تلقائيًا.
export type AttendancePolicy = 'office_only' | 'hybrid';

export interface AttendanceProfile {
  mode: AttendanceWorkMode;
  // تفعيل/تعطيل تتبّع الحضور لهذا المستخدم. الافتراضي عند غيابه: مفعّل للمصمم والمودريتور فقط.
  track?: boolean;
  // سياسة المكتب/البيت الشهرية. الافتراضي عند غيابه: 'hybrid'.
  policy?: AttendancePolicy;
}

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
  attendanceProfile?: AttendanceProfile;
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
