import { Timestamp } from 'firebase/firestore';
import type { DayOfWeek, WeekSchedule } from '../shift-types';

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
  officeMapUrl?: string;
  homeMapUrl?: string;
  homeLocation?: { lat: number; lng: number } | null;
  requireLocation?: boolean;
  /**
   * الأماكن اللي الموظف ده مسموح يسجّل منها (بالـid من `AttendanceSettings.locations`).
   * فاضية أو غير موجودة = أي مكان مسجّل (سلوك المكتب المشترك).
   *
   * ⚠️ الحقل ده هو اللي بيقفل ثغرة الشيفت المسائي: الشيفت بيتسجّل من البيت وبيت
   * كل مودريتور مكان مختلف، والتحقق بيقبل **أقرب** مكان من القايمة — فمن غيره
   * أي حد يقدر يسجّل حضور من بيت زميله.
   */
  allowedLocationIds?: string[];
  /**
   * هدف ساعات الوجود اليومي على الشاشة.
   *
   * `null` أو غير موجود = **تلقائي حسب الشيفت** (صباحي 8 / مسائي 7).
   * رقم = تجاوز صريح بيغلب الشيفت، والصفر تجاوز صريح كمان (= الخاصية مقفولة
   * عن الموظف ده). التفرقة دي مهمة: قبل أغسطس 2026 «غير موجود» كان معناه صفر،
   * ودلوقتي بقى معناه «اشتق من شيفته».
   */
  onScreenTargetHours?: number | null;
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
  presetId?: string;
  grants?: string[];
  revokes?: string[];
  allowedBrands?: string[];
  /** brandId → N: «مساعد» in that brand (1 new conversation per N rounds of the primaries). Missing = primary. */
  assistantBrands?: Record<string, number>;
  services?: string[];
  shiftSchedule?: WeekSchedule;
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
  payrollPolicyVersion?: number;
  payrollPolicyEffectiveFrom?: string;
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
