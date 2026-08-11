import { Timestamp } from 'firebase/firestore';
import type { DayOfWeek } from '../shift-types';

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

  // ── نظام أغسطس 2026 (كل القيم دي بتتظبط من لوحة التحكم لكل موظف على حدة) ──────
  /** يتحقق من موقع الحضور بالـGPS؟ الافتراضي عند غيابه: لا. */
  requireLocation?: boolean;
  /**
   * هدف ساعات الوجود اليومي على الشاشة (الشيفت المسائي).
   * 0 أو غير موجود = خاصية الساعات مش مفعّلة للموظف ده.
   */
  onScreenTargetHours?: number;
  /** إجازة الموظف الأسبوعية. غير موجودة = يرث الإعداد العام. */
  weeklyOffDays?: DayOfWeek[];
  /** أول يوم يشتغل عليه نظام الحضور لهذا الموظف — 'YYYY-MM-DD'. */
  startYmd?: string;
  /**
   * تفعيل **خصم الفلوس**. التسجيل والتنبيهات بيشتغلوا من غيره.
   * الافتراضي عند غيابه: مفعّل بس لصاحب `salaryType === 'fixed_plus_commission'`
   * (اللي بغيره مفيش «قيمة يوم» نخصم منها أصلاً).
   */
  deductionsEnabled?: boolean;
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
  // نوع الراتب:
  //  - 'percentage'            = نسبة من صافي الربح (الافتراضي عند غيابه)
  //  - 'fixed'                 = مرتب ثابت شهري بلا عمولة (مثل سارة ناصر)
  //  - 'fixed_plus_commission' = مرتب ثابت + عمولة شرائح على عدد المهام (المودريتور، أغسطس 2026)
  // ⚠️ ممنوع تغيير النوع في نص الشهر (قرار المالك) — التغيير يسري من أول الشهر التالي.
  salaryType?: 'percentage' | 'fixed' | 'fixed_plus_commission';
  fixedSalary?: number; // المرتب الثابت الشهري ('fixed' و'fixed_plus_commission')
  // الشهر ('YYYY-MM') اللي يبدأ منه salaryType الجديد. الشهور اللي قبله بتستخدم prevSalaryType.
  salaryTypeEffectiveFrom?: string;
  prevSalaryType?: 'percentage' | 'fixed' | 'fixed_plus_commission';
  prevFixedSalary?: number;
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
