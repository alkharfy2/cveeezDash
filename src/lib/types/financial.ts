import { Timestamp } from 'firebase/firestore';
import type { ServiceType } from './task';

export type PaymentVerificationStatus = 'pending' | 'matched' | 'mismatched' | 'approved';

export interface PaymentVerificationLog {
  id: string;
  taskId: string;
  taskRef: string;
  clientId?: string;
  clientName: string;
  clientPhone: string;
  moderatorId: string;
  moderatorName?: string;
  recordedAmount: number;
  extractedAmount: number;
  difference: number;
  differencePercentage: number;
  paymentScreenshots: string[];
  status: PaymentVerificationStatus;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: Timestamp;
  approvalNote?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

// سطر واحد من تفصيل عمولة الشرائح (نظام المرتب الثابت + العمولة، أغسطس 2026).
export interface CommissionTierBreakdown {
  percent: number;
  fromTask: number;
  toTask: number | null;
  tasks: number;   // عدد مهام الموظف اللي وقعت في الشريحة دي
  base: number;    // مجموع صافي ربحها بعد الإعلان
  amount: number;  // base × percent%
}

// خصم/إضافة يدوية على راتب موظف لشهر معيّن (موجب = إضافة، سالب = خصم)
export interface SalaryAdjustment {
  mode: 'amount' | 'percent';
  value: number;
  note?: string;
}

export interface UserPayout {
  userId: string;
  userName: string;
  servicesCount: number;
  totalRevenue: number;
  advertisingCost: number;
  netProfit: number;
  salary: number; // الراتب النهائي (بعد الخصم/الإضافة)
  percentage: number;
  defaultPercentage: number;
  isCustomPercentage: boolean;
  baseSalary?: number; // الراتب قبل الخصم/الإضافة اليدوية
  adjustmentAmount?: number; // قيمة التعديل اليدوي بالجنيه (موجب/سالب)
  adjustmentMode?: 'amount' | 'percent';
  adjustmentValue?: number; // القيمة المدخلة (مبلغ أو نسبة)
  ratingBonus?: number; // مكافأة/خصم التقييمات بالجنيه (مدمجة في salary)
  ratingExcellent?: number; // عدد التقييمات الممتازة في الشهر
  ratingNegative?: number; // عدد التقييمات السلبية في الشهر
  isFixedSalary?: boolean; // موظف بمرتب ثابت (لا نسبة) — salary = المرتب الثابت
  // ── نظام «مرتب ثابت + عمولة شرائح» (أغسطس 2026) ──────────────────────────────
  isFixedPlusCommission?: boolean;
  fixedBase?: number;              // الجزء الثابت من الراتب
  commission?: number;             // إجمالي عمولة الشرائح (مدمجة في salary)
  commissionTaskCount?: number;    // عدد مهام الشهر المحسوبة
  commissionFreeTasks?: number;    // المهام قبل أول شريحة (عمولتها صفر)
  commissionBreakdown?: CommissionTierBreakdown[];
  /**
   * الجزء من الخصم/السلفة اللي الراتب مكفّاش لتغطيته الشهر ده.
   *
   * الراتب بيتقفل عند صفر، فمن غير الحقل ده الفرق كان بيختفي خالص: لا بيتخصم، ولا
   * بيترحّل، ولا بيظهر في أي رقم — فالشركة تخسر باقي السلفة من غير أثر في الدفاتر.
   * بيتعرض للمدير مع زرار «رحّل للشهر الجاي» وللموظف في صفحته (قرار المالك: الترحيل
   * بموافقة الإدارة مش تلقائي، والموظف يشوف المبلغ).
   */
  unrecovered?: number;
}

// سلفة/جزاء/مكافأة لموظف لشهر معيّن. مستقلة عن adjustment اليدوي الواحد في مستند الشهر:
// دي بنود متعدّدة (كل سلفة/جزاء سطر) تُخزَّن في collection 'payroll_entries' ويديرها الأدمن.
//   bonus = إضافة (+) — advance (سلفة) و penalty (جزاء) = خصم (−).
export type PayrollEntryType = 'advance' | 'penalty' | 'bonus';

export interface PayrollEntry {
  id: string;
  userId: string;
  monthKey: string; // 'YYYY-MM'
  type: PayrollEntryType;
  amount: number; // Legacy entries are positive; payroll_v4 lines use signed amounts.
  reason?: string;
  createdAt: Timestamp;
  createdBy: string;
  createdByName?: string;
  // مصدر البند: 'manual' (افتراضي عند غيابه) أو 'attendance_auto' (خصم الحضور المحسوب تلقائيًا).
  // البنود التلقائية بتتكتب بـ id ثابت (attendance_{monthKey}_{uid}) فبتتحدّث مش بتتكرّر.
  source?: 'manual' | 'attendance_auto' | 'rating_auto' | 'payroll_v4';
  lineType?: string;
  cycleKey?: string;
  affectsSalary?: boolean;
  approvedSalary?: number;
  approvedPayroll?: { base: number; commission: number; ratingBonus: number; netProfit: number; unrecoveredCarry: number };
  // إعفاء يدوي من المدير لخصم الحضور التلقائي — الكرون بيحترمه ومبيرجّعش الخصم.
  waived?: boolean;
  // ── إلغاء بدل المسح (أكتوبر 2026 — قاعدة المالك: مفيش مسح لبيانات مالية) ──
  // البند الملغي مبلغه صفر وبيتخبى من القوايم، بس سببه ومبلغه القديم محفوظين.
  voided?: boolean;
  voidedAt?: Timestamp;
  voidReason?: string;
  voidedBy?: string;
  amountBeforeVoid?: number | null;
  // معرّف ثابت لبند «الترحيل للشهر الجاي» — عشان الضغط مرتين مايعملش سلفتين.
  carriedFrom?: string;
}

export interface ManagerPayout {
  userId: string;
  userName: string;
  managerType: 'designer_manager' | 'moderator_manager';
  teamTotalNetProfit: number;
  salary: number;
  percentage: number;
  defaultPercentage: number;
  isCustomPercentage: boolean;
  teamMembersCount: number;
}

export interface MonthlySalary {
  id: string;
  year: number;
  month: number;
  advertisingCost: number;
  additionalCosts?: number; // مصاريف إضافية تتوزع على الكل (النظام الجديد، بدون ضريبة)
  adjustments?: { [userId: string]: SalaryAdjustment }; // خصومات/إضافات يدوية لكل موظف
  totalServices: number;
  /**
   * إجمالي إيراد الشهر وقت الحفظ. الإعلان/المصاريف بيترجعوا من اللقطة أصلاً، فده كان
   * الرقم الوحيد المشتق من المهام اللي فضل بيتحسب لايف — يعني شهر "مجمّد" كان صافي
   * إيراداته وربح المالك بيتحركوا لو أي مهمة في الشهر اتعدّلت بعد الاعتماد.
   * اختياري: اللقطات القديمة اتحفظت من غيره وبترجع للحساب اللايف.
   */
  totalMonthRevenue?: number;
  costPerService?: number; // deprecated: محسوبة سابقاً ولم تعد تُستخدم في معادلة الراتب
  designerPayouts: { [userId: string]: UserPayout };
  moderatorPayouts: { [userId: string]: UserPayout };
  managerPayouts?: { [userId: string]: ManagerPayout };
  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string;
  finalized?: boolean;      // شهر مُعتمَد (مجمّد) — يُعرض من اللقطة ومقفول للتعديل
  finalizedAt?: Timestamp;
  finalizedBy?: string;
}

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'cancelled';

export interface InvoiceItem {
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
  serviceType?: ServiceType;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  clientId?: string;
  clientName: string;
  clientEmail?: string;
  clientPhone: string;
  clientAddress?: string;
  companyName: string;
  companyAddress: string;
  companyPhone: string;
  companyEmail: string;
  companyTaxId?: string;
  companyLogo?: string;
  items: InvoiceItem[];
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  discount: number;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  paymentMethod?: string;
  issueDate: Timestamp;
  dueDate: Timestamp;
  paidDate?: Timestamp;
  status: InvoiceStatus;
  taskId?: string;
  taskRef?: string;
  notes?: string;
  terms?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string;
  currency: 'EGP' | 'USD' | 'SAR';
  languageCode: 'ar' | 'en';
}

export interface FacebookAdSpend {
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  accountId: string;
}

export interface PaymentBreakdown {
  method: string;
  amount: number;
  count: number;
}

export interface DailyProfitData {
  date: Date;
  totalRevenue: number;
  adSpend: number;
  adSpendWithVAT: number;
  netProfit: number;
  moderatorShare: number;
  designerShare: number;
  ownerProfit: number;
  clientsCount: number;
  tasksCount: number;
  paymentBreakdown: PaymentBreakdown[];
}

export interface FacebookAPIConfig {
  appId: string;
  appSecret: string;
  accessToken: string;
  adAccountId: string;
}

export interface SmsPayment {
  id: string;
  sender: string;
  message: string;
  extractedAmount: number | null;
  currency: string;
  timestamp: Timestamp;
  receivedAt: Timestamp;
  sim?: string;
  receiverNumber?: string;
  senderName?: string;
  isMatched: boolean;
  matchedTaskId?: string;
  matchedAt?: Timestamp;
  matchedClientName?: string;
  matchedFromScreenshot?: boolean;
  notes?: string;
  // Auto-matcher signals + outcome (Phase 2)
  reference?: string | null;       // الرقم المرجعي/رقم العملية — مفتاح منع الازدواج + المطابقة
  payerPhone?: string | null;      // رقم الدافع (فودافون) — أقوى إشارة هوية
  provider?: 'vodafone' | 'instapay' | 'bank' | 'kashier' | 'other';
  matchStatus?: 'unmatched' | 'claimed' | 'confirmed';
  matchConfidence?: number | null;
  matchReasons?: string[] | null;
  claimedTaskId?: string | null;    // تاسك مرشّح بانتظار موافقة بشرية (isMatched يفضل false)
  claimedClientName?: string | null;
}

export interface SmsPaymentsStats {
  totalMessages: number;
  totalAmount: number;
  matchedCount: number;
  unmatchedCount: number;
  todayMessages: number;
  todayAmount: number;
}

export interface BankTransaction {
  amount: number;
  senderName: string;
  date: string;
  time: string;
  description: string;
  reference?: string;
}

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

export interface MatchedTransaction {
  pdfTransaction: BankTransaction;
  taskPayment: TaskPaymentForComparison;
  matchConfidence: 'high' | 'medium' | 'low';
}

export interface MissingTransaction {
  taskPayment: TaskPaymentForComparison;
  reason: string;
}

export interface ComparisonSummary {
  totalInPdf: number;
  totalInSystem: number;
  matchedCount: number;
  missingCount: number;
  totalAmountPdf: number;
  totalAmountSystem: number;
}

export interface InstapayComparisonResult {
  success: boolean;
  comparisonId?: string;
  month: string;
  summary: ComparisonSummary;
  matched: MatchedTransaction[];
  missing: MissingTransaction[];
  error?: string;
}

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
