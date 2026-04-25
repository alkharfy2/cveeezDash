import { Timestamp } from "firebase/firestore";

// --- CV Builder Data Structures ---

export type CvSkill =
  | string
  | {
      name: string;
      level?: 'Beginner' | 'Intermediate' | 'Advanced' | 'Expert';
      keywords?: string[];
    };

export interface CvContact {
  name: string;
  jobTitle: string;
  phone?: string;
  email?: string;
  linkedin?: string;
  github?: string;
  website?: string;
  address?: string;
  city?: string;
  postCode?: string;
  dateOfBirth?: string;
  placeOfBirth?: string;
  nationality?: string;
  drivingLicense?: string;
}

export interface CvExperience {
  company: string;
  jobTitle: string;
  location?: string;
  city?: string;
  startDate?: string;
  endDate?: string;
  startMonth?: string;
  startYear?: string;
  endMonth?: string;
  endYear?: string;
  present?: boolean;
  description?: string;
  highlights?: string[];
  responsibilities?: string[];
}

export interface CvEducation {
  institution: string;
  degree: string;
  graduationYear?: string;
  city?: string;
  startMonth?: string;
  startYear?: string;
  endMonth?: string;
  endYear?: string;
  present?: boolean;
  description?: string;
  fieldOfStudy?: string;
  startDate?: string;
  endDate?: string;
}

export interface CvLanguage {
  language: string; // Language name (e.g., "Arabic", "English")
  proficiency: 'Native' | 'Fluent' | 'Very Good' | 'Good' | 'Fair' | 'Basic';
  certifications?: string; // e.g., "IELTS 7.5, TOEFL 95"
}

export interface CvCertificate {
  certificateName: string;
  issuingOrganization: string;
  issueDate: string; // MM/YYYY format
  expiryDate?: string; // MM/YYYY format
  credentialID?: string;
  verificationLink?: string;
}

export interface CvProject {
  projectName: string;
  description: string; // ≤ 300 chars
  technologies?: string[]; // Tags/autocomplete
  projectLink?: string;
  githubLink?: string;
  startDate?: string; // MM/YYYY format
  endDate?: string; // MM/YYYY format
}

export interface CvCourse {
  courseName: string;
  provider: string; // e.g., "Coursera – University of Michigan"
  completionDate?: string; // MM/YYYY format
  duration?: string; // e.g., "24 hours"
  description?: string; // ≤ 200 chars
}

export interface CvAchievement {
  title: string;
  awarder?: string;
  date?: string; // MM/YYYY format
  description?: string; // 1-2 measurable lines
}

export interface CvReference {
  name: string;
  role?: string;
  company?: string;
  phone?: string; // International format
  email?: string;
  relationship?: string; // e.g., "Former Manager"
}

export interface CvHobby {
  name: string;
  description?: string; // Optional short description
}

export interface CvQuality {
  quality: string; // e.g., "Leadership", "Problem-Solving"
}

export interface CvSignature {
  place?: string; // e.g., "Cairo, Egypt"
  date?: string; // Local format (DD/MM/YYYY)
  name?: string;
}

export interface CvFooter {
  note?: string; // ≤ 140 chars (e.g., "Private & Confidential")
}

export interface CvCustomSection {
  title: string;
  content: string; // ≤ 300 chars or bullet points
}

export interface CvAward {
  name: string;
  issuer: string;
  year: string;
}

export interface CvData {
  contact: CvContact;
  summary: string;
  experience: CvExperience[];
  education: CvEducation[];
  skills: CvSkill[];

  // Optional Sections
  projects?: CvProject[];
  languages?: CvLanguage[]; // Max 10
  certificates?: CvCertificate[]; // Max 20
  courses?: CvCourse[]; // Max 15
  achievements?: CvAchievement[]; // Max 10
  references?: CvReference[]; // Max 2-3
  hobbies?: CvHobby[]; // Max 4-6
  qualities?: CvQuality[]; // Max 5-8
  signature?: CvSignature;
  footer?: CvFooter;
  customSections?: CvCustomSection[]; // Max 2
  awards?: CvAward[];

  template: 'standard' | 'modern' | 'executive' | 'tech' | 'ats';
  accentColor: string;
  font: 'sans' | 'serif' | 'mono';
  [key: string]: any;
}

export type CvKey = keyof CvData;

export type CvTemplate = {
  id: string;
  name: string;
  nameKey: string;
  description: string;
  descriptionKey: string;
  component: React.ComponentType<any>;
  enabled: boolean;
};


// --- Core Business Logic Data Structures ---

// نظام المستويات والنقاط (Gamification)
export type UserLevel = 'beginner' | 'junior' | 'mid' | 'senior' | 'expert' | 'master';

export interface UserPoints {
  totalPoints: number;
  currentMonthPoints: number;
  level: UserLevel;
  tasksCompleted: number;
  onTimeDeliveries: number;
  perfectRatings: number;
  streak: number; // أيام متتالية من إنجاز مهام
  lastActivityDate?: Timestamp;
  badges: string[]; // شارات الإنجاز
}

// حساب المستوى بناءً على النقاط
export const LEVEL_THRESHOLDS: Record<UserLevel, { min: number; max: number; title: string; titleAr: string }> = {
  beginner: { min: 0, max: 99, title: 'Beginner', titleAr: 'مبتدئ' },
  junior: { min: 100, max: 499, title: 'Junior', titleAr: 'جونيور' },
  mid: { min: 500, max: 1499, title: 'Mid-Level', titleAr: 'متوسط' },
  senior: { min: 1500, max: 3999, title: 'Senior', titleAr: 'سينيور' },
  expert: { min: 4000, max: 9999, title: 'Expert', titleAr: 'خبير' },
  master: { min: 10000, max: Infinity, title: 'Master', titleAr: 'ماستر' },
};

// نقاط كل إجراء
export const POINTS_CONFIG = {
  TASK_COMPLETED: 10,           // إكمال مهمة
  ON_TIME_BONUS: 5,             // تسليم في الوقت
  EARLY_DELIVERY_BONUS: 10,     // تسليم مبكر
  PERFECT_RATING_BONUS: 15,     // تقييم ممتاز من العميل
  STREAK_BONUS: 2,              // مكافأة الاستمرارية (لكل يوم)
  FIRST_TASK_OF_DAY: 3,         // أول مهمة في اليوم
  HIGH_VALUE_TASK_BONUS: 5,     // مهمة بقيمة عالية (> 500 جنيه)
  CLIENT_REFERRAL: 20,          // إحالة عميل جديد (للمودريتور)
  NEW_CLIENT_BONUS: 10,         // عميل جديد (للمودريتور)
};

// شارات الإنجاز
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
  id: string; // Document ID from Firestore
  uid: string;
  email: string;
  name: string;
  role: 'admin' | 'moderator' | 'designer' | 'client' | 'team_leader' | 'designer_manager' | 'moderator_manager';
  createdAt: Timestamp;
  lastLoginAt?: Timestamp;
  isActive: boolean;
  phoneNumber?: string;
  photoURL?: string;
  fcmToken?: string; // Firebase Cloud Messaging token for push notifications
  fcmTokenUpdatedAt?: Date;
  // نظام النقاط
  points?: UserPoints;
  // نسبة مخصصة للراتب (اختياري) - إذا لم تحدد يستخدم النسبة الافتراضية
  customPercentage?: number;
  // نوع المدير (للتوافق مع البيانات القديمة)
  managerType?: 'designer_manager' | 'moderator_manager';
  // Smart Assignment fields
  serviceExpertise?: string[];
  isTrainee?: boolean;
  maxDailyTasks?: number;
  priorityWeight?: number; // 0-100 أولوية يدوية من الأدمن
}

// نظام تتبع الوقت (Time Tracking)
export interface TimeEntry {
  id: string;
  taskId: string;
  userId: string;
  userName: string;
  startTime: Timestamp;
  endTime?: Timestamp;
  duration: number; // بالثواني
  notes?: string;
  isRunning: boolean;
  createdAt: Timestamp;
}

export interface TaskTimeStats {
  totalTime: number; // إجمالي الوقت بالثواني
  sessions: number; // عدد الجلسات
  averageSessionTime: number; // متوسط وقت الجلسة
  lastSession?: Timestamp;
}

// نظام الأهداف والمكافآت (Goals & Rewards)
export type GoalType = 'daily' | 'weekly' | 'monthly';
export type GoalMetric = 'tasks_completed' | 'revenue_earned' | 'hours_worked' | 'on_time_delivery' | 'quality_rating';

export interface Goal {
  id: string;
  userId: string;
  type: GoalType;
  metric: GoalMetric;
  target: number; // الهدف المطلوب
  current: number; // التقدم الحالي
  reward: number; // المكافأة بالنقاط
  bonusReward?: number; // مكافأة إضافية لتجاوز الهدف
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

// أنواع الأهداف المتاحة
export const GOAL_TEMPLATES = {
  // أهداف يومية
  daily_tasks_5: { type: 'daily' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 5, reward: 50, name: 'إنجاز 5 مهام', nameEn: 'Complete 5 Tasks', icon: '✅' },
  daily_tasks_10: { type: 'daily' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 10, reward: 120, name: 'إنجاز 10 مهام', nameEn: 'Complete 10 Tasks', icon: '🎯' },
  daily_hours_6: { type: 'daily' as GoalType, metric: 'hours_worked' as GoalMetric, target: 6, reward: 60, name: 'العمل 6 ساعات', nameEn: 'Work 6 Hours', icon: '⏰' },
  
  // أهداف أسبوعية
  weekly_tasks_25: { type: 'weekly' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 25, reward: 300, name: 'إنجاز 25 مهمة', nameEn: 'Complete 25 Tasks', icon: '🏆' },
  weekly_tasks_50: { type: 'weekly' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 50, reward: 700, name: 'إنجاز 50 مهمة', nameEn: 'Complete 50 Tasks', icon: '💎' },
  weekly_ontime_90: { type: 'weekly' as GoalType, metric: 'on_time_delivery' as GoalMetric, target: 90, reward: 400, name: 'تسليم 90% في الوقت', nameEn: '90% On-time', icon: '⚡' },
  
  // أهداف شهرية
  monthly_tasks_100: { type: 'monthly' as GoalType, metric: 'tasks_completed' as GoalMetric, target: 100, reward: 1500, name: 'إنجاز 100 مهمة', nameEn: 'Complete 100 Tasks', icon: '🌟' },
  monthly_revenue_10k: { type: 'monthly' as GoalType, metric: 'revenue_earned' as GoalMetric, target: 10000, reward: 2000, name: 'تحقيق 10,000 جنيه', nameEn: 'Earn 10K EGP', icon: '💰' },
  monthly_quality_95: { type: 'monthly' as GoalType, metric: 'quality_rating' as GoalMetric, target: 95, reward: 1000, name: 'جودة 95%', nameEn: '95% Quality', icon: '✨' },
};

// قوالب الرسائل الجاهزة (Message Templates)
export type MessageCategory = 'greeting' | 'status_update' | 'payment' | 'delivery' | 'follow_up' | 'custom';

export interface MessageTemplate {
  id: string;
  title: string;
  content: string;
  category: MessageCategory;
  variables: string[]; // مثل {clientName}, {taskId}, {amount}
  isDefault: boolean; // قالب افتراضي من النظام
  createdBy?: string;
  createdAt: Timestamp;
  usageCount: number;
}

// قوالب افتراضية
export const DEFAULT_MESSAGE_TEMPLATES: Omit<MessageTemplate, 'id' | 'createdAt' | 'usageCount'>[] = [
  // ترحيب
  {
    title: 'ترحيب بعميل جديد',
    content: 'أهلاً وسهلاً {clientName} 👋\nشكراً لتواصلك معنا!\nأنا {moderatorName} وسأكون مسؤولاً عن متابعة طلبك.\nكيف يمكنني مساعدتك اليوم؟',
    category: 'greeting',
    variables: ['clientName', 'moderatorName'],
    isDefault: true,
  },
  {
    title: 'شكر على الطلب',
    content: 'شكراً لك {clientName} على طلبك! 🙏\nرقم طلبك: #{taskId}\nسيتم التواصل معك قريباً بخصوص التفاصيل.',
    category: 'greeting',
    variables: ['clientName', 'taskId'],
    isDefault: true,
  },
  // تحديث الحالة
  {
    title: 'بدء العمل على الطلب',
    content: 'مرحباً {clientName} 🎨\nنود إعلامك أننا بدأنا العمل على طلبك #{taskId}.\nالمصمم المسؤول: {designerName}\nالوقت المتوقع للتسليم: {deliveryTime}',
    category: 'status_update',
    variables: ['clientName', 'taskId', 'designerName', 'deliveryTime'],
    isDefault: true,
  },
  {
    title: 'الطلب قيد المراجعة',
    content: 'مرحباً {clientName} ✨\nطلبك #{taskId} الآن في مرحلة المراجعة النهائية.\nسيتم إرسال النتيجة خلال وقت قصير.',
    category: 'status_update',
    variables: ['clientName', 'taskId'],
    isDefault: true,
  },
  // الدفع
  {
    title: 'تذكير بالدفع',
    content: 'مرحباً {clientName} 💰\nهذا تذكير ودي بأن المبلغ المتبقي لطلبك #{taskId} هو {remainingAmount} جنيه.\nيرجى إتمام الدفع لاستلام الطلب.',
    category: 'payment',
    variables: ['clientName', 'taskId', 'remainingAmount'],
    isDefault: true,
  },
  {
    title: 'تأكيد استلام الدفع',
    content: 'شكراً {clientName} 🎉\nتم استلام المبلغ {amount} جنيه بنجاح!\nسنقوم بإرسال طلبك فوراً.',
    category: 'payment',
    variables: ['clientName', 'amount'],
    isDefault: true,
  },
  // التسليم
  {
    title: 'تسليم الطلب',
    content: 'مرحباً {clientName} 🎁\nيسعدنا إبلاغك أن طلبك #{taskId} جاهز!\n\n📎 رابط التحميل:\n{deliveryLink}\n\nنتمنى أن ينال إعجابك!',
    category: 'delivery',
    variables: ['clientName', 'taskId', 'deliveryLink'],
    isDefault: true,
  },
  {
    title: 'طلب تقييم',
    content: 'شكراً لك {clientName} على ثقتك بنا! ⭐\nنتمنى أن تكون راضياً عن الخدمة.\nسنكون سعداء بتقييمك ورأيك لتحسين خدماتنا.',
    category: 'follow_up',
    variables: ['clientName'],
    isDefault: true,
  },
  // متابعة
  {
    title: 'متابعة عميل',
    content: 'مرحباً {clientName} 👋\nنتمنى أنك بخير!\nهل لديك أي استفسارات أو تحتاج مساعدة إضافية؟\nنحن هنا لخدمتك.',
    category: 'follow_up',
    variables: ['clientName'],
    isDefault: true,
  },
];

export interface Experience {
  companyName: string;
  jobTitle: string;
  startMonth: string;
  startYear: string;
  endMonth?: string;
  endYear?: string;
  isCurrent: boolean;
  notes?: string;
}

export type ServiceType = 
  | 'سيرة ذاتية (ATS)'
  | 'سيرة ذاتية (Standard)'
  | 'تحسين بروفايل لينكدإن'
  | 'سيرة ذاتية بنمط Europass'
  | 'بورتفوليو أعمال'
  | 'التقديم على 1000 وظيفة'
  | 'تعديل/تحسين السيرة'
  | 'سيرة ذاتية بنمط الخليج';

export type LanguageType = 
  | 'عربي'
  | 'إنجليزي'
  | 'ثنائي (ع+E)'
  | 'فرنسي'
  | 'ألماني'
  | 'صيني'
  | 'ياباني'
  | 'روسي'
  | 'برتغالي';

export type DeliveryTimeType = 
  | '3 ساعات'
  | '6 ساعات'
  | '12 ساعة'
  | '24 ساعة'
  | '48 ساعة'
  | '72 ساعة';

export interface Service {
  type: ServiceType;
  language: LanguageType;
  deliveryTime: DeliveryTimeType;
  notes?: string;
}

export type TaskStatus = 'new' | 'in_progress' | 'submitted' | 'to_review' | 'done' | 'cancelled' | 'revision' | 'rejected';

export type TaskPriority = 'low' | 'medium' | 'high';

export type PaymentStatus = 'unpaid' | 'partial' | 'paid';

// Client Tier System - نظام تصنيف العملاء
export type ClientTier = 'regular' | 'silver' | 'gold' | 'vip' | 'platinum';

export interface ClientTierInfo {
  tier: ClientTier;
  label: string;
  labelAr: string;
  minSpent: number;
  minTasks: number;
  color: string;
  bgColor: string;
  icon: string;
}

export const CLIENT_TIERS: Record<ClientTier, ClientTierInfo> = {
  regular: {
    tier: 'regular',
    label: 'Regular',
    labelAr: 'عادي',
    minSpent: 0,
    minTasks: 0,
    color: 'text-gray-600 dark:text-gray-400',
    bgColor: 'bg-gray-100 dark:bg-gray-800',
    icon: '👤'
  },
  silver: {
    tier: 'silver',
    label: 'Silver',
    labelAr: 'فضي',
    minSpent: 200,
    minTasks: 2,
    color: 'text-slate-600 dark:text-slate-300',
    bgColor: 'bg-slate-100 dark:bg-slate-800',
    icon: '🥈'
  },
  gold: {
    tier: 'gold',
    label: 'Gold',
    labelAr: 'ذهبي',
    minSpent: 600,
    minTasks: 5,
    color: 'text-yellow-600 dark:text-yellow-400',
    bgColor: 'bg-yellow-100 dark:bg-yellow-900/30',
    icon: '🥇'
  },
  vip: {
    tier: 'vip',
    label: 'VIP',
    labelAr: 'مميز',
    minSpent: 1500,
    minTasks: 10,
    color: 'text-purple-600 dark:text-purple-400',
    bgColor: 'bg-purple-100 dark:bg-purple-900/30',
    icon: '⭐'
  },
  platinum: {
    tier: 'platinum',
    label: 'Platinum',
    labelAr: 'بلاتيني',
    minSpent: 3000,
    minTasks: 20,
    color: 'text-cyan-600 dark:text-cyan-400',
    bgColor: 'bg-gradient-to-r from-cyan-100 to-blue-100 dark:from-cyan-900/30 dark:to-blue-900/30',
    icon: '💎'
  }
};

// Calculate client tier based on spending and tasks
export function calculateClientTier(totalSpent: number, completedTasks: number): ClientTier {
  if (totalSpent >= 3000 && completedTasks >= 20) return 'platinum';
  if (totalSpent >= 1500 && completedTasks >= 10) return 'vip';
  if (totalSpent >= 600 && completedTasks >= 5) return 'gold';
  if (totalSpent >= 200 && completedTasks >= 2) return 'silver';
  return 'regular';
}

export interface Client {
  id: string;
  name: string;
  phone: string;
  email?: string;
  whatsapp?: string;
  address?: string;
  education?: string;
  jobTitle?: string;
  skills?: string;
  skillsList?: CvSkill[];
  experience?: string;
  experienceList?: Experience[];
  totalTasks: number;
  completedTasks: number;
  totalSpent: number;
  lastTaskDate?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  notes?: string;
  // VIP System fields
  tier?: ClientTier;
  manualTier?: boolean; // If true, tier was set manually and won't auto-update
  tierUpdatedAt?: Timestamp;
  tags?: string[]; // Custom tags for the client
  priority?: 'low' | 'normal' | 'high'; // Priority level
  // New client fields
  linkedIn?: string; // رابط لينكد إن
  country?: string; // البلد
  birthYear?: number; // سنة الميلاد
  campaignId?: string; // معرف الحملة الإعلانية
}

// Campaign Interface - الحملات الإعلانية
export interface Campaign {
  id: string;
  name: string; // اسم الحملة
  welcomeMessage: string; // الرسالة الترحيبية
  whatsappSource: string; // مصدر الواتساب المرتبط
  isActive: boolean; // هل الحملة نشطة
  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string; // معرف المستخدم الذي أنشأ الحملة
}

export interface Task {
  id: string;
  taskId: string;

  // Campaign Reference - الحملة الإعلانية
  campaignId?: string; // معرف الحملة
  campaignName?: string; // اسم الحملة (للعرض السريع)

  clientId?: string; // Reference to Client collection
  clientName: string;
  clientJobTitle?: string;
  clientPhone: string;
  clientEmail?: string;
  clientWhatsapp?: string;
  clientAddress?: string;
  clientEducation?: string;
  clientSkills?: string;
  clientSkillsList?: CvSkill[];
  clientExperience?: string;
  clientExperienceList?: Experience[];
  // New client fields in task
  clientLinkedIn?: string;
  clientCountry?: string;
  clientBirthYear?: number;

  services: Service[];

  designerId: string;
  moderatorId: string;

  status: TaskStatus;
  priority: TaskPriority;
  paymentStatus: PaymentStatus;

  financialTotal: number;
  financialPaid: number;
  financialRemaining: number;
  financialCurrency: 'EGP';
  whatsappSource?: string;
  paymentMethod?: string;
  paymentMethod2?: string; // Payment method for second payment

  oldCvUrls?: string[];
  certificatesUrls?: string[];
  imagesUrls?: string[];
  payment1Urls?: string[];
  payment2Urls?: string[];
  deliveryUrls?: string[];
  cvUrls?: string[]; // Generated CV files
  cvGeneratedAt?: Timestamp; // When CV was generated

  notes?: string;
  conversation?: string;
  deliveryLink?: string;
  taskDate: Timestamp;
  createdAt: Timestamp;
  createdBy: string;
  updatedAt: Timestamp;
  completedAt?: Timestamp;

  dueDate: Timestamp;

  // Airtable Integration
  airtableRecordId?: string; // ID of the record in Airtable

  // SMS Payment Matching - ربط رسالة الدفع
  linkedSmsPaymentId?: string; // معرف رسالة SMS المرتبطة
  linkedSmsPaymentId2?: string; // معرف رسالة SMS الثانية (للدفعة الثانية)
  hasUnlinkedPayment?: boolean; // علامة للمهام التي لها دفعات ولكن لم يتم ربط SMS

  // Payment Verification - التحقق من الدفع
  paymentVerified?: boolean; // هل تم التحقق من السكرين شوت
  paymentVerificationStatus?: 'pending' | 'matched' | 'mismatched' | 'approved'; // حالة التحقق
  extractedPaymentAmount?: number; // المبلغ المستخرج من السكرين شوت
  paymentVerificationNote?: string; // ملاحظة التحقق
  paymentVerifiedAt?: Timestamp; // تاريخ التحقق
  paymentApprovedBy?: string; // الأدمن الذي وافق على الدفعة
  paymentApprovedAt?: Timestamp; // تاريخ الموافقة

  // QC Checklist — فحص الجودة
  qcChecklist?: TaskQCChecklist;

  // AI Auto-QC Result
  autoQcResult?: {
    passed: boolean;
    score: number;
    issues: AutoQCIssue[];
    checkedAt: Timestamp;
  };

  // Visual QC Result (PDF/image analysis) — per file
  visualQcResults?: { [fileName: string]: VisualQcResult };
  // Legacy single result (backward compat)
  visualQcResult?: VisualQcResult;

  // Rejection tracking
  rejectionCount?: number;
  templateUsed?: string;

  // Delay alert tracking
  delayAlertLevel?: 'none' | 'warning' | 'urgent' | 'critical';
  delayAlertAt?: Timestamp;
  isDelayed?: boolean;

  // Client feedback
  feedbackSent?: boolean;
  clientFeedback?: {
    rating: number;
    comment?: string;
    createdAt: Timestamp;
  };

  // AI-generated CV content
  generatedCV?: {
    professionalSummary: string;
    experienceSection: string;
    educationSection: string;
    skillsSection: string;
    additionalSections?: string;
    fullCvText: string;
    generatedAt: string;
    lastEditedAt?: string;
  };
}

// QC Checklist embedded in task document
export interface TaskQCChecklist {
  items: {
    [checklistItemId: string]: {
      checked: boolean;
      checkedBy: string;
      checkedAt: Timestamp;
    };
  };
  completedAt?: Timestamp;
  isComplete: boolean;
}

// AI Auto-QC Issue
export interface AutoQCIssue {
  field: string;
  severity: 'critical' | 'warning' | 'info';
  originalValue: string;
  cvValue: string;
  description: string;
}

// Visual QC Issue (from PDF/image analysis)
export interface VisualQcIssue {
  description: string;
  severity: 'critical' | 'warning' | 'info';
}

// Visual QC Check Result
export interface VisualQcCheck {
  score: number;
  passed: boolean;
  issues: VisualQcIssue[];
}

// Visual QC Result stored on Task document
export interface VisualQcResult {
  overallScore: number;
  passed: boolean;
  designCheck: VisualQcCheck;
  dataCheck: VisualQcCheck;
  atsCheck: VisualQcCheck;
  contentCheck: VisualQcCheck;
  suggestions: string[];
  checkedAt: Timestamp;
  checkedBy?: string;
  qcNotes?: string;
  analyzedFileName?: string;
}

// Rejection Record — سجل الرفض
export type RejectionCategory = 'data_error' | 'design_issue' | 'ats_fail' | 'client_request' | 'quality' | 'other';

// Conversation QC — تقييم جودة محادثة الواتساب
export interface ConversationQcCheck {
  passed: boolean;
  note: string;
}

export interface ConversationQcResult {
  score: number; // 0-6
  responseTime: ConversationQcCheck;
  diagnosticQuestion: ConversationQcCheck;
  rightPackage: ConversationQcCheck;
  valueBeforePrice: ConversationQcCheck;
  downsell: ConversationQcCheck;
  followUp: ConversationQcCheck;
  summary: string;
  checkedAt: Timestamp;
  checkedBy?: string;
}

export interface Rejection {
  id: string;
  taskId: string;
  taskDisplayId: string;
  clientName: string;
  designerId: string;
  designerName: string;
  rejectedBy: string;
  rejectedByName: string;
  category: RejectionCategory;
  reason: string;
  notes?: string;
  previousStatus: TaskStatus;
  newStatus: 'revision' | 'rejected';
  createdAt: Timestamp;
}

// نوع التحقق من الدفع
export type PaymentVerificationStatus = 'pending' | 'matched' | 'mismatched' | 'approved';

// بيانات سجل التحقق من الدفع
export interface PaymentVerificationLog {
  id: string;
  taskId: string;
  taskRef: string; // رقم المهمة
  clientId?: string;
  clientName: string;
  clientPhone: string;
  moderatorId: string;
  moderatorName?: string;
  
  // المبالغ
  recordedAmount: number; // المبلغ المسجل في النظام
  extractedAmount: number; // المبلغ المستخرج من السكرين شوت
  difference: number; // الفرق (extractedAmount - recordedAmount)
  differencePercentage: number; // نسبة الاختلاف
  
  // صور الإيصالات
  paymentScreenshots: string[];
  
  // الحالة
  status: PaymentVerificationStatus;
  
  // الموافقة
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: Timestamp;
  approvalNote?: string;
  
  // التواريخ
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Notification {
  id: string;
  userId: string;
  title: string;
  message: string;
  body?: string;
  isRead: boolean;
  link?: string;
  createdAt: Timestamp;
  type?: 'task' | 'system' | 'payment' | 'escalation' | 'quality';
  taskId?: string;
}

export interface UserPayout {
  userId: string;
  userName: string;
  servicesCount: number; // عدد الخدمات
  totalRevenue: number; // إجمالي financialPaid
  advertisingCost: number; // عدد الخدمات × سعر الخدمة
  netProfit: number; // الربح بعد طرح الإعلان
  salary: number; // الراتب النهائي
  percentage: number; // النسبة (25% للمصممين، 15% للمودريتورات)
  defaultPercentage: number; // النسبة الافتراضية
  isCustomPercentage: boolean; // هل النسبة مخصصة أم افتراضية
}

// بيانات راتب المدير (مدير المصممين / مدير المودريتور)
export interface ManagerPayout {
  userId: string;
  userName: string;
  managerType: 'designer_manager' | 'moderator_manager'; // نوع المدير
  teamTotalNetProfit: number; // إجمالي صافي ربح الفريق
  salary: number; // الراتب النهائي = صافي ربح الفريق × 10%
  percentage: number; // النسبة (10% افتراضي)
  defaultPercentage: number; // النسبة الافتراضية
  isCustomPercentage: boolean; // هل النسبة مخصصة أم افتراضية
  teamMembersCount: number; // عدد أعضاء الفريق
}

export interface MonthlySalary {
  id: string;
  year: number;
  month: number; // 1-12
  advertisingCost: number; // تكلفة الإعلان للشهر
  totalServices: number; // إجمالي عدد الخدمات في الشهر
  costPerService: number; // تكلفة الخدمة الواحدة
  designerPayouts: { [userId: string]: UserPayout };
  moderatorPayouts: { [userId: string]: UserPayout };
  managerPayouts?: { [userId: string]: ManagerPayout }; // رواتب المديرين
  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string; // admin userId
}

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'cancelled';

export interface InvoiceItem {
  description: string; // وصف الخدمة
  quantity: number; // الكمية (عادة 1)
  unitPrice: number; // سعر الوحدة
  total: number; // الإجمالي
  serviceType?: ServiceType; // نوع الخدمة
}

export interface Invoice {
  id: string;
  invoiceNumber: string; // رقم الفاتورة (INV-2024-001)

  // بيانات العميل
  clientId?: string;
  clientName: string;
  clientEmail?: string;
  clientPhone: string;
  clientAddress?: string;

  // بيانات الشركة
  companyName: string;
  companyAddress: string;
  companyPhone: string;
  companyEmail: string;
  companyTaxId?: string; // الرقم الضريبي
  companyLogo?: string; // URL للوجو

  // تفاصيل الفاتورة
  items: InvoiceItem[];
  subtotal: number; // المجموع قبل الضريبة
  taxRate: number; // نسبة الضريبة (14% مثلاً)
  taxAmount: number; // قيمة الضريبة
  discount: number; // الخصم
  total: number; // المجموع النهائي

  // الدفع
  paidAmount: number; // المبلغ المدفوع
  remainingAmount: number; // المبلغ المتبقي
  paymentMethod?: string; // طريقة الدفع

  // التواريخ
  issueDate: Timestamp; // تاريخ الإصدار
  dueDate: Timestamp; // تاريخ الاستحقاق
  paidDate?: Timestamp; // تاريخ الدفع

  // الحالة
  status: InvoiceStatus;

  // مرجع المهمة (اختياري)
  taskId?: string;
  taskRef?: string; // رقم المهمة للعرض

  // ملاحظات
  notes?: string;
  terms?: string; // الشروط والأحكام

  // البيانات الإدارية
  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string; // userId

  // إضافات
  currency: 'EGP' | 'USD' | 'SAR'; // العملة
  languageCode: 'ar' | 'en'; // لغة الفاتورة
}

// --- Daily Profits Data Structures ---

// بيانات مصروفات Facebook
export interface FacebookAdSpend {
  date: string;
  spend: number; // المبلغ بالجنيه
  impressions: number;
  clicks: number;
  accountId: string;
}

// تفصيل طرق الدفع
export interface PaymentBreakdown {
  method: string;
  amount: number;
  count: number;
}

// بيانات الأرباح اليومية
export interface DailyProfitData {
  date: Date;
  totalRevenue: number; // إجمالي الإيرادات
  adSpend: number; // مصروف الإعلان
  adSpendWithVAT: number; // مصروف الإعلان + 18%
  netProfit: number; // صافي الربح
  moderatorShare: number; // نسبة المودريتور (20%)
  designerShare: number; // نسبة المصمم (30%)
  ownerProfit: number; // صافي ربح المالك (50%)
  clientsCount: number; // عدد العملاء
  tasksCount: number; // عدد المهام
  paymentBreakdown: PaymentBreakdown[];
}

// إعدادات Facebook API
export interface FacebookAPIConfig {
  appId: string;
  appSecret: string;
  accessToken: string;
  adAccountId: string;
}

// --- SMS Payments Data Structures ---

// رسالة دفع SMS من تطبيق الأتمتة
export interface SmsPayment {
  id: string;
  sender: string; // رقم المرسل (البنك)
  message: string; // نص الرسالة
  extractedAmount: number | null; // المبلغ المستخرج
  currency: string; // العملة
  timestamp: Timestamp; // وقت استلام الرسالة
  receivedAt: Timestamp; // وقت الحفظ في النظام
  sim?: string; // رقم الشريحة
  receiverNumber?: string; // رقم المحفظة المستلمة (VF-Cash)
  senderName?: string; // الاسم الكامل للمرسل (مستخرج من الرسالة)
  isMatched: boolean; // هل تم مطابقته مع مهمة
  matchedTaskId?: string; // رقم المهمة المطابقة
  matchedAt?: Timestamp; // وقت المطابقة
  matchedClientName?: string; // اسم العميل المطابق
  matchedFromScreenshot?: boolean; // هل تمت المطابقة من سكرين شوت
  notes?: string; // ملاحظات
}

// إحصائيات رسائل المدفوعات
export interface SmsPaymentsStats {
  totalMessages: number;
  totalAmount: number;
  matchedCount: number;
  unmatchedCount: number;
  todayMessages: number;
  todayAmount: number;
}

// --- InstaPay Comparison Data Structures ---

// معاملة من كشف البنك (PDF)
export interface BankTransaction {
  amount: number;
  senderName: string;
  date: string;
  time: string;
  description: string;
  reference?: string;
}

// دفعة مسجلة في النظام
export interface TaskPaymentForComparison {
  taskId: string;
  taskRef: string;
  clientName: string;
  clientPhone: string;
  amount: number;
  paymentMethod: string;
  paymentDate?: string;
  senderName?: string;
}

// نتيجة مطابقة واحدة
export interface MatchedTransaction {
  pdfTransaction: BankTransaction;
  taskPayment: TaskPaymentForComparison;
  matchConfidence: 'high' | 'medium' | 'low';
}

// معاملة مفقودة
export interface MissingTransaction {
  taskPayment: TaskPaymentForComparison;
  reason: string;
}

// ملخص المقارنة
export interface ComparisonSummary {
  totalInPdf: number;
  totalInSystem: number;
  matchedCount: number;
  missingCount: number;
  totalAmountPdf: number;
  totalAmountSystem: number;
}

// نتيجة المقارنة الكاملة
export interface InstapayComparisonResult {
  success: boolean;
  comparisonId?: string;
  month: string;
  summary: ComparisonSummary;
  matched: MatchedTransaction[];
  missing: MissingTransaction[];
  error?: string;
}

// سجل المقارنة المحفوظ في Firestore
export interface InstapayComparisonRecord {
  id: string;
  comparedAt: Date | string;
  month: string;
  comparedBy: string;
  summary: ComparisonSummary;
  matchedCount: number;
  missingCount: number;
  matchedTasks: Array<{
    taskId: string;
    taskRef: string;
    amount: number;
    clientName: string;
    pdfSenderName: string;
    confidence: 'high' | 'medium' | 'low';
  }>;
  missingTasks: Array<{
    taskId: string;
    taskRef: string;
    amount: number;
    clientName: string;
    reason: string;
  }>;
}

// --- Follow-up Pipeline (Leads) ---

export type LeadStage = 'new' | 'in_conversation' | 'thinking' | 'sold' | 'lost';

export type LeadSource = 'facebook' | 'instagram' | 'whatsapp' | 'referral' | 'website' | 'other';

export const LEAD_STAGES: Record<LeadStage, { label: string; color: string; bgColor: string }> = {
  new: { label: 'جديد', color: 'text-blue-600 dark:text-blue-400', bgColor: 'bg-blue-50 dark:bg-blue-950' },
  in_conversation: { label: 'في محادثة', color: 'text-amber-600 dark:text-amber-400', bgColor: 'bg-amber-50 dark:bg-amber-950' },
  thinking: { label: 'يفكر', color: 'text-purple-600 dark:text-purple-400', bgColor: 'bg-purple-50 dark:bg-purple-950' },
  sold: { label: 'تم البيع', color: 'text-green-600 dark:text-green-400', bgColor: 'bg-green-50 dark:bg-green-950' },
  lost: { label: 'خسارة', color: 'text-red-600 dark:text-red-400', bgColor: 'bg-red-50 dark:bg-red-950' },
};

export const LEAD_SOURCES: Record<LeadSource, string> = {
  facebook: 'فيسبوك',
  instagram: 'إنستجرام',
  whatsapp: 'واتساب',
  referral: 'إحالة',
  website: 'موقع',
  other: 'أخرى',
};

export interface Lead {
  id: string;
  clientName: string;
  clientPhone: string;
  clientEmail?: string;
  stage: LeadStage;
  source: LeadSource;
  assignedModerator: string;
  assignedModeratorName?: string;
  expectedPackage?: ServiceType;
  expectedAmount?: number;
  lostReason?: string;
  notes?: string;
  nextFollowUpDate?: Timestamp;
  lastContactDate?: Timestamp;
  followUpCount: number;
  taskId?: string; // linked task when sold
  whatsappConversationId?: string; // linked WhatsApp conversation
  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string;
}

// ============================================
// WhatsApp Cloud API Types
// ============================================

export type WhatsAppMessageType =
  | 'text'
  | 'image'
  | 'document'
  | 'audio'
  | 'video'
  | 'location'
  | 'interactive'
  | 'button'
  | 'reaction'
  | 'sticker'
  | 'contacts'
  | 'template'
  | 'unknown';

export type WhatsAppMessageStatus = 'sent' | 'delivered' | 'read' | 'failed';
export type WhatsAppMessageDirection = 'inbound' | 'outbound';
export type WhatsAppConversationStatus = 'active' | 'waiting' | 'resolved';

export interface WhatsAppMessage {
  id: string;                          // = wamid من Meta (document ID)
  conversationId: string;              // = wa_id (رقم العميل بدون +)
  from: string;                        // رقم المرسل
  to: string;                          // رقم المستقبل
  direction: WhatsAppMessageDirection;
  type: WhatsAppMessageType;
  content: {
    text?: string;
    mediaId?: string;                  // Meta media ID (لتحميل الملف)
    mediaUrl?: string;                 // URL بعد التحميل (بينتهي بعد 5 دقائق من Meta)
    storedMediaUrl?: string;           // URL بعد رفعه على Firebase Storage (دائم)
    mimeType?: string;
    fileName?: string;
    caption?: string;
    latitude?: number;
    longitude?: number;
    templateName?: string;
    buttonReplyId?: string;
    buttonReplyTitle?: string;
    reactionEmoji?: string;
    reactionMessageId?: string;
  };
  status: WhatsAppMessageStatus;
  timestamp: Timestamp;
  metadata?: {
    profileName?: string;              // اسم البروفايل من واتساب
    phoneNumberId?: string;            // رقم البيزنس اللي استقبل
    waId?: string;                     // WhatsApp ID
    errorCode?: number;                // لو الرسالة فشلت
    errorMessage?: string;
  };
  createdAt: Timestamp;
}

export interface WhatsAppConversation {
  id: string;                          // = wa_id (رقم العميل بدون +)
  clientName: string;                  // اسم البروفايل من واتساب
  clientPhone: string;                 // الرقم بصيغة دولية (+201...)
  lastMessage: string;                 // نص أو وصف آخر رسالة
  lastMessageAt: Timestamp;
  lastMessageDirection: WhatsAppMessageDirection;
  unreadCount: number;
  status: WhatsAppConversationStatus;
  assignedModerator?: string;          // user ID — المودريتور المعيّن
  assignedModeratorName?: string;      // اسم المودريتور (للعرض)

  // ربط بالأنظمة الأخرى
  clientId?: string;                   // ربط بـ clients collection
  leadId?: string;                     // ربط بـ leads collection (Follow-up Pipeline)
  taskId?: string;                     // ربط بـ tasks collection

  // إحصائيات
  messageCount: number;                // إجمالي الرسائل
  firstMessageAt: Timestamp;           // وقت أول رسالة
  firstResponseAt?: Timestamp;         // وقت أول رد من المودريتور
  responseTimeSeconds?: number;        // زمن أول رد بالثواني

  // مصدر العميل
  source?: 'facebook_ad' | 'direct' | 'website' | 'referral' | 'unknown';

  // Service window
  serviceWindowExpiresAt?: Timestamp;  // 24h window أو 72h لو من إعلان
  isInServiceWindow: boolean;          // هل لسه نقدر نبعت رسائل مجانية

  createdAt: Timestamp;
  updatedAt: Timestamp;
}

// ============================================
// WhatsApp Broadcast Types
// ============================================

export type BroadcastStatus = 'draft' | 'scheduled' | 'sending' | 'paused' | 'completed' | 'failed';
export type BroadcastAudienceType = 
  | 'all_clients'
  | 'recent_24hours'
  | 'recent_week'
  | 'recent_month'
  | 'recent_3months'
  | 'vip_only'
  | 'ats_only'
  | 'linkedin_only'
  | 'standard_cv_only'
  | 'europass_only'
  | 'gulf_cv_only'
  | 'portfolio_only'
  | 'job_applications_only'
  | 'cv_edit_only'
  | 'custom';
export type BroadcastRecipientStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'replied' | 'failed';
export type BroadcastOptoutSource = 'reply' | 'manual';

export interface BroadcastCustomFilter {
  minSpent?: number;
  maxSpent?: number;
  services?: string[];
  dateRange?: { from: Timestamp; to: Timestamp };
}

export interface BroadcastTargetAudience {
  type: BroadcastAudienceType;
  customFilter?: BroadcastCustomFilter;
}

export interface BroadcastStats {
  totalRecipients: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  optedOut: number;
  blocked: number;
}

export interface Broadcast {
  id: string;
  name: string;
  templateName: string;
  templateLanguage: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  templateComponents?: any[];
  targetAudience: BroadcastTargetAudience;
  stats: BroadcastStats;
  estimatedCost: number;
  actualCost: number;
  status: BroadcastStatus;
  batchSize: number;
  batchDelaySeconds: number;
  currentBatch: number;
  pauseReason?: string;
  createdBy: string;
  createdAt: Timestamp;
  startedAt?: Timestamp;
  completedAt?: Timestamp;
}

export interface BroadcastRecipient {
  id: string;
  clientId: string;
  clientName: string;
  clientPhone: string;
  status: BroadcastRecipientStatus;
  messageId?: string;
  sentAt?: Timestamp;
  deliveredAt?: Timestamp;
  readAt?: Timestamp;
  errorCode?: number;
  errorMessage?: string;
  pricing?: {
    billable: boolean;
    category: 'marketing' | 'utility' | 'authentication';
    model: string;
  };
}

export interface BroadcastOptout {
  id: string;
  phone: string;
  clientName?: string;
  optedOutAt: Timestamp;
  source: BroadcastOptoutSource;
}

// ─── Smart Escalation System ───

export type EscalationReason =
  | 'negative_sentiment'      // العميل زعلان أو بيشتكي
  | 'complex_question'        // سؤال الـ AI مش عارف يجاوبه
  | 'payment_issue'           // مشكلة في الدفع
  | 'explicit_request'        // العميل طلب يكلم حد "عايز أكلم حد"
  | 'long_conversation'       // أكتر من 5 رسائل بدون نتيجة
  | 'high_value'              // مبلغ أكتر من 500 جنيه
  | 'vip_client'              // عميل VIP
  | 'unknown_service';        // طلب خدمة مش في القائمة

export type EscalationStatus = 'pending' | 'assigned' | 'resolved';

export interface Escalation {
  id: string;
  conversationId: string;
  reason: EscalationReason;
  reasonDetails: string;
  aiSummary: string;
  assignedModerator?: string;
  assignedModeratorName?: string;
  clientPhone: string;
  clientName?: string;
  status: EscalationStatus;
  createdAt: Timestamp;
  assignedAt?: Timestamp;
  resolvedAt?: Timestamp;
  resolvedBy?: string;
}

// ─── Conversation Quality Storage ───

export interface StoredConversationQuality {
  id: string;
  conversationId: string;
  moderatorId: string;
  moderatorName: string;
  scores: ConversationQcResult;
  createdAt: Timestamp;
}

// --- Unified WhatsApp Channel Types ---
export type { WhatsAppChannel, ChannelConfig } from '@/lib/channel-config';

export interface Sale {
  id: string;
  clientName: string;
  clientPhone: string;
  conversationId?: string;
  packageId: 'basic' | 'advanced' | 'vip';
  packageName: string;
  originalPrice: number;
  promoCode?: string;
  discount?: number;
  finalAmount: number;
  currency: 'EGP';
  paymentStatus: 'pending' | 'paid' | 'refunded';
  paymentMethod?: 'vodafone_cash' | 'e_wallet' | 'kashier' | 'other';
  notes?: string;
  createdBy: string;
  createdByName: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}
