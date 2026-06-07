'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, where, doc, setDoc, getDoc, updateDoc, deleteField, addDoc, Timestamp } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import type { Task, User as UserType, MonthlySalary, UserPayout, ManagerPayout, SalaryAdjustment } from '@/lib/types';
import {
  Calculator,
  DollarSign,
  Users,
  Save,
  TrendingUp,
  TrendingDown,
  AlertCircle,
  Settings2,
  Percent,
  RotateCcw,
  FileText,
  Bell,
  RefreshCw,
  Wallet,
  PiggyBank,
  FileDown,
} from 'lucide-react';
import { toDate } from '@/lib/date-utils';
import { useToast } from '@/hooks/use-toast';
import { PaymentRemindersPanel } from '@/components/payments/PaymentRemindersPanel';
import { downloadPDFFromHTML, generateSalaryStatementHTML } from '@/lib/pdf-export-v2';
import { getAdSpendByDateRange } from '@/lib/facebook-ads-service';

const DailyProfitsContent = dynamic(
  () => import('@/app/dashboard/daily-profits/page'),
  { loading: () => <div className="flex items-center justify-center py-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" /></div> }
);

// النسب الافتراضية للنظام الجديد: المصمم 30% + المودريتور 20% من صافي الربح (الباقي 50% للمالك)
const DEFAULT_DESIGNER_PERCENTAGE = 30;
const DEFAULT_MODERATOR_PERCENTAGE = 20;
// نسبة الرواتب المستهدفة من صافي الإيرادات (30% + 20%)
const TARGET_SALARY_PERCENTAGE = 50;
// ضريبة القيمة المضافة على تكلفة الإعلان
const VAT_RATE = 0.18;

// النظام القديم (للشهور قبل يونيو 2026 — للقراءة فقط، لا يُحسب بأثر رجعي بالنظام الجديد)
const OLD_DESIGNER_PERCENTAGE = 25;
const OLD_MODERATOR_PERCENTAGE = 15;
const OLD_TARGET_SALARY_PERCENTAGE = 60;
// تاريخ بداية تطبيق النظام الجديد (سنة*12 + شهر) = يونيو 2026
const NEW_MODEL_FROM_YM = 2026 * 12 + 6;

// تطبيق الخصم/الإضافة اليدوية على راتب موظف
function applyAdjustment(p: UserPayout, adj?: SalaryAdjustment): UserPayout {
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

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-96" />
    </div>
  );
}

export default function AccountingPage() {
  const { user, loading: userLoading } = useUser();
  const firestore = useFirestore();
  const router = useRouter();
  const { toast } = useToast();

  const currentYear = new Date().getFullYear();
  const currentMonth = new Date().getMonth() + 1;

  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [selectedMonth, setSelectedMonth] = useState<number>(currentMonth);
  const [advertisingCost, setAdvertisingCost] = useState<string>('');
  const [additionalCosts, setAdditionalCosts] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [savingAdCost, setSavingAdCost] = useState(false);
  const [loadingSalaryData, setLoadingSalaryData] = useState(false);
  // آخر قيمة محفوظة لتكلفة الإعلان/المصاريف الإضافية (لتفادي الحفظ المكرر عند الخروج من الحقل)
  const savedAdCostRef = useRef<string>('');
  const savedAdditionalRef = useRef<string>('');
  
  // حالة تعديل النسبة المخصصة
  const [editingPercentage, setEditingPercentage] = useState<{
    userId: string;
    userName: string;
    currentPercentage: number;
    defaultPercentage: number;
    role: 'designer' | 'moderator';
  } | null>(null);
  const [newPercentage, setNewPercentage] = useState<string>('');
  const [savingPercentage, setSavingPercentage] = useState(false);

  // التحقق من الصلاحيات - المدير فقط
  const hasAccess = user?.role === 'admin';

  // اللقطة المحفوظة للشهر (تُعرض كما هي للشهور القديمة/المُعتمَدة)
  const [savedSnapshot, setSavedSnapshot] = useState<MonthlySalary | null>(null);

  // 🔒 الشهور قبل يونيو 2026 مقفولة بنظامها القديم (للقراءة فقط) — مفيش تطبيق بأثر رجعي
  const isPastMonth = (selectedYear * 12 + selectedMonth) < NEW_MODEL_FROM_YM;
  const monthKey = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;
  // شهر مُعتمَد (مجمّد): للنظام الجديد بعد الضغط على "اعتماد الشهر" — يُعرض من اللقطة ومقفول.
  const isFinalized = !isPastMonth && savedSnapshot?.id === monthKey && savedSnapshot?.finalized === true;
  const isReadOnly = isPastMonth || isFinalized;
  // قيم النموذج حسب الشهر (قديم للماضي / جديد للحالي والقادم)
  const designerPct = isPastMonth ? OLD_DESIGNER_PERCENTAGE : DEFAULT_DESIGNER_PERCENTAGE;
  const moderatorPct = isPastMonth ? OLD_MODERATOR_PERCENTAGE : DEFAULT_MODERATOR_PERCENTAGE;
  const targetPct = isPastMonth ? OLD_TARGET_SALARY_PERCENTAGE : TARGET_SALARY_PERCENTAGE;
  const vatRate = isPastMonth ? 0 : VAT_RATE; // النظام القديم بدون ضريبة على الإعلان
  const zeroOnLoss = !isPastMonth; // تصفير الرواتب في شهر الخسارة = النظام الجديد فقط
  // النظام الجديد: توزيع الإعلان بنسبة إيراد كل تاسك (أعدل). القديم: بالتساوي على المهام.
  const adByRevenue = !isPastMonth;

  // لوحة المدفوعات المتأخرة مطوية افتراضياً (تقليل الزحمة + توفير قراءات Firestore)
  const [showReminders, setShowReminders] = useState(false);
  // سحب مصروف الإعلان من فيسبوك
  const [fetchingFb, setFetchingFb] = useState(false);
  // خصومات/إضافات يدوية لكل موظف (لهذا الشهر) — تُحفظ في مستند الشهر
  const [adjustments, setAdjustments] = useState<{ [userId: string]: SalaryAdjustment }>({});
  // نافذة تعديل الخصم/الإضافة
  const [editingAdjustment, setEditingAdjustment] = useState<{ userId: string; userName: string } | null>(null);
  const [adjMode, setAdjMode] = useState<'amount' | 'percent'>('amount');
  const [adjValue, setAdjValue] = useState<string>('');
  const [savingAdjustment, setSavingAdjustment] = useState(false);

  // جلب مهام الشهر المحدد فقط (بدل تحميل كل المهام ~1900 doc كل مرة).
  // createdAt مخزّن كـ Timestamp، فنطاق الشهر يقلّل القراءات ~95%.
  const tasksQuery = useMemo(() => {
    if (!firestore) return null;
    const start = Timestamp.fromDate(new Date(selectedYear, selectedMonth - 1, 1));
    const end = Timestamp.fromDate(new Date(selectedYear, selectedMonth, 1));
    return query(
      collection(firestore, 'tasks'),
      where('createdAt', '>=', start),
      where('createdAt', '<', end)
    );
  }, [firestore, selectedYear, selectedMonth]);

  const { data: allTasks, loading: tasksLoading } = useCollection<Task>(tasksQuery);

  // جلب جميع المستخدمين
  const usersQuery = useMemo(() => {
    if (!firestore || !hasAccess) return null;
    // الموظفون فقط (مصممين/مودريتورات) — نتجنّب تحميل كل المستخدمين (شامل العملاء)
    return query(collection(firestore, 'users'), where('role', 'in', ['designer', 'moderator']));
  }, [firestore, hasAccess]);

  const { data: users, loading: usersLoading } = useCollection<UserType>(usersQuery);

  // تصفية المهام حسب الشهر والسنة المحددة
  // ملاحظة: يتم تصفية المهام بناءً على تاريخ الإنشاء (createdAt)
  // لأن هذا هو الشهر الذي تم فيه العمل على المهمة
  const filteredTasks = useMemo(() => {
    if (!allTasks) return [];

    return allTasks.filter(task => {
      // فقط المهام التي تم الدفع فيها
      if (!task.financialPaid || task.financialPaid === 0) return false;

      const createdAt = toDate(task.createdAt);
      return (
        createdAt.getFullYear() === selectedYear &&
        createdAt.getMonth() + 1 === selectedMonth
      );
    });
  }, [allTasks, selectedYear, selectedMonth]);

  // حساب إجمالي عدد الخدمات في الشهر
  const totalServices = useMemo(() => {
    return filteredTasks.reduce((sum, task) => {
      return sum + (task.services?.length || 0);
    }, 0);
  }, [filteredTasks]);

  // حساب إجمالي عدد المهام في الشهر
  const totalTasks = useMemo(() => {
    return filteredTasks.length;
  }, [filteredTasks]);

  // حساب إجمالي الإيرادات للشهر (المبلغ المدفوع فقط)
  const totalMonthRevenue = useMemo(() => {
    if (!filteredTasks) return 0;
    return filteredTasks.reduce((sum, task) => sum + (task.financialPaid || 0), 0);
  }, [filteredTasks]);

  // حساب تكلفة الإعلان الكلية (المبلغ الخام اللي بيدخله المستخدم)
  const totalAdCost = useMemo(() => {
    return parseFloat(advertisingCost) || 0;
  }, [advertisingCost]);

  // ✅ تكلفة الإعلان شاملة الضريبة (18% للنظام الجديد، 0% للشهور القديمة)
  const totalAdCostWithVat = useMemo(() => {
    return totalAdCost * (1 + vatRate);
  }, [totalAdCost, vatRate]);

  // ✅ مصاريف إضافية (النظام الجديد فقط، بدون ضريبة) تتوزع على الكل زي الإعلان
  const additionalCostsNum = useMemo(() => {
    return isPastMonth ? 0 : Math.max(0, parseFloat(additionalCosts) || 0); // لا تسمح بقيمة سالبة
  }, [isPastMonth, additionalCosts]);

  // ✅ مجمّع التكاليف = الإعلان (شامل الضريبة) + المصاريف الإضافية
  const totalCostPool = useMemo(() => {
    return totalAdCostWithVat + additionalCostsNum;
  }, [totalAdCostWithVat, additionalCostsNum]);

  // ✅ صافي إيرادات الشركة = إجمالي الإيرادات - مجمّع التكاليف (ممكن يكون سالب = خسارة)
  const netRevenue = useMemo(() => {
    return totalMonthRevenue - totalCostPool;
  }, [totalMonthRevenue, totalCostPool]);

  // هل الشهر خسران؟ (التكاليف أكبر من الإيراد)
  const isLoss = netRevenue < 0;

  // ✅ تكلفة الواحدة (للنظام القديم بالتساوي) = مجمّع التكاليف / عدد المهام
  const adCostPerTask = useMemo(() => {
    if (totalTasks === 0) return 0;
    return totalCostPool / totalTasks;
  }, [totalCostPool, totalTasks]);

  // حساب رواتب المصممين
  // ✅ الطريقة الصحيحة: نصيب المصمم من الإعلان = عدد مهامه × تكلفة الإعلان للمهمة
  const designerPayouts = useMemo(() => {
    if (!users || !filteredTasks) return [];

    const designers = users.filter(u => u.role === 'designer');

    return designers.map(designer => {
      // المهام المنجزة للمصمم
      const designerTasks = filteredTasks.filter(t => t.designerId === designer.uid);

      // عدد المهام للمصمم
      const tasksCount = designerTasks.length;

      // عدد الخدمات للمصمم (للعرض فقط)
      const servicesCount = designerTasks.reduce((sum, task) => {
        return sum + (task.services?.length || 0);
      }, 0);

      // إجمالي المبلغ المدفوع (الإيرادات) للمصمم
      const totalRevenue = designerTasks.reduce((sum, task) => {
        return sum + (task.financialPaid || 0);
      }, 0);

      // ✅ نصيب المصمم من التكاليف: النظام الجديد بنسبة إيراده، القديم بعدد مهامه (بالتساوي)
      const adCost = adByRevenue
        ? (totalMonthRevenue > 0 ? totalCostPool * (totalRevenue / totalMonthRevenue) : 0)
        : tasksCount * adCostPerTask;

      // ✅ صافي ربح المصمم = إيراداته - نصيبه من التكاليف
      const netProfit = Math.max(0, totalRevenue - adCost);

      // النسبة المخصصة للنظام الجديد فقط؛ الشهور القديمة تستخدم الافتراضي القديم (مش بأثر رجعي)
      const percentage = isPastMonth ? designerPct : (designer.customPercentage ?? designerPct);
      const isCustomPercentage = !isPastMonth && designer.customPercentage !== undefined && designer.customPercentage !== null;

      // ✅ راتب النسبة = صافي الربح × النسبة — في شهر الخسارة = صفر (النظام الجديد فقط)
      const pctSalary = (zeroOnLoss && isLoss) ? 0 : netProfit * (percentage / 100);

      // ✅ مكافأة/خصم التقييمات (النظام الجديد فقط): +1% من صافي الربح لكل 10 ممتاز، -1% لكل 10 سلبي
      let ratingExcellent = 0;
      let ratingNegative = 0;
      designerTasks.forEach(t => {
        const r = t.clientFeedback?.rating;
        if (typeof r === 'number') {
          if (r >= 5) ratingExcellent++;
          else if (r <= 2) ratingNegative++;
        }
      });
      const ratingUnits = Math.floor(ratingExcellent / 10) - Math.floor(ratingNegative / 10);
      const ratingBonus = (adByRevenue && !isLoss) ? netProfit * (ratingUnits / 100) : 0;
      const salary = Math.max(0, pctSalary + ratingBonus); // خصم التقييم ما يخليش الراتب سالب

      const payout: UserPayout = {
        userId: designer.uid,
        userName: designer.name || 'بدون اسم',
        servicesCount,
        totalRevenue,
        advertisingCost: adCost,
        netProfit,
        salary,
        percentage,
        defaultPercentage: designerPct,
        isCustomPercentage,
        ratingBonus,
        ratingExcellent,
        ratingNegative,
      };

      return payout;
    }).sort((a, b) => b.salary - a.salary);
  }, [users, filteredTasks, adCostPerTask, isLoss, designerPct, zeroOnLoss, adByRevenue, totalCostPool, totalMonthRevenue]);

  // حساب رواتب المودريتورات
  // ✅ نفس الطريقة: نصيب المودريتور من الإعلان = عدد مهامه × تكلفة الإعلان للمهمة
  const moderatorPayouts = useMemo(() => {
    if (!users || !filteredTasks) return [];

    const moderators = users.filter(u => u.role === 'moderator');

    return moderators.map(moderator => {
      // المهام المرفوعة من المودريتور
      const moderatorTasks = filteredTasks.filter(t => t.moderatorId === moderator.uid);

      // عدد المهام للمودريتور
      const tasksCount = moderatorTasks.length;

      // عدد الخدمات للمودريتور (للعرض فقط)
      const servicesCount = moderatorTasks.reduce((sum, task) => {
        return sum + (task.services?.length || 0);
      }, 0);

      // إجمالي المبلغ المدفوع (الإيرادات) للمودريتور
      const totalRevenue = moderatorTasks.reduce((sum, task) => {
        return sum + (task.financialPaid || 0);
      }, 0);

      // ✅ نصيب المودريتور من التكاليف: النظام الجديد بنسبة إيراده، القديم بعدد مهامه (بالتساوي)
      const adCost = adByRevenue
        ? (totalMonthRevenue > 0 ? totalCostPool * (totalRevenue / totalMonthRevenue) : 0)
        : tasksCount * adCostPerTask;

      // ✅ صافي ربح المودريتور = إيراداته - نصيبه من التكاليف
      const netProfit = Math.max(0, totalRevenue - adCost);

      // النسبة المخصصة للنظام الجديد فقط؛ الشهور القديمة تستخدم الافتراضي القديم (مش بأثر رجعي)
      const percentage = isPastMonth ? moderatorPct : (moderator.customPercentage ?? moderatorPct);
      const isCustomPercentage = !isPastMonth && moderator.customPercentage !== undefined && moderator.customPercentage !== null;

      // ✅ راتب النسبة = صافي الربح × النسبة — في شهر الخسارة = صفر (النظام الجديد فقط)
      const pctSalary = (zeroOnLoss && isLoss) ? 0 : netProfit * (percentage / 100);

      // ✅ مكافأة/خصم التقييمات (النظام الجديد فقط): +1% من صافي الربح لكل 10 ممتاز، -1% لكل 10 سلبي
      let ratingExcellent = 0;
      let ratingNegative = 0;
      moderatorTasks.forEach(t => {
        const r = t.clientFeedback?.rating;
        if (typeof r === 'number') {
          if (r >= 5) ratingExcellent++;
          else if (r <= 2) ratingNegative++;
        }
      });
      const ratingUnits = Math.floor(ratingExcellent / 10) - Math.floor(ratingNegative / 10);
      const ratingBonus = (adByRevenue && !isLoss) ? netProfit * (ratingUnits / 100) : 0;
      const salary = Math.max(0, pctSalary + ratingBonus); // خصم التقييم ما يخليش الراتب سالب

      const payout: UserPayout = {
        userId: moderator.uid,
        userName: moderator.name || 'بدون اسم',
        servicesCount,
        totalRevenue,
        advertisingCost: adCost,
        netProfit,
        salary,
        percentage,
        defaultPercentage: moderatorPct,
        isCustomPercentage,
        ratingBonus,
        ratingExcellent,
        ratingNegative,
      };

      return payout;
    }).sort((a, b) => b.salary - a.salary);
  }, [users, filteredTasks, adCostPerTask, isLoss, moderatorPct, zeroOnLoss, adByRevenue, totalCostPool, totalMonthRevenue]);

  // ✅ مصفوفات العرض: للشهور القديمة نعرض اللقطة المحفوظة كما هي (إن وجدت)، وإلا حساب حي بالنظام القديم.
  // المديرون يظهرون فقط من اللقطة المحفوظة (النظام الجديد بلا رواتب مديرين).
  // نتأكد إن اللقطة بتاعة الشهر المختار نفسه (نتفادى عرض لقطة شهر سابق لحظة تبديل الشهر).
  const currentSalaryId = monthKey;
  // نعرض اللقطة المحفوظة للشهور المؤرشفة (قديمة) أو الشهور المُعتمَدة (مجمّدة)
  const useSnapshot = savedSnapshot?.id === currentSalaryId && (isPastMonth || savedSnapshot?.finalized === true);

  // ✅ الخصومات/الإضافات اليدوية تُطبَّق عند العرض على الأساس (لقطة محفوظة أو حساب حي) —
  // فلا تُخزَّن مدمجة في اللقطة (نتفادى الحساب المزدوج)، وتظهر صح في الأرشيف من خريطة adjustments المحفوظة.
  const displayDesignerPayouts = useMemo(() => {
    const base = useSnapshot ? Object.values(savedSnapshot!.designerPayouts || {}) : designerPayouts;
    return base.map(p => applyAdjustment(p, adjustments[p.userId])).sort((a, b) => b.salary - a.salary);
  }, [useSnapshot, savedSnapshot, designerPayouts, adjustments]);
  const displayModeratorPayouts = useMemo(() => {
    const base = useSnapshot ? Object.values(savedSnapshot!.moderatorPayouts || {}) : moderatorPayouts;
    return base.map(p => applyAdjustment(p, adjustments[p.userId])).sort((a, b) => b.salary - a.salary);
  }, [useSnapshot, savedSnapshot, moderatorPayouts, adjustments]);
  const displayManagerPayouts = useMemo(() => {
    if (useSnapshot) return Object.values(savedSnapshot!.managerPayouts || {}).sort((a, b) => b.salary - a.salary);
    return [] as ManagerPayout[];
  }, [useSnapshot, savedSnapshot]);

  const totalDesignerSalaries = useMemo(() => displayDesignerPayouts.reduce((sum, p) => sum + p.salary, 0), [displayDesignerPayouts]);
  const totalModeratorSalaries = useMemo(() => displayModeratorPayouts.reduce((sum, p) => sum + p.salary, 0), [displayModeratorPayouts]);
  const totalManagerSalaries = useMemo(() => displayManagerPayouts.reduce((sum, p) => sum + p.salary, 0), [displayManagerPayouts]);

  // ✅ النسبة تتحسب على الشغل المتعيّن فقط.
  // المهام بدون مصمم ومودريتور تشيل إيرادها ونصيبها من الإعلان من قاعدة حساب النسبة.
  const assignedTasks = useMemo(() => {
    return filteredTasks.filter(t => t.designerId || t.moderatorId);
  }, [filteredTasks]);

  const assignedRevenue = useMemo(() => {
    return assignedTasks.reduce((sum, t) => sum + (t.financialPaid || 0), 0);
  }, [assignedTasks]);

  // صافي إيراد الشغل المتعيّن = إيراده - نصيبه من الإعلان (شامل الضريبة)
  // النظام الجديد: نصيب الإعلان بنسبة الإيراد. القديم: بالتساوي على المهام.
  const assignedNetRevenue = useMemo(() => {
    const assignedAdCost = adByRevenue
      ? (totalMonthRevenue > 0 ? totalCostPool * (assignedRevenue / totalMonthRevenue) : 0)
      : assignedTasks.length * adCostPerTask;
    return assignedRevenue - assignedAdCost;
  }, [assignedRevenue, assignedTasks.length, adCostPerTask, adByRevenue, totalCostPool, totalMonthRevenue]);

  // جلب بيانات الراتب المحفوظة إذا وجدت
  useEffect(() => {
    if (!firestore || !hasAccess) return;

    const loadSalaryData = async () => {
      setLoadingSalaryData(true);
      try {
        const salaryId = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;
        const salaryRef = doc(firestore, 'salaries', salaryId);
        const salaryDoc = await getDoc(salaryRef);

        if (salaryDoc.exists()) {
          const data = salaryDoc.data() as MonthlySalary;
          const loaded = (data.advertisingCost ?? 0).toString();
          setAdvertisingCost(loaded);
          savedAdCostRef.current = loaded;
          const loadedAdd = data.additionalCosts != null ? data.additionalCosts.toString() : '';
          setAdditionalCosts(loadedAdd);
          savedAdditionalRef.current = loadedAdd;
          setAdjustments(data.adjustments || {});
          setSavedSnapshot(data);
        } else {
          setAdvertisingCost('');
          savedAdCostRef.current = '';
          setAdditionalCosts('');
          savedAdditionalRef.current = '';
          setAdjustments({});
          setSavedSnapshot(null);
        }
      } catch (error) {
        console.error('Error loading salary data:', error);
      } finally {
        setLoadingSalaryData(false);
      }
    };

    loadSalaryData();
  }, [firestore, hasAccess, selectedYear, selectedMonth]);

  // ✅ حفظ خفيف ومستقل لتكلفة الإعلان (merge → لا يمسّ بيانات الرواتب ولا يتأثر بأي مستخدم ناقص بياناته)
  const handleSaveAdCost = async (silent = false, overrideValue?: string) => {
    if (!firestore || !user) return;
    if (isReadOnly) return; // الشهور القديمة مقفولة
    // نلتقط القيمة ومعرّف الشهر قبل أي await (عшان لو الشهر اتغيّر بعدها نفضل نحفظ للشهر الصح)
    const value = overrideValue ?? advertisingCost;
    const adCost = value.trim() === '' ? 0 : parseFloat(value); // الفاضي = صفر (عشان المسح يتحفظ)
    if (isNaN(adCost) || adCost < 0) return; // رقم غير صالح فقط
    const salaryId = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;
    const year = selectedYear;
    const month = selectedMonth;
    const prevSaved = savedAdCostRef.current;
    savedAdCostRef.current = value; // تفاؤلياً: نمنع الحفظ المكرر فوراً وقبل الـ await (يتفادى السباق مع تحميل شهر جديد)
    setSavingAdCost(true);
    try {
      await setDoc(
        doc(firestore, 'salaries', salaryId),
        { id: salaryId, year, month, advertisingCost: adCost, updatedAt: Timestamp.now() },
        { merge: true }
      );
      if (!silent) {
        toast({ title: 'تم الحفظ', description: 'تم حفظ تكلفة الإعلان لهذا الشهر' });
      }
    } catch (error) {
      console.error('Error saving ad cost:', error);
      savedAdCostRef.current = prevSaved; // فشل → اسمح بإعادة المحاولة
      toast({ title: 'خطأ', description: 'تعذّر حفظ تكلفة الإعلان', variant: 'destructive' });
    } finally {
      setSavingAdCost(false);
    }
  };

  // حفظ تكلفة الإعلان تلقائياً عند الخروج من الحقل (لو اتغيّرت)
  const handleAdCostBlur = () => {
    if (advertisingCost !== savedAdCostRef.current) {
      handleSaveAdCost(false);
    }
  };

  // ✅ حفظ خفيف ومستقل للمصاريف الإضافية (merge)
  const handleSaveAdditional = async (silent = false) => {
    if (!firestore || !user) return;
    if (isReadOnly) return;
    const value = additionalCosts;
    const addCost = value.trim() === '' ? 0 : parseFloat(value); // الفاضي = صفر (عشان المسح يتحفظ)
    if (isNaN(addCost) || addCost < 0) return;
    const salaryId = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;
    const year = selectedYear;
    const month = selectedMonth;
    const prevSaved = savedAdditionalRef.current;
    savedAdditionalRef.current = value;
    setSavingAdCost(true);
    try {
      await setDoc(
        doc(firestore, 'salaries', salaryId),
        { id: salaryId, year, month, additionalCosts: addCost, updatedAt: Timestamp.now() },
        { merge: true }
      );
      if (!silent) {
        toast({ title: 'تم الحفظ', description: 'تم حفظ المصاريف الإضافية' });
      }
    } catch (error) {
      console.error('Error saving additional costs:', error);
      savedAdditionalRef.current = prevSaved;
      toast({ title: 'خطأ', description: 'تعذّر حفظ المصاريف الإضافية', variant: 'destructive' });
    } finally {
      setSavingAdCost(false);
    }
  };

  const handleAdditionalBlur = () => {
    if (additionalCosts !== savedAdditionalRef.current) {
      handleSaveAdditional(false);
    }
  };

  // فتح نافذة الخصم/الإضافة لموظف (مع تعبئة القيمة الحالية إن وجدت)
  const openAdjustmentDialog = (userId: string, userName: string) => {
    const existing = adjustments[userId];
    setEditingAdjustment({ userId, userName });
    setAdjMode(existing?.mode || 'amount');
    setAdjValue(existing != null ? existing.value.toString() : '');
  };

  // كتابة الراتب النهائي في مرآة المستخدم (users/{uid}.salaries.{id}) فور أي تعديل — للوحة الموظف.
  // غير قاتل: لو فشل ما يوقفش العملية.
  const writeUserSalaryMirror = async (p: UserPayout) => {
    if (!firestore) return;
    const salaryId = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;
    try {
      await setDoc(doc(firestore, 'users', p.userId), {
        salaries: { [salaryId]: {
          salary: Math.round(p.salary), // رقم صحيح عشان لوحة الموظف تطابق المحاسبة
          netProfit: Math.round(p.netProfit),
          totalRevenue: Math.round(p.totalRevenue),
          advertisingCost: Math.round(p.advertisingCost),
          percentage: p.percentage,
          updatedAt: Timestamp.now(),
        } },
      }, { merge: true });
    } catch (e) {
      console.error('Failed to sync user salary mirror:', e);
    }
  };

  // سجل تدقيق append-only لأي تعديل مالي. غير قاتل (يحتاج rules منشورة عشان يكتب فعلاً).
  const logSalaryAudit = async (action: string, targetUid: string, before: unknown, after: unknown) => {
    if (!firestore || !user) return;
    const salaryId = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;
    const actor = user as { uid: string; name?: string; email?: string };
    try {
      await addDoc(collection(firestore, 'salaries', salaryId, 'auditLog'), {
        actorUid: actor.uid,
        actorName: actor.name || actor.email || actor.uid,
        action,
        targetUid,
        before: before ?? null,
        after: after ?? null,
        createdAt: Timestamp.now(),
      });
    } catch (e) {
      console.error('Audit log write failed (are rules deployed?):', e);
    }
  };

  // حفظ خصم/إضافة موظف في مستند الشهر (موجب = إضافة، سالب = خصم)
  const handleSaveAdjustment = async () => {
    if (!firestore || !editingAdjustment || isReadOnly) return;
    const value = parseFloat(adjValue);
    if (isNaN(value)) {
      toast({ title: 'خطأ', description: 'أدخل قيمة صحيحة (موجبة للإضافة، سالبة للخصم)', variant: 'destructive' });
      return;
    }
    if (adjMode === 'percent' && (value < -100 || value > 100)) {
      toast({ title: 'خطأ', description: 'النسبة لازم تكون بين -100 و 100', variant: 'destructive' });
      return;
    }
    setSavingAdjustment(true);
    try {
      const salaryId = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;
      const newAdj: SalaryAdjustment = { mode: adjMode, value };
      await setDoc(
        doc(firestore, 'salaries', salaryId),
        { id: salaryId, year: selectedYear, month: selectedMonth, adjustments: { [editingAdjustment.userId]: newAdj }, updatedAt: Timestamp.now() },
        { merge: true }
      );
      const prevAdj = adjustments[editingAdjustment.userId] ?? null;
      setAdjustments(prev => ({ ...prev, [editingAdjustment.userId]: newAdj }));
      // مزامنة فورية لمرآة الموظف + سجل تدقيق
      const basePayout = [...designerPayouts, ...moderatorPayouts].find(p => p.userId === editingAdjustment.userId);
      if (basePayout) await writeUserSalaryMirror(applyAdjustment(basePayout, newAdj));
      await logSalaryAudit('adjustment_set', editingAdjustment.userId, prevAdj, newAdj);
      toast({ title: 'تم الحفظ', description: `${value >= 0 ? 'إضافة' : 'خصم'} على راتب ${editingAdjustment.userName}` });
      setEditingAdjustment(null);
    } catch (error) {
      console.error('Error saving adjustment:', error);
      toast({ title: 'خطأ', description: 'تعذّر حفظ التعديل', variant: 'destructive' });
    } finally {
      setSavingAdjustment(false);
    }
  };

  // إلغاء خصم/إضافة موظف
  const handleRemoveAdjustment = async () => {
    if (!firestore || !editingAdjustment || isReadOnly) return;
    setSavingAdjustment(true);
    try {
      const salaryId = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;
      const prevAdj = adjustments[editingAdjustment.userId] ?? null;
      await updateDoc(doc(firestore, 'salaries', salaryId), {
        [`adjustments.${editingAdjustment.userId}`]: deleteField(),
      });
      setAdjustments(prev => {
        const next = { ...prev };
        delete next[editingAdjustment.userId];
        return next;
      });
      // مزامنة فورية: المرآة ترجع للراتب الأساسي (بدون تعديل) + سجل تدقيق
      const basePayout = [...designerPayouts, ...moderatorPayouts].find(p => p.userId === editingAdjustment.userId);
      if (basePayout) await writeUserSalaryMirror(basePayout);
      await logSalaryAudit('adjustment_removed', editingAdjustment.userId, prevAdj, null);
      toast({ title: 'تم الإلغاء', description: `تم إلغاء التعديل لـ ${editingAdjustment.userName}` });
      setEditingAdjustment(null);
    } catch (error) {
      console.error('Error removing adjustment:', error);
      toast({ title: 'خطأ', description: 'تعذّر إلغاء التعديل', variant: 'destructive' });
    } finally {
      setSavingAdjustment(false);
    }
  };

  // سحب مصروف إعلان الشهر المحدد من فيسبوك تلقائياً
  const handleFetchFbSpend = async () => {
    if (isReadOnly) return;
    // نلتقط الشهر المستهدف قبل الـ await عشان نتأكد بعدها إن الأدمن ما غيّرش الشهر
    const targetYear = selectedYear;
    const targetMonth = selectedMonth;
    setFetchingFb(true);
    try {
      const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const start = new Date(targetYear, targetMonth - 1, 1);
      const end = new Date(targetYear, targetMonth, 0); // آخر يوم في الشهر
      const result = await getAdSpendByDateRange(fmt(start), fmt(end));
      // لو الأدمن غيّر الشهر أثناء الجلب → نتجاهل النتيجة عشان ما نكتبش على شهر غلط
      if (selectedYear !== targetYear || selectedMonth !== targetMonth) {
        toast({ title: 'تم التجاهل', description: 'تغيّر الشهر أثناء الجلب من فيسبوك', variant: 'destructive' });
        return;
      }
      if (result) {
        const v = Math.round(result.spend).toString();
        setAdvertisingCost(v);
        await handleSaveAdCost(true, v);
        toast({ title: 'تم الجلب', description: `مصروف فيسبوك للشهر: ${Math.round(result.spend).toLocaleString()} جنيه` });
      } else {
        toast({ title: 'تعذّر الجلب', description: 'فشل جلب مصروف فيسبوك — استخدم الإدخال اليدوي', variant: 'destructive' });
      }
    } catch (error) {
      console.error('Error fetching FB ad spend:', error);
      toast({ title: 'خطأ', description: 'حدث خطأ أثناء جلب مصروف فيسبوك', variant: 'destructive' });
    } finally {
      setFetchingFb(false);
    }
  };

  // حفظ البيانات (finalize=true يعتمد الشهر ويجمّده)
  const handleSave = async (finalize = false) => {
    if (!firestore || !user) return;
    if (isReadOnly) {
      toast({ title: 'شهر مقفول', description: 'الشهر مؤرشف أو مُعتمَد — اعمل "إعادة فتح" أولاً للتعديل', variant: 'destructive' });
      return;
    }

    const adCost = advertisingCost.trim() === '' ? 0 : parseFloat(advertisingCost); // الفاضي = صفر
    if (isNaN(adCost) || adCost < 0) {
      toast({
        title: 'خطأ',
        description: 'الرجاء إدخال تكلفة إعلان صحيحة',
        variant: 'destructive',
      });
      return;
    }

    setSaving(true);
    try {
      const salaryId = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;

      // نحفظ الرواتب الأساسية (قبل التعديل) في اللقطة — التعديلات تُطبَّق عند العرض من خريطة adjustments
      const designerPayoutsObj: { [key: string]: UserPayout } = {};
      designerPayouts.forEach(payout => {
        designerPayoutsObj[payout.userId] = payout;
      });

      const moderatorPayoutsObj: { [key: string]: UserPayout } = {};
      moderatorPayouts.forEach(payout => {
        moderatorPayoutsObj[payout.userId] = payout;
      });

      const salaryData: MonthlySalary = {
        id: salaryId,
        year: selectedYear,
        month: selectedMonth,
        advertisingCost: adCost,
        additionalCosts: additionalCostsNum,
        adjustments,
        totalServices,
        designerPayouts: designerPayoutsObj,
        moderatorPayouts: moderatorPayoutsObj,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
        createdBy: user.uid,
        ...(finalize ? { finalized: true, finalizedAt: Timestamp.now(), finalizedBy: user.uid } : {}),
      };

      // الأهم: حفظ مستند الشهر (مصدر بيانات الصفحة + تكلفة الإعلان)
      const salaryRef = doc(firestore, 'salaries', salaryId);
      await setDoc(salaryRef, salaryData);
      savedAdCostRef.current = advertisingCost;
      setSavedSnapshot(salaryData); // عشان حالة الاعتماد/القفل تنعكس فوراً

      // حفظ الراتب أيضاً في document كل مستخدم (احتياطي) — مقاوم للأخطاء:
      // setDoc + merge ما يكسرش لو مستند المستخدم ناقص، و allSettled عشان فشل موظف واحد
      // ما يلغيش الحفظ كله ولا يطلّع رسالة خطأ خاطئة.
      // المرآة في مستند كل مستخدم تحمل الراتب النهائي (بعد التعديل) عشان لوحة الموظف
      const allPayouts = [...displayDesignerPayouts, ...displayModeratorPayouts];
      const results = await Promise.allSettled(
        allPayouts.map(payout =>
          setDoc(
            doc(firestore, 'users', payout.userId),
            {
              salaries: {
                [salaryId]: {
                  salary: Math.round(payout.salary),
                  netProfit: Math.round(payout.netProfit),
                  totalRevenue: Math.round(payout.totalRevenue),
                  advertisingCost: Math.round(payout.advertisingCost),
                  percentage: payout.percentage,
                  updatedAt: Timestamp.now(),
                },
              },
            },
            { merge: true }
          )
        )
      );

      const failed = results.filter(r => r.status === 'rejected').length;
      await logSalaryAudit(finalize ? 'month_finalized' : 'snapshot_saved', 'all', null, { advertisingCost: adCost, additionalCosts: additionalCostsNum });
      toast({
        title: finalize ? 'تم الاعتماد ✅' : 'تم الحفظ',
        description: finalize
          ? 'تم اعتماد الشهر وتجميده — اضغط "إعادة فتح" لو محتاج تعدّل'
          : (failed > 0 ? `تم حفظ الرواتب وتكلفة الإعلان، لكن تعذّر تحديث ${failed} موظف` : 'تم حفظ بيانات الرواتب بنجاح'),
      });
    } catch (error) {
      console.error('Error saving salary data:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء حفظ البيانات',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  // إعادة فتح شهر مُعتمَد (يرفع التجميد فيرجع قابل للتعديل)
  const handleReopen = async () => {
    if (!firestore || !user || !isFinalized) return;
    setSaving(true);
    try {
      await setDoc(doc(firestore, 'salaries', monthKey), { finalized: false, updatedAt: Timestamp.now() }, { merge: true });
      setSavedSnapshot(prev => (prev ? { ...prev, finalized: false } : prev));
      await logSalaryAudit('month_reopened', 'all', { finalized: true }, { finalized: false });
      toast({ title: 'تم إعادة الفتح', description: 'الشهر بقى قابل للتعديل تاني' });
    } catch (error) {
      console.error('Error reopening month:', error);
      toast({ title: 'خطأ', description: 'تعذّر إعادة فتح الشهر', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  // حفظ النسبة المخصصة للمستخدم
  const handleSavePercentage = async () => {
    if (!firestore || !editingPercentage || isReadOnly) return;

    const percentage = parseFloat(newPercentage);
    if (isNaN(percentage) || percentage < 0 || percentage > 100) {
      toast({
        title: 'خطأ',
        description: 'الرجاء إدخال نسبة صحيحة بين 0 و 100',
        variant: 'destructive',
      });
      return;
    }

    setSavingPercentage(true);
    try {
      const userRef = doc(firestore, 'users', editingPercentage.userId);
      await updateDoc(userRef, {
        customPercentage: percentage,
      });

      // مزامنة فورية لمرآة الموظف بالنسبة الجديدة + سجل تدقيق
      const basePayout = [...designerPayouts, ...moderatorPayouts].find(p => p.userId === editingPercentage.userId);
      if (basePayout) {
        // نفس منطق الباني: شهر الخسارة = صفر، وإلا (صافي×النسبة + مكافأة التقييم) بحد أدنى صفر
        const newPctSalary = isLoss ? 0 : Math.max(0, basePayout.netProfit * (percentage / 100) + (basePayout.ratingBonus ?? 0));
        const recomputed: UserPayout = { ...basePayout, percentage, salary: newPctSalary, baseSalary: undefined, adjustmentAmount: undefined, adjustmentMode: undefined, adjustmentValue: undefined };
        await writeUserSalaryMirror(applyAdjustment(recomputed, adjustments[editingPercentage.userId]));
      }
      await logSalaryAudit('percentage_set', editingPercentage.userId, { percentage: editingPercentage.currentPercentage }, { percentage });

      toast({
        title: 'تم الحفظ',
        description: `تم تحديث نسبة ${editingPercentage.userName} إلى ${percentage}%`,
      });
      setEditingPercentage(null);
      setNewPercentage('');
    } catch (error) {
      console.error('Error saving percentage:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء حفظ النسبة',
        variant: 'destructive',
      });
    } finally {
      setSavingPercentage(false);
    }
  };

  // إعادة تعيين النسبة للافتراضية
  const handleResetPercentage = async () => {
    if (!firestore || !editingPercentage || isReadOnly) return;

    setSavingPercentage(true);
    try {
      const userRef = doc(firestore, 'users', editingPercentage.userId);
      await updateDoc(userRef, {
        customPercentage: null,
      });

      // مزامنة فورية لمرآة الموظف بالنسبة الافتراضية + سجل تدقيق
      const def = editingPercentage.defaultPercentage;
      const basePayout = [...designerPayouts, ...moderatorPayouts].find(p => p.userId === editingPercentage.userId);
      if (basePayout) {
        const newPctSalary = isLoss ? 0 : Math.max(0, basePayout.netProfit * (def / 100) + (basePayout.ratingBonus ?? 0));
        const recomputed: UserPayout = { ...basePayout, percentage: def, salary: newPctSalary, baseSalary: undefined, adjustmentAmount: undefined, adjustmentMode: undefined, adjustmentValue: undefined };
        await writeUserSalaryMirror(applyAdjustment(recomputed, adjustments[editingPercentage.userId]));
      }
      await logSalaryAudit('percentage_reset', editingPercentage.userId, { percentage: editingPercentage.currentPercentage }, { percentage: def });

      toast({
        title: 'تم إعادة التعيين',
        description: `تم إعادة نسبة ${editingPercentage.userName} للنسبة الافتراضية (${editingPercentage.defaultPercentage}%)`,
      });
      setEditingPercentage(null);
      setNewPercentage('');
    } catch (error) {
      console.error('Error resetting percentage:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء إعادة التعيين',
        variant: 'destructive',
      });
    } finally {
      setSavingPercentage(false);
    }
  };

  // إعادة التوجيه إذا لم يكن لديه صلاحية
  useEffect(() => {
    if (!userLoading && user && !hasAccess) {
      router.push('/dashboard');
    }
  }, [userLoading, user, hasAccess, router]);

  // السكيليتون الكامل أول تحميل فقط (users يُحمَّل مرة واحدة ويبقى عبر تغيير الشهور).
  // تغيير الشهر يعرض مؤشر تحديث خفيف بدل إعادة بناء الصفحة كاملة.
  if (userLoading || usersLoading) {
    return <PageSkeleton />;
  }

  if (!user || !hasAccess) {
    return <PageSkeleton />;
  }

  // جارٍ تحديث بيانات الشهر (مهام/راتب محفوظ) بدون سكيليتون كامل
  const isRefreshing = tasksLoading || loadingSalaryData;

  // قائمة السنوات (5 سنوات سابقة + الحالية + سنة مقبلة)
  const years = Array.from({ length: 7 }, (_, i) => currentYear - 5 + i);

  // قائمة الشهور
  const months = [
    { value: 1, label: 'يناير' },
    { value: 2, label: 'فبراير' },
    { value: 3, label: 'مارس' },
    { value: 4, label: 'أبريل' },
    { value: 5, label: 'مايو' },
    { value: 6, label: 'يونيو' },
    { value: 7, label: 'يوليو' },
    { value: 8, label: 'أغسطس' },
    { value: 9, label: 'سبتمبر' },
    { value: 10, label: 'أكتوبر' },
    { value: 11, label: 'نوفمبر' },
    { value: 12, label: 'ديسمبر' },
  ];

  const totalSalaries = totalDesignerSalaries + totalModeratorSalaries + totalManagerSalaries;

  // تحميل كشف راتب موظف (PDF) بمهامه واحدة واحدة
  const handleDownloadSalaryPDF = async (payout: UserPayout, role: 'designer' | 'moderator') => {
    try {
      const personTasks = filteredTasks
        .filter(t => (role === 'designer' ? t.designerId : t.moderatorId) === payout.userId)
        .sort((a, b) => (b.financialPaid || 0) - (a.financialPaid || 0));
      const monthLabel = months.find(m => m.value === selectedMonth)?.label || '';
      const html = generateSalaryStatementHTML(
        {
          userName: payout.userName,
          roleLabel: role === 'designer' ? 'مصمم' : 'مودريتور',
          percentage: payout.percentage,
          totalRevenue: payout.totalRevenue,
          advertisingCost: payout.advertisingCost,
          netProfit: payout.netProfit,
          salary: payout.salary,
          servicesCount: payout.servicesCount,
        },
        personTasks,
        { monthLabel, year: selectedYear }
      );
      const safeName = (payout.userName || 'employee').replace(/[\\/:*?"<>|]/g, '_');
      await downloadPDFFromHTML(html, `راتب-${safeName}-${monthLabel}-${selectedYear}`);
    } catch (error) {
      console.error('Error generating salary PDF:', error);
      toast({ title: 'خطأ', description: 'حدث خطأ أثناء إنشاء ملف الـ PDF', variant: 'destructive' });
    }
  };

  // حساب المهام بدون مصمم أو مودريتور
  const tasksWithoutDesigner = filteredTasks.filter(t => !t.designerId).length;
  const tasksWithoutModerator = filteredTasks.filter(t => !t.moderatorId).length;
  const revenueWithoutDesigner = filteredTasks.filter(t => !t.designerId).reduce((sum, t) => sum + (t.financialPaid || 0), 0);
  const revenueWithoutModerator = filteredTasks.filter(t => !t.moderatorId).reduce((sum, t) => sum + (t.financialPaid || 0), 0);

  // ✅ نسبة الرواتب من صافي إيراد الشغل المتعيّن (المفروض ~50%: 30% مصممين + 20% مودريتورات).
  // نقيس على نسبة النموذج الصافية فقط: نستثني التعديل اليدوي (نستخدم baseSalary)
  // ونستثني مكافأة التقييم (ratingBonus) عشان المكافآت ما تطلّعش تحذير "خارج الهدف" بالغلط.
  const basePctSalary = (p: UserPayout) => (p.baseSalary ?? p.salary) - (p.ratingBonus ?? 0);
  const baseTotalSalaries =
    displayDesignerPayouts.reduce((sum, p) => sum + basePctSalary(p), 0) +
    displayModeratorPayouts.reduce((sum, p) => sum + basePctSalary(p), 0);
  const salaryPercentage = assignedNetRevenue > 0 ? (baseTotalSalaries / assignedNetRevenue) * 100 : 0;

  // ✅ ربح المالك = صافي الإيرادات − إجمالي الرواتب النهائية (بعد التعديلات)
  const ownerProfit = netRevenue - totalSalaries;

  // ✅ تصدير كشف مرتبات الشهر كامل (CSV بترميز UTF-8 للعربي)
  const handleExportPayroll = () => {
    const monthLabel = months.find(m => m.value === selectedMonth)?.label || '';
    const r = (n: number | undefined) => Math.round(n || 0);
    const esc = (v: string | number) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['الاسم', 'الدور', 'الخدمات', 'إجمالي (مدفوع)', 'نصيب التكاليف', 'صافي الربح', 'النسبة %', 'الراتب الأساسي', 'مكافأة التقييم', 'تعديل يدوي', 'الراتب النهائي'];
    const body: (string | number)[][] = [];
    const addRow = (p: UserPayout, role: string) => {
      const base = p.baseSalary ?? p.salary;
      const pctOnly = base - (p.ratingBonus ?? 0);
      body.push([p.userName, role, p.servicesCount, r(p.totalRevenue), r(p.advertisingCost), r(p.netProfit), p.percentage, r(pctOnly), r(p.ratingBonus), r(p.adjustmentAmount), r(p.salary)]);
    };
    displayDesignerPayouts.forEach(p => addRow(p, 'مصمم'));
    displayModeratorPayouts.forEach(p => addRow(p, 'مودريتور'));
    body.push(['الإجمالي', '', '', '', '', '', '', '', '', '', r(totalSalaries)]);
    const meta: (string | number)[][] = [
      ['الشهر', `${monthLabel} ${selectedYear}`],
      ['تكلفة الإعلان (شامل الضريبة)', r(totalAdCostWithVat)],
      ['مصاريف إضافية', r(additionalCostsNum)],
      ['صافي الإيرادات', r(netRevenue)],
      ['ربح المالك', r(ownerProfit)],
      ['نسبة الرواتب %', salaryPercentage.toFixed(1)],
      [],
    ];
    const BOM = '﻿';
    const csv = BOM + [...meta, header, ...body].map(row => row.map(esc).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `مرتبات-${monthLabel}-${selectedYear}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold">الحسابات والرواتب</h1>
          <p className="text-muted-foreground">إدارة رواتب الموظفين وتكاليف الإعلانات والمدفوعات المتأخرة</p>
        </div>
        <Button variant="outline" onClick={handleExportPayroll} className="gap-2 shrink-0">
          <FileDown className="h-4 w-4" />
          تصدير كشف المرتبات (Excel)
        </Button>
      </div>

      {/* 🔒 بانر القفل: أرشيف (شهر قديم) أو معتمَد (مجمّد) */}
      {isReadOnly && (
        <div className="flex items-center justify-between gap-2 p-3 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg">
          <p className="text-sm text-slate-700 dark:text-slate-200 flex items-center gap-2">
            <span className="text-lg">🔒</span>
            {isFinalized ? (
              <span><span className="font-semibold">شهر مُعتمَد (مجمّد).</span> الأرقام متجمّدة زي ما اتحفظت ومش بتتغير لو اتعدّلت مهمة. اضغط "إعادة فتح" عشان تعدّل.</span>
            ) : (
              <span><span className="font-semibold">شهر مؤرشف (للقراءة فقط).</span> الشهور قبل يونيو 2026 متعرضة بنظامها القديم زي ما اتحفظت — مفيش تعديل هنا.</span>
            )}
          </p>
          {isFinalized && (
            <Button variant="outline" size="sm" onClick={handleReopen} disabled={saving} className="shrink-0 gap-1">
              <RotateCcw className="h-4 w-4" />
              إعادة فتح
            </Button>
          )}
        </div>
      )}

      {/* لوحة تذكيرات الدفع (مطوية افتراضياً) */}
      <div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowReminders(v => !v)}
          className="gap-2"
        >
          <Bell className="h-4 w-4" />
          {showReminders ? 'إخفاء المدفوعات المتأخرة' : 'عرض المدفوعات المتأخرة'}
        </Button>
        {showReminders && (
          <div className="mt-4">
            <PaymentRemindersPanel />
          </div>
        )}
      </div>

      {/* الفلاتر وتكلفة الإعلان */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            إعدادات الشهر
            {isRefreshing && (
              <span className="text-xs font-normal text-muted-foreground flex items-center gap-1">
                <RotateCcw className="h-3 w-3 animate-spin" /> جارٍ تحديث الشهر…
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
            {/* اختيار السنة */}
            <div>
              <Label>السنة</Label>
              <Select
                value={selectedYear.toString()}
                onValueChange={(v) => { handleAdCostBlur(); handleAdditionalBlur(); setSelectedYear(parseInt(v)); }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {years.map(year => (
                    <SelectItem key={year} value={year.toString()}>
                      {year}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* اختيار الشهر */}
            <div>
              <Label>الشهر</Label>
              <Select
                value={selectedMonth.toString()}
                onValueChange={(v) => { handleAdCostBlur(); handleAdditionalBlur(); setSelectedMonth(parseInt(v)); }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {months.map(month => (
                    <SelectItem key={month.value} value={month.value.toString()}>
                      {month.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* تكلفة الإعلان */}
            <div>
              <Label>تكلفة الإعلان (جنيه)</Label>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  placeholder="50000"
                  value={advertisingCost}
                  onChange={(e) => setAdvertisingCost(e.target.value)}
                  onBlur={handleAdCostBlur}
                  disabled={savingAdCost || isReadOnly}
                  min="0"
                  step="100"
                />
                {!isReadOnly && (
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={handleFetchFbSpend}
                    disabled={fetchingFb}
                    title="اسحب مصروف الإعلان من فيسبوك"
                    className="shrink-0"
                  >
                    <RefreshCw className={`h-4 w-4 ${fetchingFb ? 'animate-spin' : ''}`} />
                  </Button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                {isReadOnly ? 'شهر مؤرشف — للقراءة فقط' : savingAdCost ? 'جارٍ حفظ التكلفة...' : fetchingFb ? 'جارٍ السحب من فيسبوك...' : 'بتتحفظ تلقائياً • أو اسحبها من فيسبوك 🔄'}
              </p>
            </div>

            {/* مصاريف إضافية */}
            <div>
              <Label>مصاريف إضافية (جنيه)</Label>
              <Input
                type="number"
                placeholder="0"
                value={additionalCosts}
                onChange={(e) => setAdditionalCosts(e.target.value)}
                onBlur={handleAdditionalBlur}
                disabled={savingAdCost || isReadOnly}
                min="0"
                step="100"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                {isReadOnly ? 'شهر مؤرشف' : 'مصاريف بتتوزع على الكل (بدون ضريبة)'}
              </p>
            </div>

            {/* أزرار الحفظ والاعتماد */}
            <div className="flex items-end gap-2">
              <Button onClick={() => handleSave(false)} disabled={saving || isReadOnly} className="flex-1">
                <Save className="h-4 w-4 mr-2" />
                {saving ? 'جاري الحفظ...' : isReadOnly ? 'مقفول' : 'حفظ'}
              </Button>
              {!isReadOnly && (
                <Button
                  variant="outline"
                  onClick={() => {
                    if (window.confirm('اعتماد الشهر هيجمّد أرقامه ويمنع التعديل لحد ما تعمل "إعادة فتح". متأكد؟')) {
                      handleSave(true);
                    }
                  }}
                  disabled={saving}
                  title="اعتماد وتجميد الشهر"
                  className="shrink-0"
                >
                  اعتماد الشهر
                </Button>
              )}
            </div>
          </div>

          {/* معلومات إضافية */}
          <div className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-8 gap-2 sm:gap-3 mt-4 pt-4 border-t transition-opacity ${isRefreshing ? 'opacity-50' : ''}`}>
            <div className="flex items-center gap-2">
              <Calculator className="h-4 w-4 sm:h-5 sm:w-5 text-blue-600" />
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">إجمالي الخدمات</p>
                <p className="text-base sm:text-lg font-bold">{totalServices}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <DollarSign className="h-4 w-4 sm:h-5 sm:w-5 text-emerald-600" />
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">إجمالي الإيرادات</p>
                <p className="text-base sm:text-lg font-bold">
                  {Math.round(totalMonthRevenue).toLocaleString()} جنيه
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <TrendingDown className="h-4 w-4 sm:h-5 sm:w-5 text-red-600" />
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">{vatRate > 0 ? 'الإعلان (شامل 18% ضريبة)' : 'تكلفة الإعلان'}</p>
                <p className="text-base sm:text-lg font-bold text-red-600">
                  {Math.round(totalAdCostWithVat).toLocaleString()} جنيه
                </p>
              </div>
            </div>
            {additionalCostsNum > 0 && (
              <div className="flex items-center gap-2">
                <TrendingDown className="h-4 w-4 sm:h-5 sm:w-5 text-orange-600" />
                <div>
                  <p className="text-xs sm:text-sm text-muted-foreground">مصاريف إضافية</p>
                  <p className="text-base sm:text-lg font-bold text-orange-600">
                    {Math.round(additionalCostsNum).toLocaleString()} جنيه
                  </p>
                </div>
              </div>
            )}
            <div className="flex items-center gap-2">
              {isLoss
                ? <TrendingDown className="h-4 w-4 sm:h-5 sm:w-5 text-red-600" />
                : <DollarSign className="h-4 w-4 sm:h-5 sm:w-5 text-green-700" />}
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">{isLoss ? 'صافي الخسارة' : 'صافي الإيرادات'}</p>
                <p className={`text-base sm:text-lg font-bold ${isLoss ? 'text-red-600' : 'text-green-700'}`}>
                  {isLoss ? '-' : ''}{Math.abs(Math.round(netRevenue)).toLocaleString()} جنيه
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 sm:h-5 sm:w-5 text-purple-600" />
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">إجمالي الرواتب</p>
                <p className="text-base sm:text-lg font-bold">
                  {Math.round(totalSalaries).toLocaleString()} جنيه
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <PiggyBank className={`h-4 w-4 sm:h-5 sm:w-5 ${ownerProfit >= 0 ? 'text-emerald-700' : 'text-red-600'}`} />
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">{ownerProfit >= 0 ? 'ربح المالك' : 'خسارة المالك'}</p>
                <p className={`text-base sm:text-lg font-bold ${ownerProfit >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                  {ownerProfit < 0 ? '-' : ''}{Math.abs(Math.round(ownerProfit)).toLocaleString()} جنيه
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className={`h-4 w-4 sm:h-5 sm:w-5 rounded-full ${
                Math.abs(salaryPercentage - targetPct) < 1 ? 'bg-green-600' : 'bg-orange-600'
              }`} />
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">نسبة الرواتب</p>
                <p className={`text-base sm:text-lg font-bold ${
                  Math.abs(salaryPercentage - targetPct) < 1 ? 'text-green-600' : 'text-orange-600'
                }`}>
                  {salaryPercentage.toFixed(1)}%
                </p>
              </div>
            </div>
          </div>

          {/* تحذير إذا لم يتم إدخال تكلفة الإعلان */}
          {!advertisingCost && !isReadOnly && (
            <div className="flex items-center gap-2 mt-4 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
              <AlertCircle className="h-5 w-5 text-yellow-600" />
              <p className="text-sm text-yellow-800">
                الرجاء إدخال تكلفة الإعلان لحساب الرواتب بدقة
              </p>
            </div>
          )}

          {/* تحذير شهر الخسارة */}
          {isLoss && !isReadOnly && (
            <div className="flex items-center gap-2 mt-4 p-3 bg-red-50 border border-red-200 rounded-lg">
              <TrendingDown className="h-5 w-5 text-red-600 flex-shrink-0" />
              <div className="flex-1">
                <p className="text-sm font-semibold text-red-800">
                  ⚠️ شهر خسارة: تكلفة الإعلان (شاملة الضريبة) أكبر من الإيراد
                </p>
                <p className="text-xs text-red-700 mt-1">
                  صافي الخسارة: {Math.abs(Math.round(netRevenue)).toLocaleString()} جنيه — تم تصفير كل الرواتب لهذا الشهر.
                </p>
              </div>
            </div>
          )}

          {/* تحذير إذا كانت نسبة الرواتب ليست 50% */}
          {!isLoss && !isReadOnly && assignedNetRevenue > 0 && Math.abs(salaryPercentage - targetPct) > 1 && (
            <div className="flex items-center gap-2 mt-4 p-3 bg-orange-50 border border-orange-200 rounded-lg">
              <AlertCircle className="h-5 w-5 text-orange-600 flex-shrink-0" />
              <div className="flex-1">
                <p className="text-sm font-semibold text-orange-800">
                  تنبيه: نسبة الرواتب {salaryPercentage.toFixed(1)}% من صافي إيراد الشغل المتعيّن
                </p>
                <p className="text-xs text-orange-700 mt-1">
                  المفروض تكون {targetPct}% (30% مصممين + 20% مودريتورات)
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2 text-xs text-orange-700">
                  <div>
                    <p>• إجمالي الإيرادات: {Math.round(totalMonthRevenue).toLocaleString()} جنيه</p>
                    <p>• تكلفة الإعلان (شامل الضريبة): {Math.round(totalAdCostWithVat).toLocaleString()} جنيه</p>
                    <p>• صافي إيراد الشغل المتعيّن: {Math.round(assignedNetRevenue).toLocaleString()} جنيه</p>
                    <p>• الرواتب المتوقعة ({targetPct}%): {Math.round(assignedNetRevenue * (targetPct / 100)).toLocaleString()} جنيه</p>
                    <p>• الرواتب الفعلية: {Math.round(totalSalaries).toLocaleString()} جنيه</p>
                    <p className="font-bold">• الفرق: {Math.round(Math.abs(assignedNetRevenue * (targetPct / 100) - totalSalaries)).toLocaleString()} جنيه</p>
                  </div>
                  {(tasksWithoutDesigner > 0 || tasksWithoutModerator > 0) && (
                    <div className="bg-red-50 p-2 rounded border border-red-200">
                      <p className="font-bold text-red-700 mb-1">⚠️ مهام بدون تعيين:</p>
                      {tasksWithoutDesigner > 0 && (
                        <p className="text-red-600">• {tasksWithoutDesigner} مهمة بدون مصمم ({Math.round(revenueWithoutDesigner).toLocaleString()} جنيه)</p>
                      )}
                      {tasksWithoutModerator > 0 && (
                        <p className="text-red-600">• {tasksWithoutModerator} مهمة بدون مودريتور ({Math.round(revenueWithoutModerator).toLocaleString()} جنيه)</p>
                      )}
                      <p className="mt-1 text-red-700 font-semibold">هذه المهام لا يُحسب لها رواتب!</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* التبويبات */}
      <Tabs defaultValue="designers" className={`space-y-4 transition-opacity ${isRefreshing ? 'opacity-50' : ''}`}>
        <TabsList className={`grid w-full ${displayManagerPayouts.length > 0 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
          <TabsTrigger value="designers">
            المصممين ({displayDesignerPayouts.length})
          </TabsTrigger>
          <TabsTrigger value="moderators">
            المودريتورات ({displayModeratorPayouts.length})
          </TabsTrigger>
          {displayManagerPayouts.length > 0 && (
            <TabsTrigger value="managers">
              المديرين ({displayManagerPayouts.length})
            </TabsTrigger>
          )}
          <TabsTrigger value="daily-profits">
            الأرباح اليومية
          </TabsTrigger>
        </TabsList>

        {/* تاب المصممين */}
        <TabsContent value="designers">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle>رواتب المصممين</CardTitle>
                <div className="text-sm text-muted-foreground">
                  إجمالي: <span className="font-bold text-foreground">
                    {Math.round(totalDesignerSalaries).toLocaleString()} جنيه
                  </span>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {displayDesignerPayouts.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Users className="h-12 w-12 mx-auto mb-4 opacity-50" />
                  <p>لا توجد بيانات للمصممين في هذا الشهر</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {displayDesignerPayouts.map((payout) => (
                    <div key={payout.userId} className="border rounded-lg p-4 hover:shadow-md transition-shadow">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-gradient-to-br from-purple-500 to-blue-600 flex items-center justify-center text-white font-bold shrink-0">
                            {payout.userName?.charAt(0) || 'D'}
                          </div>
                          <div>
                            <p className="font-bold">{payout.userName}</p>
                            <div className="flex items-center gap-1">
                              <p className="text-xs text-muted-foreground">مصمم</p>
                              {payout.isCustomPercentage && (
                                <span className="text-xs bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded">
                                  نسبة مخصصة
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDownloadSalaryPDF(payout, 'designer')}
                            className="text-muted-foreground hover:text-foreground"
                            title="تحميل كشف الراتب PDF"
                          >
                            <FileText className="h-4 w-4" />
                          </Button>
                          {!isReadOnly && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setEditingPercentage({
                                  userId: payout.userId,
                                  userName: payout.userName,
                                  currentPercentage: payout.percentage,
                                  defaultPercentage: DEFAULT_DESIGNER_PERCENTAGE,
                                  role: 'designer',
                                });
                                setNewPercentage(payout.percentage.toString());
                              }}
                              className="text-muted-foreground hover:text-foreground"
                            >
                              <Settings2 className="h-4 w-4" />
                            </Button>
                          )}
                          {!isReadOnly && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openAdjustmentDialog(payout.userId, payout.userName)}
                              className="text-muted-foreground hover:text-foreground"
                              title="خصم / إضافة"
                            >
                              <Wallet className="h-4 w-4" />
                            </Button>
                          )}
                          <div className="text-right">
                            <p className="text-2xl font-bold text-green-600">
                              {Math.round(payout.salary).toLocaleString()} جنيه
                            </p>
                            <p className="text-xs text-muted-foreground">
                              الراتب ({payout.percentage}%)
                              {payout.isCustomPercentage && payout.percentage !== payout.defaultPercentage && (
                                <span className="text-orange-600"> ← {payout.defaultPercentage}%</span>
                              )}
                            </p>
                            {payout.ratingBonus ? (
                              <p className={`text-[11px] ${payout.ratingBonus >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                                مكافأة تقييم {payout.ratingBonus >= 0 ? '+' : '-'}{Math.abs(Math.round(payout.ratingBonus)).toLocaleString()} ({payout.ratingExcellent || 0}★/{payout.ratingNegative || 0}👎)
                              </p>
                            ) : null}
                            {payout.adjustmentAmount ? (
                              <p className={`text-[11px] ${payout.adjustmentAmount >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                                {payout.adjustmentAmount >= 0 ? '+' : '-'}{Math.abs(Math.round(payout.adjustmentAmount)).toLocaleString()}
                                {payout.adjustmentMode === 'percent' ? ` (${payout.adjustmentValue}%)` : ''} • الأساس {Math.round(payout.baseSalary || 0).toLocaleString()}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 text-xs sm:text-sm">
                        <div className="bg-blue-50 p-2 rounded text-center">
                          <p className="font-bold text-blue-700">{payout.servicesCount}</p>
                          <p className="text-xs text-muted-foreground">خدمات</p>
                        </div>
                        <div className="bg-green-50 p-2 rounded text-center">
                          <p className="font-bold text-green-700">
                            {Math.round(payout.totalRevenue).toLocaleString()}
                          </p>
                          <p className="text-xs text-muted-foreground">إجمالي</p>
                        </div>
                        <div className="bg-red-50 p-2 rounded text-center">
                          <p className="font-bold text-red-700">
                            {Math.round(payout.advertisingCost).toLocaleString()}
                          </p>
                          <p className="text-xs text-muted-foreground">إعلان</p>
                        </div>
                        <div className="bg-purple-50 p-2 rounded text-center">
                          <p className="font-bold text-purple-700">
                            {Math.round(payout.netProfit).toLocaleString()}
                          </p>
                          <p className="text-xs text-muted-foreground">صافي الربح</p>
                        </div>
                        <div className={`p-2 rounded text-center ${payout.isCustomPercentage ? 'bg-orange-50' : 'bg-emerald-50'}`}>
                          <p className={`font-bold ${payout.isCustomPercentage ? 'text-orange-700' : 'text-emerald-700'}`}>
                            {payout.percentage}%
                          </p>
                          <p className="text-xs text-muted-foreground">نسبة</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* تاب المودريتورات */}
        <TabsContent value="moderators">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle>رواتب المودريتورات</CardTitle>
                <div className="text-sm text-muted-foreground">
                  إجمالي: <span className="font-bold text-foreground">
                    {Math.round(totalModeratorSalaries).toLocaleString()} جنيه
                  </span>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {displayModeratorPayouts.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Users className="h-12 w-12 mx-auto mb-4 opacity-50" />
                  <p>لا توجد بيانات للمودريتورات في هذا الشهر</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {displayModeratorPayouts.map((payout) => (
                    <div key={payout.userId} className="border rounded-lg p-4 hover:shadow-md transition-shadow">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-gradient-to-br from-orange-500 to-red-600 flex items-center justify-center text-white font-bold shrink-0">
                            {payout.userName?.charAt(0) || 'M'}
                          </div>
                          <div>
                            <p className="font-bold">{payout.userName}</p>
                            <div className="flex items-center gap-1">
                              <p className="text-xs text-muted-foreground">مودريتور</p>
                              {payout.isCustomPercentage && (
                                <span className="text-xs bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded">
                                  نسبة مخصصة
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDownloadSalaryPDF(payout, 'moderator')}
                            className="text-muted-foreground hover:text-foreground"
                            title="تحميل كشف الراتب PDF"
                          >
                            <FileText className="h-4 w-4" />
                          </Button>
                          {!isReadOnly && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setEditingPercentage({
                                  userId: payout.userId,
                                  userName: payout.userName,
                                  currentPercentage: payout.percentage,
                                  defaultPercentage: DEFAULT_MODERATOR_PERCENTAGE,
                                  role: 'moderator',
                                });
                                setNewPercentage(payout.percentage.toString());
                              }}
                              className="text-muted-foreground hover:text-foreground"
                            >
                              <Settings2 className="h-4 w-4" />
                            </Button>
                          )}
                          {!isReadOnly && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openAdjustmentDialog(payout.userId, payout.userName)}
                              className="text-muted-foreground hover:text-foreground"
                              title="خصم / إضافة"
                            >
                              <Wallet className="h-4 w-4" />
                            </Button>
                          )}
                          <div className="text-right">
                            <p className="text-2xl font-bold text-green-600">
                              {Math.round(payout.salary).toLocaleString()} جنيه
                            </p>
                            <p className="text-xs text-muted-foreground">
                              الراتب ({payout.percentage}%)
                              {payout.isCustomPercentage && payout.percentage !== payout.defaultPercentage && (
                                <span className="text-orange-600"> ← {payout.defaultPercentage}%</span>
                              )}
                            </p>
                            {payout.ratingBonus ? (
                              <p className={`text-[11px] ${payout.ratingBonus >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                                مكافأة تقييم {payout.ratingBonus >= 0 ? '+' : '-'}{Math.abs(Math.round(payout.ratingBonus)).toLocaleString()} ({payout.ratingExcellent || 0}★/{payout.ratingNegative || 0}👎)
                              </p>
                            ) : null}
                            {payout.adjustmentAmount ? (
                              <p className={`text-[11px] ${payout.adjustmentAmount >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                                {payout.adjustmentAmount >= 0 ? '+' : '-'}{Math.abs(Math.round(payout.adjustmentAmount)).toLocaleString()}
                                {payout.adjustmentMode === 'percent' ? ` (${payout.adjustmentValue}%)` : ''} • الأساس {Math.round(payout.baseSalary || 0).toLocaleString()}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 text-xs sm:text-sm">
                        <div className="bg-blue-50 p-2 rounded text-center">
                          <p className="font-bold text-blue-700">{payout.servicesCount}</p>
                          <p className="text-xs text-muted-foreground">خدمات</p>
                        </div>
                        <div className="bg-green-50 p-2 rounded text-center">
                          <p className="font-bold text-green-700">
                            {Math.round(payout.totalRevenue).toLocaleString()}
                          </p>
                          <p className="text-xs text-muted-foreground">إجمالي</p>
                        </div>
                        <div className="bg-red-50 p-2 rounded text-center">
                          <p className="font-bold text-red-700">
                            {Math.round(payout.advertisingCost).toLocaleString()}
                          </p>
                          <p className="text-xs text-muted-foreground">إعلان</p>
                        </div>
                        <div className="bg-purple-50 p-2 rounded text-center">
                          <p className="font-bold text-purple-700">
                            {Math.round(payout.netProfit).toLocaleString()}
                          </p>
                          <p className="text-xs text-muted-foreground">صافي الربح</p>
                        </div>
                        <div className={`p-2 rounded text-center ${payout.isCustomPercentage ? 'bg-orange-50' : 'bg-emerald-50'}`}>
                          <p className={`font-bold ${payout.isCustomPercentage ? 'text-orange-700' : 'text-emerald-700'}`}>
                            {payout.percentage}%
                          </p>
                          <p className="text-xs text-muted-foreground">نسبة</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* تاب المديرين (للشهور القديمة المؤرشفة فقط) */}
        {displayManagerPayouts.length > 0 && (
          <TabsContent value="managers">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>رواتب المديرين (أرشيف)</CardTitle>
                  <div className="text-sm text-muted-foreground">
                    إجمالي: <span className="font-bold text-foreground">
                      {Math.round(totalManagerSalaries).toLocaleString()} جنيه
                    </span>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {displayManagerPayouts.map((payout) => (
                    <div key={payout.userId} className="border rounded-lg p-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center text-white font-bold shrink-0">
                            {payout.userName?.charAt(0) || 'M'}
                          </div>
                          <div>
                            <p className="font-bold">{payout.userName}</p>
                            <p className="text-xs text-muted-foreground">
                              {payout.managerType === 'designer_manager' ? 'مدير المصممين' : 'مدير المودريتور'}
                            </p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-2xl font-bold text-green-600">
                            {Math.round(payout.salary).toLocaleString()} جنيه
                          </p>
                          <p className="text-xs text-muted-foreground">الراتب ({payout.percentage}%)</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        )}

        {/* تاب الأرباح اليومية */}
        <TabsContent value="daily-profits">
          <DailyProfitsContent />
        </TabsContent>
      </Tabs>

      {/* نافذة تعديل النسبة */}
      <Dialog open={!!editingPercentage} onOpenChange={(open) => !open && setEditingPercentage(null)}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Percent className="h-5 w-5" />
              تعديل نسبة الراتب
            </DialogTitle>
            <DialogDescription>
              تعديل نسبة الراتب لـ <span className="font-bold">{editingPercentage?.userName}</span>
              <br />
              <span className="text-xs">
                الدور: {editingPercentage?.role === 'designer' ? 'مصمم' : 'مودريتور'} | 
                النسبة الافتراضية: {editingPercentage?.defaultPercentage}%
              </span>
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid grid-cols-1 sm:grid-cols-4 items-center gap-4">
              <Label htmlFor="percentage" className="text-right">
                النسبة الجديدة
              </Label>
              <div className="col-span-3 flex items-center gap-2">
                <Input
                  id="percentage"
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  value={newPercentage}
                  onChange={(e) => setNewPercentage(e.target.value)}
                  className="flex-1"
                />
                <span className="text-lg font-bold">%</span>
              </div>
            </div>
            <div className="text-sm text-muted-foreground">
              <p>• النسبة الحالية: <span className="font-bold">{editingPercentage?.currentPercentage}%</span></p>
              <p>• النسبة الافتراضية: <span className="font-bold">{editingPercentage?.defaultPercentage}%</span></p>
            </div>
          </div>
          <DialogFooter className="flex gap-2 sm:gap-0">
            {editingPercentage?.currentPercentage !== editingPercentage?.defaultPercentage && (
              <Button
                variant="outline"
                onClick={handleResetPercentage}
                disabled={savingPercentage}
                className="flex items-center gap-1"
              >
                <RotateCcw className="h-4 w-4" />
                إعادة للافتراضي
              </Button>
            )}
            <Button onClick={handleSavePercentage} disabled={savingPercentage}>
              {savingPercentage ? 'جاري الحفظ...' : 'حفظ النسبة'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* نافذة الخصم / الإضافة */}
      <Dialog open={!!editingAdjustment} onOpenChange={(open) => !open && setEditingAdjustment(null)}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Wallet className="h-5 w-5" />
              خصم / إضافة على الراتب
            </DialogTitle>
            <DialogDescription>
              لـ <span className="font-bold">{editingAdjustment?.userName}</span> — لشهر {selectedMonth}/{selectedYear}
              <br />
              <span className="text-xs">قيمة موجبة = إضافة (مكافأة) • قيمة سالبة = خصم</span>
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={adjMode === 'amount' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setAdjMode('amount')}
                className="flex-1"
              >
                مبلغ (جنيه)
              </Button>
              <Button
                type="button"
                variant={adjMode === 'percent' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setAdjMode('percent')}
                className="flex-1"
              >
                نسبة (%)
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                step={adjMode === 'percent' ? '0.5' : '50'}
                placeholder={adjMode === 'percent' ? 'مثال: -10 أو 5' : 'مثال: -200 أو 500'}
                value={adjValue}
                onChange={(e) => setAdjValue(e.target.value)}
                className="flex-1"
              />
              <span className="text-lg font-bold">{adjMode === 'percent' ? '%' : 'ج'}</span>
            </div>
            <p className="text-xs text-muted-foreground">
              {adjMode === 'percent'
                ? 'النسبة بتتحسب من راتبه الأساسي للشهر ده.'
                : 'المبلغ بيتضاف/يتخصم من راتبه النهائي.'}
            </p>
          </div>
          <DialogFooter className="flex gap-2 sm:gap-0">
            {editingAdjustment && adjustments[editingAdjustment.userId] && (
              <Button variant="outline" onClick={handleRemoveAdjustment} disabled={savingAdjustment} className="flex items-center gap-1">
                <RotateCcw className="h-4 w-4" />
                إلغاء التعديل
              </Button>
            )}
            <Button onClick={handleSaveAdjustment} disabled={savingAdjustment}>
              {savingAdjustment ? 'جاري الحفظ...' : 'حفظ'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
