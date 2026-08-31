import { Timestamp } from 'firebase/firestore';
import type { CvSkill } from './cv';

export type MessageCategory = 'greeting' | 'status_update' | 'payment' | 'delivery' | 'follow_up' | 'custom';

export interface MessageTemplate {
  id: string;
  title: string;
  content: string;
  category: MessageCategory;
  variables: string[];
  isDefault: boolean;
  createdBy?: string;
  createdAt: Timestamp;
  usageCount: number;
}

export const DEFAULT_MESSAGE_TEMPLATES: Omit<MessageTemplate, 'id' | 'createdAt' | 'usageCount'>[] = [
  { title: 'ترحيب بعميل جديد', content: 'أهلاً وسهلاً {clientName} 👋\nشكراً لتواصلك معنا!\nأنا {moderatorName} وسأكون مسؤولاً عن متابعة طلبك.\nكيف يمكنني مساعدتك اليوم؟', category: 'greeting', variables: ['clientName', 'moderatorName'], isDefault: true },
  { title: 'شكر على الطلب', content: 'شكراً لك {clientName} على طلبك! 🙏\nرقم طلبك: #{taskId}\nسيتم التواصل معك قريباً بخصوص التفاصيل.', category: 'greeting', variables: ['clientName', 'taskId'], isDefault: true },
  { title: 'بدء العمل على الطلب', content: 'مرحباً {clientName} 🎨\nنود إعلامك أننا بدأنا العمل على طلبك #{taskId}.\nالمصمم المسؤول: {designerName}\nالوقت المتوقع للتسليم: {deliveryTime}', category: 'status_update', variables: ['clientName', 'taskId', 'designerName', 'deliveryTime'], isDefault: true },
  { title: 'الطلب قيد المراجعة', content: 'مرحباً {clientName} ✨\nطلبك #{taskId} الآن في مرحلة المراجعة النهائية.\nسيتم إرسال النتيجة خلال وقت قصير.', category: 'status_update', variables: ['clientName', 'taskId'], isDefault: true },
  { title: 'تذكير بالدفع', content: 'مرحباً {clientName} 💰\nهذا تذكير ودي بأن المبلغ المتبقي لطلبك #{taskId} هو {remainingAmount} جنيه.\nيرجى إتمام الدفع لاستلام الطلب.', category: 'payment', variables: ['clientName', 'taskId', 'remainingAmount'], isDefault: true },
  { title: 'تأكيد استلام الدفع', content: 'شكراً {clientName} 🎉\nتم استلام المبلغ {amount} جنيه بنجاح!\nسنقوم بإرسال طلبك فوراً.', category: 'payment', variables: ['clientName', 'amount'], isDefault: true },
  { title: 'تسليم الطلب', content: 'مرحباً {clientName} 🎁\nيسعدنا إبلاغك أن طلبك #{taskId} جاهز!\n\n📎 رابط التحميل:\n{deliveryLink}\n\nنتمنى أن ينال إعجابك!', category: 'delivery', variables: ['clientName', 'taskId', 'deliveryLink'], isDefault: true },
  { title: 'طلب تقييم', content: 'شكراً لك {clientName} على ثقتك بنا! ⭐\nنتمنى أن تكون راضياً عن الخدمة.\nسنكون سعداء بتقييمك ورأيك لتحسين خدماتنا.', category: 'follow_up', variables: ['clientName'], isDefault: true },
  { title: 'متابعة عميل', content: 'مرحباً {clientName} 👋\nنتمنى أنك بخير!\nهل لديك أي استفسارات أو تحتاج مساعدة إضافية؟\nنحن هنا لخدمتك.', category: 'follow_up', variables: ['clientName'], isDefault: true },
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

/**
 * أنواع الخدمات. الترتيب هنا مالوش معنى — التوجيه (مين ينفّذ) في
 * `src/lib/service-routing.ts` والتسعير في `src/lib/pricing-config.ts`.
 *
 * ⚠️ إضافة بس، من غير حذف: القيم دي محفوظة كنصوص جوّه حقل `services[].type` على
 * مستندات `tasks` — آلاف المستندات. حذف أي قيمة معناه تاسكات قديمة نوعها بقى
 * مش معروف.
 *
 * «لاندنج بيدج» اتضافت لأن الخدمة كانت متباعة ومتسعّرة (أفراد 1500 / شركات 2500)
 * ومكانش ليها نوع في الفورم — فكانت بتتسجّل تحت «بورتفوليو أعمال»، واللي بيخلي
 * التوجيه مستحيل: البورتفوليو على المودريتور واللاندنج على مصمم خارجي.
 *
 * «وظيفتك علينا» رجعت بقرار المالك (أغسطس 2026) كاسم باقة ونوع خدمة.
 * ⚠️ المنع على الـAI **باقي**: ممنوع يوعد بوظيفة أو يضمن توظيف
 * (`hallucination-guard.ts` و`field-knowledge.ts` و`faq-cache.ts`). الاسم رجع،
 * الوعد لأ.
 */
export type ServiceType =
  | 'سيرة ذاتية (ATS)'
  | 'سيرة ذاتية (Standard)'
  | 'تحسين بروفايل لينكدإن'
  | 'سيرة ذاتية بنمط Europass'
  | 'بورتفوليو أعمال'
  | 'لاندنج بيدج'
  | 'تنسيق وتجهيز 10 مواقع توظيف'
  | 'تعديل/تحسين السيرة'
  | 'سيرة ذاتية بنمط الخليج'
  | 'وظيفتك علينا';

export type LanguageType =
  | 'عربي' | 'إنجليزي' | 'ثنائي (ع+E)' | 'فرنسي' | 'ألماني'
  | 'صيني' | 'ياباني' | 'روسي' | 'برتغالي';

export type DeliveryTimeType =
  | '3 ساعات' | '6 ساعات' | '12 ساعة' | '24 ساعة' | '48 ساعة' | '72 ساعة';

export interface Service {
  type: ServiceType;
  language: LanguageType;
  deliveryTime: DeliveryTimeType;
  notes?: string;
}

export type TaskStatus = 'new' | 'in_progress' | 'submitted' | 'to_review' | 'done' | 'cancelled' | 'revision' | 'rejected';
export type TaskPriority = 'low' | 'medium' | 'high';
export type PaymentStatus = 'unpaid' | 'partial' | 'paid';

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
  regular: { tier: 'regular', label: 'Regular', labelAr: 'عادي', minSpent: 0, minTasks: 0, color: 'text-gray-600 dark:text-gray-400', bgColor: 'bg-gray-100 dark:bg-gray-800', icon: '👤' },
  silver: { tier: 'silver', label: 'Silver', labelAr: 'فضي', minSpent: 200, minTasks: 2, color: 'text-slate-600 dark:text-slate-300', bgColor: 'bg-slate-100 dark:bg-slate-800', icon: '🥈' },
  gold: { tier: 'gold', label: 'Gold', labelAr: 'ذهبي', minSpent: 600, minTasks: 5, color: 'text-yellow-600 dark:text-yellow-400', bgColor: 'bg-yellow-100 dark:bg-yellow-900/30', icon: '🥇' },
  vip: { tier: 'vip', label: 'VIP', labelAr: 'مميز', minSpent: 1500, minTasks: 10, color: 'text-purple-600 dark:text-purple-400', bgColor: 'bg-purple-100 dark:bg-purple-900/30', icon: '⭐' },
  platinum: { tier: 'platinum', label: 'Platinum', labelAr: 'بلاتيني', minSpent: 3000, minTasks: 20, color: 'text-cyan-600 dark:text-cyan-400', bgColor: 'bg-gradient-to-r from-cyan-100 to-blue-100 dark:from-cyan-900/30 dark:to-blue-900/30', icon: '💎' },
};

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
  tier?: ClientTier;
  manualTier?: boolean;
  tierUpdatedAt?: Timestamp;
  tags?: string[];
  priority?: 'low' | 'normal' | 'high';
  linkedIn?: string;
  country?: string;
  birthYear?: number;
  campaignId?: string;
}

export interface Campaign {
  id: string;
  name: string;
  welcomeMessage: string;
  whatsappSource: string;
  isActive: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string;
}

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

export interface AutoQCIssue {
  field: string;
  severity: 'critical' | 'warning' | 'info';
  originalValue: string;
  cvValue: string;
  description: string;
}

export interface VisualQcIssue {
  description: string;
  severity: 'critical' | 'warning' | 'info';
}

export interface VisualQcCheck {
  score: number;
  passed: boolean;
  issues: VisualQcIssue[];
}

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

export type RejectionCategory = 'data_error' | 'design_issue' | 'ats_fail' | 'client_request' | 'quality' | 'other';

export interface ConversationQcCheck {
  passed: boolean;
  note: string;
}

export interface ConversationQcResult {
  score: number;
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

export interface Task {
  id: string;
  taskId: string;
  campaignId?: string;
  campaignName?: string;
  clientId?: string;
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
  clientLinkedIn?: string;
  clientCountry?: string;
  clientBirthYear?: number;
  /**
   * Three CV inputs the system has always collected but never had anywhere to
   * put. The funnel gathers them into `funnelState.vars`, and the CV-file
   * importer returns them from an uploaded PDF, but `Task` had no home for
   * them — so every path that produced a task dropped them on the floor, and
   * the moderator re-asked the client for information they had already given.
   *
   * `clientIndustry` in particular was being LOST SILENTLY: it is part of
   * `CvDataInput` and the site's bridge schema strips unknown keys without
   * complaining, so nothing ever reported the loss.
   *
   * Optional and additive — no existing task needs a backfill, and the
   * Firestore rules for `tasks` gate delivery and financial fields only, not a
   * field whitelist, so writing these needs no rules change.
   */
  clientIndustry?: string;
  englishLevel?: string;
  achievements?: string;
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
  paymentMethod2?: string;
  oldCvUrls?: string[];
  certificatesUrls?: string[];
  imagesUrls?: string[];
  payment1Urls?: string[];
  payment2Urls?: string[];
  deliveryUrls?: string[];
  cvUrls?: string[];
  cvGeneratedAt?: Timestamp;
  notes?: string;
  conversation?: string;
  // الربط بمحادثة واتساب: مُعرّف محادثة الإنبوكس (= رقم العميل digits-only) أو رقم خارجي
  conversationId?: string | null;
  conversationLinkSource?: 'manual' | 'auto' | null;
  isExternalTask?: boolean;
  deliveryLink?: string;
  /**
   * المبلغ المحصّل بطريقة الدفع التانية (paymentMethod2). بيتكتب من /api/tasks/add-payment
   * ومرآة البريدج. المهام الأقدم من الحقل ده بترجع لتقسيم تقريبي نص-نص في تفصيل طرق الدفع.
   */
  paymentAmount2?: number;
  /** حذف ناعم — بيتكتب من الأرشفة الجماعية وأداة الحذف في MCP؛ الواجهات بتخفيه. */
  archived?: boolean;
  taskDate: Timestamp;
  createdAt: Timestamp;
  createdBy: string;
  updatedAt: Timestamp;
  completedAt?: Timestamp;
  dueDate: Timestamp;
  /**
   * الهدف الداخلي للتسليم (ساعتين للسيرة الذاتية، قرار المالك أغسطس 2026).
   *
   * منفصل عن `dueDate` عن قصد: `dueDate` هو الوعد اللي العميل سمعه (3–72 ساعة)،
   * وده اللي الإدارة بتقيس بيه الفريق. الهامش بينهم هو اللي بيخلي خدمة «التسليم
   * المستعجل» لسه ليها معنى.
   *
   * غير موجود = مفيش هدف داخلي لنوع الخدمة ده (بورتفوليو / لينكدإن / لاندنج).
   */
  internalTargetAt?: Timestamp | null;
  airtableRecordId?: string;
  linkedSmsPaymentId?: string;
  linkedSmsPaymentId2?: string;
  hasUnlinkedPayment?: boolean;
  appliedPaymentMessageIds?: string[]; // رسائل واتساب اللي اتطبّقت دفعاتها (idempotency لمنع الازدواج)
  appliedPaymentRefs?: string[]; // أرقام مرجعية لرسائل SMS اتطبّقت دفعاتها (idempotency للمطابق التلقائي)
  paymentVerified?: boolean;
  paymentVerificationStatus?: 'pending' | 'matched' | 'mismatched' | 'approved';
  extractedPaymentAmount?: number;
  paymentVerificationNote?: string;
  paymentVerifiedAt?: Timestamp;
  paymentApprovedBy?: string;
  paymentApprovedAt?: Timestamp;
  qcChecklist?: TaskQCChecklist;
  autoQcResult?: {
    passed: boolean;
    score: number;
    issues: AutoQCIssue[];
    checkedAt: Timestamp;
  };
  visualQcResults?: { [fileName: string]: VisualQcResult };
  visualQcResult?: VisualQcResult;
  rejectionCount?: number;
  templateUsed?: string;
  delayAlertLevel?: 'none' | 'warning' | 'urgent' | 'critical';
  delayAlertAt?: Timestamp;
  isDelayed?: boolean;
  // Designer WhatsApp task alerts (separate from the createdAt-based delayAlert* state machine).
  designerDueSoonAlertAt?: Timestamp; // dedup flag: 12h-before-deadline not-started reminder fired once
  designerStartNowAlertAt?: Timestamp; // dedup flag: "start now" urgency reminder fired once
  designerAckedAt?: Timestamp;        // designer tapped "تم الاستلام" / "بدأت العمل"
  designerRejectedAt?: Timestamp;     // designer tapped "رفض المهمة"
  feedbackSent?: boolean;
  pointsAwarded?: boolean; // dedup flag: gamification points granted once on completion
  clientFeedback?: {
    rating: number;
    comment?: string;
    createdAt: Timestamp;
  };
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
