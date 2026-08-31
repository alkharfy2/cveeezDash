// مصدر وحيد لمعادلة الرواتب (نسبة / مرتب ثابت).
// تستخدمه صفحة المحاسبة (الحساب الحيّ للأدمن) و /api/my-earnings (صفحة الموظف "نسبتك الان")
// عشان رقم الموظف يطابق رقم المدير بالظبط — ممنوع تكرار المعادلة في مكانين.
import type { UserPayout, SalaryAdjustment, PayrollEntry, PayrollEntryType, CommissionTierBreakdown } from './types/financial';
import type { CommissionTier } from './attendance/settings-types';

/**
 * أنواع الراتب:
 *  - percentage            = نسبة من صافي الربح (النظام الأصلي: مصمم 30% / مودريتور 20%)
 *  - fixed                 = مرتب ثابت بلا عمولة
 *  - fixed_plus_commission = مرتب ثابت + عمولة شرائح على عدد التاسكات (نظام أغسطس 2026)
 */
export type SalaryType = 'percentage' | 'fixed' | 'fixed_plus_commission';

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

/**
 * أول شهر بتتحسب فيه العمولة **بالشرايح** (نسبة واحدة على الشهر كله حسب عدد
 * التاسكات) = سبتمبر 2026، قرار المالك.
 *
 * يونيو–أغسطس 2026 اتحسبوا واتدفعوا بالنظام **التصاعدي** (كل تاسك بنسبة شريحته).
 * لو خلّينا الوضع الجديد يسري عليهم، فتح صفحة المحاسبة على شهر قديم كان هيطلع رقم
 * مختلف عن اللي الموظف قبضه فعلاً — نفس الفخ اللي `NEW_MODEL_FROM_YM` موجود عشانه.
 */
export const SLAB_COMMISSION_FROM_YM = 2026 * 12 + 9;

export interface MonthModel {
  isPastMonth: boolean;
  designerPct: number;
  moderatorPct: number;
  targetPct: number;
  vatRate: number;     // 0.18 للجديد، 0 للقديم
  zeroOnLoss: boolean; // تصفير النسبة في شهر الخسارة (الجديد فقط)
  adByRevenue: boolean; // توزيع الإعلان بنسبة إيراد كل موظف (الجديد)، أو بالتساوي على المهام (القديم)
  /** الشهر ده بيقبل عمولة الشرايح؟ (سبتمبر 2026 وطالع) */
  slabCommissionAllowed: boolean;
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
    slabCommissionAllowed: (year * 12 + month) >= SLAB_COMMISSION_FROM_YM,
  };
}

/**
 * حالات المهمة اللي فلوسها مش إيراد للشركة — الشغل وقف والعميل استرد فلوسه.
 *
 * «rejected» مقصود إنها مش هنا: دي رفض داخلي من المصمم والشغل بيكمل وبيتسلّم،
 * فالعميل دافع فعلاً (قرار المالك، أغسطس 2026).
 */
export const NON_REVENUE_TASK_STATUSES: ReadonlySet<string> = new Set(['cancelled']);

/**
 * هل المهمة دي تتحسب إيراد (وبالتالي تتدفع عليها عمولة)؟
 *
 * المصدر الموحّد للشرط ده. كان متكرر inline في صفحة المحاسبة و/api/my-earnings
 * وصفحة الأرباح اليومية وصفحة التقارير — وكل نسخة كانت بتفلتر بشكل مختلف شوية:
 * التقارير بس هي اللي كانت بتستبعد الملغي، والباقي كان بيحسبه إيراد ويدفع عليه
 * عمولة 30%/20% على فلوس راجعة للعميل.
 */
export function countsAsRevenue(t: { financialPaid?: number | null; status?: string | null }): boolean {
  const paid = Number(t.financialPaid) || 0;
  if (paid <= 0) return false;
  return !NON_REVENUE_TASK_STATUSES.has(String(t.status ?? ''));
}

// الحد الأدنى من حقول المهمة المطلوبة لحساب الراتب.
export interface PayrollTask {
  financialPaid?: number;
  services?: unknown[];
  clientFeedback?: { rating?: number } | null;
  /**
   * وقت إنشاء المهمة — **مطلوب لعمولة الشرائح** لأن النسبة بتتحدد بترتيب المهمة
   * في الشهر («التاسك رقم 22 بتاعك»). من غيره الترتيب بيبقى ترتيب الاستعلام،
   * وده معناه إن نفس الشهر ممكن يطلع عمولتين مختلفتين في صفحتين مختلفتين.
   */
  createdAtMs?: number;
}

/**
 * تحويل مهام الشهر لشكل `PayrollTask` مع ختم وقت الإنشاء بالميلي ثانية.
 *
 * موجودة هنا عشان الشاشات التلاتة (المحاسبة، الأرباح اليومية، /api/my-earnings)
 * تستخرج `createdAtMs` بنفس الطريقة — لو كل واحدة عملتها لوحدها، اختلاف بسيط في
 * قراءة الـTimestamp بيغيّر ترتيب المهام وبالتالي قيمة عمولة الشرائح.
 */
export function toPayrollTasks<T extends { createdAt?: unknown }>(tasks: T[]): Array<T & { createdAtMs: number }> {
  return tasks.map((t) => ({ ...t, createdAtMs: timestampToMs(t.createdAt) }));
}

/** يقبل Timestamp (client أو admin)، Date، رقم، أو نص ISO. */
function timestampToMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  const t = v as { toMillis?: () => number; seconds?: number; _seconds?: number };
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  if (typeof v === 'string') {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

/**
 * عمولة الشرائح التصاعدية: كل مهمة بتاخد نسبة الشريحة اللي وقع فيها **ترتيبها**
 * في الشهر — مش نسبة واحدة على الشهر كله (قرار المالك، أغسطس 2026).
 *
 * `taskNetProfits` = صافي ربح كل مهمة (بعد نصيبها من الإعلان) **مرتّبة زمنياً**.
 * المهام قبل أول شريحة (1..fromTask−1) عمولتها صفر — مغطّاة بالمرتب الثابت.
 */
export function computeTieredCommission(
  taskNetProfits: number[],
  tiers: CommissionTier[],
): { commission: number; taskCount: number; freeTasks: number; topPercent: number; breakdown: CommissionTierBreakdown[] } {
  const sorted = [...tiers].sort((a, b) => a.fromTask - b.fromTask);
  const freeTasks = sorted.length > 0 ? Math.max(0, sorted[0].fromTask - 1) : taskNetProfits.length;

  const acc = new Map<number, CommissionTierBreakdown>();
  let commission = 0;
  let topPercent = 0;

  taskNetProfits.forEach((net, i) => {
    const position = i + 1; // ترتيب المهمة في الشهر (1-based)
    const tier = sorted.find((t) => position >= t.fromTask && (t.toTask === null || position <= t.toTask));
    if (!tier || !(tier.percent > 0)) return;

    const base = Math.max(0, net);
    const amount = base * (tier.percent / 100);
    commission += amount;
    if (tier.percent > topPercent) topPercent = tier.percent;

    const row = acc.get(tier.fromTask) ?? {
      percent: tier.percent, fromTask: tier.fromTask, toTask: tier.toTask,
      tasks: 0, base: 0, amount: 0,
    };
    row.tasks += 1;
    row.base += base;
    row.amount += amount;
    acc.set(tier.fromTask, row);
  });

  return {
    commission,
    taskCount: taskNetProfits.length,
    freeTasks,
    topPercent,
    breakdown: [...acc.values()].sort((a, b) => a.fromTask - b.fromTask),
  };
}

/**
 * عمولة **الشرايح** (النظام الحالي، سبتمبر 2026): عدد تاسكات الشهر بيحدّد شريحة
 * واحدة، ونسبتها بتتطبّق على صافي ربح الشهر **كله** — مش على كل تاسك بنسبة شريحته.
 *
 * الفرق عن `computeTieredCommission` مش تفصيلة: موظف عمل 60 تاسك بياخد 3% على
 * الستين كلهم هنا، بينما التصاعدي كان بيديه 1% على أول 15 و2% على اللي بعدهم وهكذا.
 *
 * ⚠️ الشرايح دي **حافة حادة** عن قصد (قرار المالك): تاسك واحد زيادة على حد الشريحة
 * بيرفع نسبة الشهر كله. عشان كده `countsAsRevenue` + فلترة المهام قبل ما توصل هنا
 * هي خط الدفاع الوحيد ضد تقسيم طلب واحد لتاسكين آخر الشهر.
 */
export function computeSlabCommission(
  taskNetProfits: number[],
  tiers: CommissionTier[],
): { commission: number; taskCount: number; freeTasks: number; topPercent: number; breakdown: CommissionTierBreakdown[] } {
  const sorted = [...tiers].sort((a, b) => a.fromTask - b.fromTask);
  const count = taskNetProfits.length;
  const freeTasks = sorted.length > 0 ? Math.max(0, sorted[0].fromTask - 1) : count;

  const tier = sorted.find((t) => count >= t.fromTask && (t.toTask === null || count <= t.toTask));
  if (!tier || !(tier.percent > 0)) {
    return { commission: 0, taskCount: count, freeTasks, topPercent: 0, breakdown: [] };
  }

  // الأساس = مجموع صافي ربح كل المهام، مش بس اللي فوق حد الشريحة. الجدول بيقول
  // «نسبة العمولة المستحقة من صافي المبيعات» — يعني على الشهر كله لما العدد يتحقق.
  const base = taskNetProfits.reduce((sum, n) => sum + Math.max(0, n), 0);
  const commission = base * (tier.percent / 100);

  return {
    commission,
    taskCount: count,
    freeTasks,
    topPercent: tier.percent,
    breakdown: [{
      percent: tier.percent,
      fromTask: tier.fromTask,
      toTask: tier.toTask,
      tasks: count,
      base,
      amount: commission,
    }],
  };
}

/**
 * صافي ربح كل مهمة على حدة، بنفس معادلة توزيع الإعلان المستخدمة على مستوى الموظف
 * في `buildUserPayout` — فمجموع الأنصبة دي بيساوي نصيب الموظف بالظبط، والفرق بين
 * «إجمالي العمولة» و«صافي ربحه» ما بيبقاش فيه تسريب.
 */
function perTaskNetProfits(tasks: PayrollTask[], agg: MonthAggregates): number[] {
  return tasks.map((t) => {
    const paid = t.financialPaid || 0;
    const adShare = agg.model.adByRevenue
      ? (agg.totalMonthRevenue > 0 ? agg.totalCostPool * (paid / agg.totalMonthRevenue) : 0)
      : agg.adCostPerTask;
    return Math.max(0, paid - adShare);
  });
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
  salaryType?: SalaryType;
  fixedSalary?: number;
  /** شرائح العمولة من إعدادات الحضور — مطلوبة لـ salaryType === 'fixed_plus_commission'. */
  commissionTiers?: CommissionTier[];
  /**
   * طريقة قراءة الشرائح، من `attendance_settings.commissionMode`.
   * غير موجودة = `slab` (النظام الحالي). الشهور قبل `SLAB_COMMISSION_FROM_YM`
   * بتتجاهلها وبتفضل تصاعدية غصب — شوف `model.slabCommissionAllowed`.
   */
  commissionMode?: 'slab' | 'progressive';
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

  // ── مرتب ثابت + عمولة شرائح (نظام أغسطس 2026 للمودريتور) ──────────────────────
  //    الثابت بيتدفع كامل حتى في شهر الخسارة (زي فرع الثابت تحت)، والعمولة بتتصفّر
  //    في الخسارة زي أي نسبة (نفس قاعدة zeroOnLoss). خصومات الحضور مش هنا — بتتطبّق
  //    فوق الناتج ده كبنود payroll_entries عن طريق applyEntries، عشان تظهر مفصّلة
  //    للموظف والمدير وتفضل قابلة للإعفاء اليدوي.
  //
  //    ملاحظة: مكافأة التقييمات (±1% من صافي الربح) **مش** مطبّقة على النظام ده — هي
  //    مصمّمة لموظف دخله كله نسبة، وعلى مرتب ثابت كانت هتضيف تأرجح كبير مش متفق عليه.
  if (!model.isPastMonth && p.salaryType === 'fixed_plus_commission') {
    const fixed = Math.max(0, p.fixedSalary || 0);
    const ordered = [...p.userTasks].sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0));
    const tiers = p.commissionTiers ?? [];
    // الشرايح مسموحة من سبتمبر 2026 بس؛ الشهور اللي قبله بتفضل تصاعدية مهما كان
    // الإعداد، عشان مرتب اتدفع خلاص ما يتغيّرش لما حد يفتح الشهر تاني.
    const useSlab = model.slabCommissionAllowed && (p.commissionMode ?? 'slab') === 'slab';
    const computeCommission = useSlab ? computeSlabCommission : computeTieredCommission;
    const comm = (model.zeroOnLoss && agg.isLoss) || tiers.length === 0
      ? { commission: 0, taskCount: ordered.length, freeTasks: 0, topPercent: 0, breakdown: [] }
      : computeCommission(perTaskNetProfits(ordered, agg), tiers);

    return {
      userId: p.userId,
      userName: p.userName || 'بدون اسم',
      servicesCount,
      totalRevenue,
      advertisingCost: adCost,
      netProfit,
      salary: fixed + comm.commission,
      percentage: comm.topPercent,
      defaultPercentage: defaultPct,
      isCustomPercentage: false,
      isFixedPlusCommission: true,
      fixedBase: fixed,
      commission: comm.commission,
      commissionTaskCount: comm.taskCount,
      commissionFreeTasks: comm.freeTasks,
      commissionBreakdown: comm.breakdown,
      ratingBonus: 0,
      ratingExcellent: 0,
      ratingNegative: 0,
    };
  }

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

/**
 * إعادة حساب راتب النسبة لموظف بنسبة جديدة — بنفس معادلة buildUserPayout.
 *
 * موجودة هنا عشان الصفحات اللي بتغيّر النسبة تكتب مرآة الموظف من نفس المصدر.
 * صفحة المحاسبة كانت بتكرّر السطر ده inline في تلات هاندلرز، وده بالظبط اللي
 * ترويسة الملف بتمنعه — أول تغيير في قاعدة الخسارة/مكافأة التقييم هنا مكانش
 * هيوصلهم، فمرآة الموظف («نسبتك الان») تختلف عن صفحة المحاسبة.
 *
 * ملاحظة: النسخ الـ inline كانت بتصفّر في الخسارة دايماً (`isLoss ? 0`)، بينما
 * التصفير هنا مشروط بـ `model.zeroOnLoss` — متطابقين في الشهور الجديدة، ومختلفين
 * في الشهور القديمة. الهاندلرز مقفولة على الشهور القديمة (isReadOnly) فمفيش فرق
 * فعلي دلوقتي، بس الفخ كان موجود.
 *
 * netProfit ما بيتغيرش بتغيّر النسبة، فمكافأة التقييم المحسوبة في `base` تفضل صالحة.
 */
export function recomputePercentageSalary(
  base: UserPayout,
  percentage: number,
  model: MonthModel,
  isLoss: boolean,
  isCustom: boolean,
): UserPayout {
  const pctSalary = (model.zeroOnLoss && isLoss) ? 0 : base.netProfit * (percentage / 100);
  const ratingBonus = (model.adByRevenue && !isLoss) ? (base.ratingBonus ?? 0) : 0;
  return {
    ...base,
    percentage,
    isCustomPercentage: isCustom,
    isFixedSalary: false,
    ratingBonus,
    salary: Math.max(0, pctSalary + ratingBonus),
    // بنود العرض (الأساس/التعديل) تتحسب من جديد فوق الناتج ده
    baseSalary: undefined,
    adjustmentAmount: undefined,
    adjustmentMode: undefined,
    adjustmentValue: undefined,
  };
}

/** بناء payout المرتب الثابت — نفس فرع الثابت في buildUserPayout. */
export function fixedSalaryPayout(base: UserPayout, amount: number): UserPayout {
  return {
    ...base,
    isFixedSalary: true,
    salary: Math.max(0, amount),
    percentage: 0,
    isCustomPercentage: false,
    ratingBonus: 0,
    baseSalary: undefined,
    adjustmentAmount: undefined,
    adjustmentMode: undefined,
    adjustmentValue: undefined,
  };
}

/** تطبيق الخصم/الإضافة اليدوية الواحدة (من مستند الشهر) على راتب موظف. */
export function applyAdjustment(p: UserPayout, adj?: SalaryAdjustment): UserPayout {
  if (!adj || !adj.value) return p;
  const adjustmentAmount = adj.mode === 'percent' ? p.salary * (adj.value / 100) : adj.value;
  const raw = p.salary + adjustmentAmount;
  // الراتب ما ينزلش تحت الصفر. الدالة دي كانت الوحيدة من غير حد أدنى (applyEntries عندها)،
  // ووضع «المبلغ» في نافذة التعديل بيقبل أي رقم سالب — فخصم يدوي أكبر من الراتب كان بيطلع
  // راتب بالسالب، يتعرض للموظف، ويتجمع في مصاريف الرواتب كمصروف سالب فيرفع ربح المالك.
  // الفرق اللي مااتخصمش بيتسجل في unrecovered عشان يترحّل للشهر الجاي بموافقة الإدارة.
  return {
    ...p,
    baseSalary: p.salary,
    salary: Math.max(0, raw),
    unrecovered: (p.unrecovered ?? 0) + (raw < 0 ? -raw : 0),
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
  const raw = p.salary + net;
  // السلفة/الجزاء الأكبر من الراتب: الراتب يبقى صفر والباقي يتسجل في unrecovered.
  // قبل كده كان الفرق بيختفي تمامًا — لا بيتخصم، ولا بيترحّل، ولا بيظهر في أي رقم،
  // فالشركة بتخسر باقي السلفة من غير أثر في الدفاتر.
  return {
    ...p,
    salary: Math.max(0, raw),
    unrecovered: (p.unrecovered ?? 0) + (raw < 0 ? -raw : 0),
  };
}
