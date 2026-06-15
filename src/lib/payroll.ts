// مصدر وحيد لمعادلة الرواتب (نسبة / مرتب ثابت).
// تستخدمه صفحة المحاسبة (الحساب الحيّ للأدمن) و /api/my-earnings (صفحة الموظف "نسبتك الان")
// عشان رقم الموظف يطابق رقم المدير بالظبط — ممنوع تكرار المعادلة في مكانين.
import type { UserPayout, SalaryAdjustment, PayrollEntry, PayrollEntryType } from './types/financial';

// النسب الافتراضية للنظام الجديد: المصمم 30% + المودريتور 20% من صافي الربح (الباقي 50% للمالك)
export const DEFAULT_DESIGNER_PERCENTAGE = 30;
export const DEFAULT_MODERATOR_PERCENTAGE = 20;
// نسبة الرواتب المستهدفة من صافي الإيرادات (30% + 20%)
export const TARGET_SALARY_PERCENTAGE = 50;
// ضريبة القيمة المضافة على تكلفة الإعلان
export const VAT_RATE = 0.18;

// النظام القديم (للشهور قبل يونيو 2026 — للقراءة فقط، لا يُحسب بأثر رجعي بالنظام الجديد)
export const OLD_DESIGNER_PERCENTAGE = 25;
export const OLD_MODERATOR_PERCENTAGE = 15;
export const OLD_TARGET_SALARY_PERCENTAGE = 60;
// تاريخ بداية تطبيق النظام الجديد (سنة*12 + شهر) = يونيو 2026
export const NEW_MODEL_FROM_YM = 2026 * 12 + 6;

export interface MonthModel {
  isPastMonth: boolean;
  designerPct: number;
  moderatorPct: number;
  targetPct: number;
  vatRate: number;     // 0.18 للجديد، 0 للقديم
  zeroOnLoss: boolean; // تصفير النسبة في شهر الخسارة (الجديد فقط)
  adByRevenue: boolean; // توزيع الإعلان بنسبة إيراد كل موظف (الجديد)، أو بالتساوي على المهام (القديم)
}

/** قيم النموذج حسب الشهر (قديم للماضي / جديد للحالي والقادم). */
export function getMonthModel(year: number, month: number): MonthModel {
  const isPastMonth = (year * 12 + month) < NEW_MODEL_FROM_YM;
  return {
    isPastMonth,
    designerPct: isPastMonth ? OLD_DESIGNER_PERCENTAGE : DEFAULT_DESIGNER_PERCENTAGE,
    moderatorPct: isPastMonth ? OLD_MODERATOR_PERCENTAGE : DEFAULT_MODERATOR_PERCENTAGE,
    targetPct: isPastMonth ? OLD_TARGET_SALARY_PERCENTAGE : TARGET_SALARY_PERCENTAGE,
    vatRate: isPastMonth ? 0 : VAT_RATE,
    zeroOnLoss: !isPastMonth,
    adByRevenue: !isPastMonth,
  };
}

// الحد الأدنى من حقول المهمة المطلوبة لحساب الراتب.
export interface PayrollTask {
  financialPaid?: number;
  services?: unknown[];
  clientFeedback?: { rating?: number } | null;
}

// المُجمّعات على مستوى الشهر (تُحسب مرة واحدة وتُمرَّر لكل موظف).
export interface MonthAggregates {
  totalMonthRevenue: number;  // مجموع financialPaid لكل مهام الشهر المدفوعة
  totalCostPool: number;      // الإعلان شامل الضريبة + المصاريف الإضافية
  adCostPerTask: number;      // totalCostPool / عدد المهام (للنظام القديم بالتساوي)
  isLoss: boolean;            // التكاليف > الإيراد
  model: MonthModel;
}

export interface BuildUserPayoutParams {
  userId: string;
  userName: string;
  role: 'designer' | 'moderator';
  userTasks: PayrollTask[];          // مهام هذا الموظف المدفوعة لهذا الشهر فقط
  customPercentage?: number | null;
  salaryType?: 'percentage' | 'fixed';
  fixedSalary?: number;
  agg: MonthAggregates;
}

/**
 * يحسب راتب موظف واحد (نسبة أو ثابت) — نفس منطق صفحة المحاسبة بالحرف.
 * النتيجة UserPayout قبل التعديل اليدوي والسلف/الجزاءات (دي تتطبّق فوقها بدوال منفصلة).
 */
export function buildUserPayout(p: BuildUserPayoutParams): UserPayout {
  const { agg } = p;
  const { model } = agg;

  const tasksCount = p.userTasks.length;
  const servicesCount = p.userTasks.reduce((sum, t) => sum + (t.services?.length || 0), 0);
  const totalRevenue = p.userTasks.reduce((sum, t) => sum + (t.financialPaid || 0), 0);

  // نصيب الموظف من التكاليف: الجديد بنسبة إيراده، القديم بعدد مهامه (بالتساوي)
  const adCost = model.adByRevenue
    ? (agg.totalMonthRevenue > 0 ? agg.totalCostPool * (totalRevenue / agg.totalMonthRevenue) : 0)
    : tasksCount * agg.adCostPerTask;

  // صافي ربح الموظف = إيراداته − نصيبه من التكاليف (لا يقل عن صفر)
  const netProfit = Math.max(0, totalRevenue - adCost);

  const defaultPct = p.role === 'designer' ? model.designerPct : model.moderatorPct;

  // ── مرتب ثابت (مثل سارة ناصر): مبلغ شهري ثابت، لا نسبة، ولا يُصفّر في شهر الخسارة.
  //    (النظام القديم لا يدعم الثابت — يُرجَّع للنسبة القديمة.)
  if (!model.isPastMonth && p.salaryType === 'fixed') {
    const fixed = Math.max(0, p.fixedSalary || 0);
    return {
      userId: p.userId,
      userName: p.userName || 'بدون اسم',
      servicesCount,
      totalRevenue,
      advertisingCost: adCost,
      netProfit,
      salary: fixed,
      percentage: 0,
      defaultPercentage: defaultPct,
      isCustomPercentage: false,
      isFixedSalary: true,
      ratingBonus: 0,
      ratingExcellent: 0,
      ratingNegative: 0,
    };
  }

  // النسبة المخصصة للنظام الجديد فقط؛ الشهور القديمة تستخدم الافتراضي القديم (مش بأثر رجعي)
  const percentage = model.isPastMonth ? defaultPct : (p.customPercentage ?? defaultPct);
  const isCustomPercentage = !model.isPastMonth && p.customPercentage !== undefined && p.customPercentage !== null;

  // راتب النسبة = صافي الربح × النسبة — في شهر الخسارة = صفر (النظام الجديد فقط)
  const pctSalary = (model.zeroOnLoss && agg.isLoss) ? 0 : netProfit * (percentage / 100);

  // مكافأة/خصم التقييمات (النظام الجديد فقط): +1% من صافي الربح لكل 10 ممتاز، −1% لكل 10 سلبي
  let ratingExcellent = 0;
  let ratingNegative = 0;
  p.userTasks.forEach(t => {
    const r = t.clientFeedback?.rating;
    if (typeof r === 'number') {
      if (r >= 5) ratingExcellent++;
      else if (r <= 2) ratingNegative++;
    }
  });
  const ratingUnits = Math.floor(ratingExcellent / 10) - Math.floor(ratingNegative / 10);
  const ratingBonus = (model.adByRevenue && !agg.isLoss) ? netProfit * (ratingUnits / 100) : 0;
  const salary = Math.max(0, pctSalary + ratingBonus); // خصم التقييم ما يخليش الراتب سالب

  return {
    userId: p.userId,
    userName: p.userName || 'بدون اسم',
    servicesCount,
    totalRevenue,
    advertisingCost: adCost,
    netProfit,
    salary,
    percentage,
    defaultPercentage: defaultPct,
    isCustomPercentage,
    ratingBonus,
    ratingExcellent,
    ratingNegative,
  };
}

/** تطبيق الخصم/الإضافة اليدوية الواحدة (من مستند الشهر) على راتب موظف. */
export function applyAdjustment(p: UserPayout, adj?: SalaryAdjustment): UserPayout {
  if (!adj || !adj.value) return p;
  const adjustmentAmount = adj.mode === 'percent' ? p.salary * (adj.value / 100) : adj.value;
  return {
    ...p,
    baseSalary: p.salary,
    salary: p.salary + adjustmentAmount,
    adjustmentAmount,
    adjustmentMode: adj.mode,
    adjustmentValue: adj.value,
  };
}

/** صافي تأثير السلف/الجزاءات/المكافآت: مكافأة (+)، سلفة/جزاء (−). */
export function computeEntriesNet(entries: Array<{ type: PayrollEntryType; amount: number }>): number {
  return entries.reduce((sum, e) => sum + (e.type === 'bonus' ? (e.amount || 0) : -(e.amount || 0)), 0);
}

/** تطبيق صافي السلف/الجزاءات فوق الراتب (بعد التعديل اليدوي). لا ينزل بالراتب تحت الصفر. */
export function applyEntries(p: UserPayout, entries: PayrollEntry[]): UserPayout {
  if (!entries || entries.length === 0) return p;
  const net = computeEntriesNet(entries);
  if (!net) return p;
  return { ...p, salary: Math.max(0, p.salary + net) };
}
