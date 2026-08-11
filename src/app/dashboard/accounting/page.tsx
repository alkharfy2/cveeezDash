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
import { collection, query, where, doc, setDoc, getDoc, updateDoc, deleteField, deleteDoc, addDoc, Timestamp } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import type { Task, User as UserType, MonthlySalary, UserPayout, ManagerPayout, SalaryAdjustment, PayrollEntry, PayrollEntryType } from '@/lib/types';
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
  HandCoins,
  Trash2,
  Plus,
} from 'lucide-react';
import {
  DEFAULT_DESIGNER_PERCENTAGE,
  DEFAULT_MODERATOR_PERCENTAGE,
  getMonthModel,
  buildUserPayout,
  applyAdjustment,
  applyEntries,
  computeEntriesNet,
  countsAsRevenue,
  toPayrollTasks,
  type MonthAggregates,
} from '@/lib/payroll';
import { resolveSalaryTypeForMonth, type EmployeeConfigInput } from '@/lib/attendance/employee-config';
import { useAttendanceSettings } from '@/hooks/use-attendance-settings';
import { toDate } from '@/lib/date-utils';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import { useToast } from '@/hooks/use-toast';
import { PaymentRemindersPanel } from '@/components/payments/PaymentRemindersPanel';
import { downloadPDFFromHTML, generateSalaryStatementHTML } from '@/lib/pdf-export-v2';
import { getAdSpendByDateRange } from '@/lib/facebook-ads-service';

const DailyProfitsContent = dynamic(
  () => import('@/app/dashboard/daily-profits/page'),
  { loading: () => <div className="flex items-center justify-center py-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" /></div> }
);

// النسب/الثوابت ومعادلة الراتب اتنقلت لـ src/lib/payroll.ts (مصدر وحيد يشاركه /api/my-earnings).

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

  // الشهر الافتراضي بتوقيت القاهرة (يطابق /api/my-earnings بدل توقيت متصفّح الأدمن)
  const [defaultY, defaultM] = businessYmd().split('-').map(Number);
  const currentYear = defaultY;
  const currentMonth = defaultM;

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
  
  // حالة تعديل النسبة المخصصة / المرتب الثابت
  const [editingPercentage, setEditingPercentage] = useState<{
    userId: string;
    userName: string;
    currentPercentage: number;
    defaultPercentage: number;
    role: 'designer' | 'moderator';
  } | null>(null);
  const [newPercentage, setNewPercentage] = useState<string>('');
  const [savingPercentage, setSavingPercentage] = useState(false);
  // وضع الراتب في النافذة: نسبة أو مرتب ثابت (سارة ناصر مثلاً) + قيمة الثابت
  const [editSalaryMode, setEditSalaryMode] = useState<'percentage' | 'fixed'>('percentage');
  const [editFixedSalary, setEditFixedSalary] = useState<string>('');

  // التحقق من الصلاحيات - المدير فقط
  const hasAccess = user?.role === 'admin';

  // اللقطة المحفوظة للشهر (تُعرض كما هي للشهور القديمة/المُعتمَدة)
  const [savedSnapshot, setSavedSnapshot] = useState<MonthlySalary | null>(null);

  const monthKey = `${selectedYear}-${selectedMonth.toString().padStart(2, '0')}`;
  // قيم النموذج حسب الشهر (قديم للماضي / جديد للحالي والقادم) — من المصدر الموحّد payroll.ts
  const model = useMemo(() => getMonthModel(selectedYear, selectedMonth), [selectedYear, selectedMonth]);

  // شرائح العمولة (نظام «ثابت + عمولة») بتيجي من إعدادات الحضور — نفس المصدر اللي
  // بتقرا منه صفحة «المرتب» عند الموظف، عشان الرقمين يفضلوا متطابقين.
  const { settings: attendanceSettings, error: attendanceSettingsError } = useAttendanceSettings();
  const { isPastMonth, targetPct, vatRate, adByRevenue } = model;
  // 🔒 الشهور قبل يونيو 2026 مقفولة بنظامها القديم (للقراءة فقط) — مفيش تطبيق بأثر رجعي.
  // شهر مُعتمَد (مجمّد): للنظام الجديد بعد الضغط على "اعتماد الشهر" — يُعرض من اللقطة ومقفول.
  const isFinalized = !isPastMonth && savedSnapshot?.id === monthKey && savedSnapshot?.finalized === true;
  const isReadOnly = isPastMonth || isFinalized;

  // الموظف اللي بيتم ترحيل باقي خصمه للشهر الجاي دلوقتي (لتعطيل الزرار أثناء الحفظ)
  const [carryingOver, setCarryingOver] = useState<string | null>(null);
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
  // نافذة إدارة السلف/الجزاءات/المكافآت (بنود متعددة لكل موظف)
  const [managingEntries, setManagingEntries] = useState<{ userId: string; userName: string } | null>(null);
  const [entryType, setEntryType] = useState<PayrollEntryType>('advance');
  const [entryAmount, setEntryAmount] = useState<string>('');
  const [entryReason, setEntryReason] = useState<string>('');
  const [savingEntry, setSavingEntry] = useState(false);

  // جلب مهام الشهر المحدد فقط (بدل تحميل كل المهام ~1900 doc كل مرة).
  // createdAt مخزّن كـ Timestamp، فنطاق الشهر يقلّل القراءات ~95%.
  const tasksQuery = useMemo(() => {
    if (!firestore) return null;
    // حدود الشهر بتوقيت القاهرة (يطابق /api/my-earnings) — مش توقيت متصفّح الأدمن.
    const nextY = selectedMonth === 12 ? selectedYear + 1 : selectedYear;
    const nextM = selectedMonth === 12 ? 1 : selectedMonth + 1;
    const start = Timestamp.fromMillis(businessStartOfDayMsForYmd(`${selectedYear}-${String(selectedMonth).padStart(2, '0')}-01`));
    const end = Timestamp.fromMillis(businessStartOfDayMsForYmd(`${nextY}-${String(nextM).padStart(2, '0')}-01`));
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

  // جلب سلف/جزاءات/مكافآت الشهر المحدد (كل الموظفين) — بند مستقل لكل سطر
  const entriesQuery = useMemo(() => {
    if (!firestore || !hasAccess) return null;
    return query(collection(firestore, 'payroll_entries'), where('monthKey', '==', monthKey));
  }, [firestore, hasAccess, monthKey]);
  const { data: payrollEntries } = useCollection<PayrollEntry>(entriesQuery);

  // تجميع البنود حسب الموظف لهذا الشهر
  const entriesByUser = useMemo(() => {
    const m: Record<string, PayrollEntry[]> = {};
    (payrollEntries || []).forEach(e => { (m[e.userId] ||= []).push(e); });
    return m;
  }, [payrollEntries]);

  // تصفية المهام حسب الشهر والسنة المحددة
  // ملاحظة: يتم تصفية المهام بناءً على تاريخ الإنشاء (createdAt)
  // لأن هذا هو الشهر الذي تم فيه العمل على المهمة
  const filteredTasks = useMemo(() => {
    if (!allTasks) return [];

    return allTasks.filter(task => {
      // المصدر الموحّد: يستبعد غير المدفوع والقيم السالبة والمهام الملغية (فلوسها رجعت للعميل)
      if (!countsAsRevenue(task)) return false;

      // عضوية الشهر بتوقيت القاهرة (يطابق الـ API) بدل getters المتصفّح المحلية
      const [ty, tm] = businessYmd(toDate(task.createdAt).getTime()).split('-').map(Number);
      return ty === selectedYear && tm === selectedMonth;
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

  // ✅ المُجمّعات على مستوى الشهر — تُمرَّر لكل موظف عبر معادلة payroll.ts الموحّدة
  const monthAgg = useMemo<MonthAggregates>(() => ({
    totalMonthRevenue,
    totalCostPool,
    adCostPerTask,
    isLoss,
    model,
  }), [totalMonthRevenue, totalCostPool, adCostPerTask, isLoss, model]);

  // المهام مختومة بوقت الإنشاء — ترتيبها هو اللي بيحدّد شريحة العمولة لكل مهمة.
  const payrollTasks = useMemo(() => (filteredTasks ? toPayrollTasks(filteredTasks) : []), [filteredTasks]);

  // حساب رواتب المصممين (نسبة أو مرتب ثابت) — نفس معادلة /api/my-earnings بالحرف
  const designerPayouts = useMemo(() => {
    if (!users || !filteredTasks) return [];
    return users.filter(u => u.role === 'designer').map(designer => {
      const resolved = resolveSalaryTypeForMonth(designer as unknown as EmployeeConfigInput, monthKey);
      return buildUserPayout({
        userId: designer.uid,
        userName: designer.name || 'بدون اسم',
        role: 'designer',
        userTasks: payrollTasks.filter(t => t.designerId === designer.uid),
        customPercentage: designer.customPercentage,
        salaryType: resolved.salaryType,
        fixedSalary: resolved.fixedSalary,
        commissionTiers: attendanceSettings.commissionTiers,
        agg: monthAgg,
      });
    }).sort((a, b) => b.salary - a.salary);
  }, [users, filteredTasks, payrollTasks, monthAgg, monthKey, attendanceSettings]);

  // حساب رواتب المودريتورات (نسبة / مرتب ثابت / ثابت + عمولة شرائح)
  const moderatorPayouts = useMemo(() => {
    if (!users || !filteredTasks) return [];
    return users.filter(u => u.role === 'moderator').map(moderator => {
      const resolved = resolveSalaryTypeForMonth(moderator as unknown as EmployeeConfigInput, monthKey);
      return buildUserPayout({
        userId: moderator.uid,
        userName: moderator.name || 'بدون اسم',
        role: 'moderator',
        userTasks: payrollTasks.filter(t => t.moderatorId === moderator.uid),
        customPercentage: moderator.customPercentage,
        salaryType: resolved.salaryType,
        fixedSalary: resolved.fixedSalary,
        commissionTiers: attendanceSettings.commissionTiers,
        agg: monthAgg,
      });
    }).sort((a, b) => b.salary - a.salary);
  }, [users, filteredTasks, payrollTasks, monthAgg, monthKey, attendanceSettings]);

  // ✅ مصفوفات العرض: للشهور القديمة نعرض اللقطة المحفوظة كما هي (إن وجدت)، وإلا حساب حي بالنظام القديم.
  // المديرون يظهرون فقط من اللقطة المحفوظة (النظام الجديد بلا رواتب مديرين).
  // نتأكد إن اللقطة بتاعة الشهر المختار نفسه (نتفادى عرض لقطة شهر سابق لحظة تبديل الشهر).
  const currentSalaryId = monthKey;
  // نعرض اللقطة المحفوظة للشهور المؤرشفة (قديمة) أو الشهور المُعتمَدة (مجمّدة)
  const useSnapshot = savedSnapshot?.id === currentSalaryId && (isPastMonth || savedSnapshot?.finalized === true);

  // ✅ أرقام الشهر المعروضة — من اللقطة لو الشهر مؤرشف/مُعتمَد.
  //
  // البانر بيوعد بالنص: «الأرقام متجمّدة زي ما اتحفظت ومش بتتغير لو اتعدّلت مهمة».
  // ده مكانش صحيح: الرواتب بس هي اللي كانت بتتقرا من اللقطة، أما إجمالي الإيرادات
  // فكان بيتجمع لايف من filteredTasks، وبالتالي صافي الإيرادات وربح المالك ونسبة
  // الرواتب كلهم كانوا بيتحركوا لو أي مهمة في شهر مُعتمَد اتعدّلت بعد الاعتماد —
  // فالشهر يبطل يتوازن (ربح المالك ≠ صافي مجمّد − رواتب مجمّدة) من غير أي أثر في السجل.
  // الإعلان والمصاريف الإضافية مش محتاجين علاج: بيترجعوا من اللقطة عند التحميل.
  // الرجوع للقيمة اللايف مقصود للقطات القديمة اللي اتحفظت قبل ما الحقل ده يتخزن.
  const displayTotalMonthRevenue = useSnapshot && savedSnapshot?.totalMonthRevenue != null
    ? savedSnapshot.totalMonthRevenue
    : totalMonthRevenue;
  const displayTotalServices = useSnapshot && savedSnapshot?.totalServices != null
    ? savedSnapshot.totalServices
    : totalServices;
  const displayNetRevenue = displayTotalMonthRevenue - totalCostPool;
  const displayIsLoss = displayNetRevenue < 0;
  // هل إيراد الشهر ده متجمّد فعلاً؟ (اللقطة فيها الرقم) — يفرّق بين شهر مُعتمَد قبل تفعيل
  // التجميد وشهر مُعتمَد بعده، عشان البانر ما يوعدش بحاجة مش بتحصل.
  const isRevenueFrozen = useSnapshot && savedSnapshot?.totalMonthRevenue != null;

  // ✅ الخصومات/الإضافات اليدوية تُطبَّق عند العرض على الأساس (لقطة محفوظة أو حساب حي) —
  // فلا تُخزَّن مدمجة في اللقطة (نتفادى الحساب المزدوج)، وتظهر صح في الأرشيف من خريطة adjustments المحفوظة.
  // الراتب المعروض = الأساس (نسبة/ثابت) ← + التعديل اليدوي ← + صافي السلف/الجزاءات/المكافآت
  const displayDesignerPayouts = useMemo(() => {
    const base = useSnapshot ? Object.values(savedSnapshot!.designerPayouts || {}) : designerPayouts;
    return base.map(p => applyEntries(applyAdjustment(p, adjustments[p.userId]), entriesByUser[p.userId] || [])).sort((a, b) => b.salary - a.salary);
  }, [useSnapshot, savedSnapshot, designerPayouts, adjustments, entriesByUser]);
  const displayModeratorPayouts = useMemo(() => {
    const base = useSnapshot ? Object.values(savedSnapshot!.moderatorPayouts || {}) : moderatorPayouts;
    return base.map(p => applyEntries(applyAdjustment(p, adjustments[p.userId]), entriesByUser[p.userId] || [])).sort((a, b) => b.salary - a.salary);
  }, [useSnapshot, savedSnapshot, moderatorPayouts, adjustments, entriesByUser]);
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

  // ✅ نسبة الرواتب (المفروض ~50%) بتتقاس على صافي إيراد الشغل المتعيّن، مع استثناء شغل
  // أصحاب المرتب الثابت من المقام (زي ما هم مستثنون من البسط) عشان وجود مرتب ثابت ما
  // يخفّضش النسبة ويطلّع تحذير "خارج الهدف" بالغلط. النظام الجديد: نصيب الإعلان بنسبة الإيراد.
  const fixedUserIds = useMemo(
    () => new Set((users || []).filter(u => u.salaryType === 'fixed').map(u => u.uid)),
    [users]
  );
  const metricAssignedTasks = useMemo(
    () => assignedTasks.filter(t =>
      (t.designerId && !fixedUserIds.has(t.designerId)) ||
      (t.moderatorId && !fixedUserIds.has(t.moderatorId))
    ),
    [assignedTasks, fixedUserIds]
  );
  const metricAssignedNetRevenue = useMemo(() => {
    const rev = metricAssignedTasks.reduce((sum, t) => sum + (t.financialPaid || 0), 0);
    const adCost = adByRevenue
      ? (totalMonthRevenue > 0 ? totalCostPool * (rev / totalMonthRevenue) : 0)
      : metricAssignedTasks.length * adCostPerTask;
    return rev - adCost;
  }, [metricAssignedTasks, adByRevenue, totalCostPool, totalMonthRevenue, adCostPerTask]);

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

  // إعادة حساب الراتب النهائي لموظف (أساس + تعديل يدوي + سلف/جزاءات) وكتابته في مرآة المستخدم.
  // تُمرَّر freshEntries عند إضافة/حذف بند فوراً (قبل ما الـ listener يحدّث entriesByUser).
  const recomputeAndMirror = async (userId: string, freshEntries?: PayrollEntry[]) => {
    const base = [...designerPayouts, ...moderatorPayouts].find(p => p.userId === userId);
    if (!base) return;
    const ents = freshEntries ?? (entriesByUser[userId] || []);
    await writeUserSalaryMirror(applyEntries(applyAdjustment(base, adjustments[userId]), ents));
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
      if (basePayout) await writeUserSalaryMirror(applyEntries(applyAdjustment(basePayout, newAdj), entriesByUser[editingAdjustment.userId] || []));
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
      // مزامنة فورية: المرآة ترجع للأساس + السلف/الجزاءات (بدون التعديل اليدوي) + سجل تدقيق
      const basePayout = [...designerPayouts, ...moderatorPayouts].find(p => p.userId === editingAdjustment.userId);
      if (basePayout) await writeUserSalaryMirror(applyEntries(basePayout, entriesByUser[editingAdjustment.userId] || []));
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
        totalMonthRevenue,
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
        salaryType: 'percentage', // التبديل لنظام النسبة (يلغي وضع المرتب الثابت لو كان مفعّلاً)
      });

      // مزامنة فورية لمرآة الموظف بالنسبة الجديدة + سجل تدقيق
      const basePayout = [...designerPayouts, ...moderatorPayouts].find(p => p.userId === editingPercentage.userId);
      if (basePayout) {
        // نفس منطق الباني: شهر الخسارة = صفر، وإلا (صافي×النسبة + مكافأة التقييم) بحد أدنى صفر
        const newPctSalary = isLoss ? 0 : Math.max(0, basePayout.netProfit * (percentage / 100) + (basePayout.ratingBonus ?? 0));
        const recomputed: UserPayout = { ...basePayout, percentage, salary: newPctSalary, isFixedSalary: false, baseSalary: undefined, adjustmentAmount: undefined, adjustmentMode: undefined, adjustmentValue: undefined };
        await writeUserSalaryMirror(applyEntries(applyAdjustment(recomputed, adjustments[editingPercentage.userId]), entriesByUser[editingPercentage.userId] || []));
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
        salaryType: 'percentage', // يلغي وضع المرتب الثابت ويرجّع للنسبة الافتراضية
      });

      // مزامنة فورية لمرآة الموظف بالنسبة الافتراضية + سجل تدقيق
      const def = editingPercentage.defaultPercentage;
      const basePayout = [...designerPayouts, ...moderatorPayouts].find(p => p.userId === editingPercentage.userId);
      if (basePayout) {
        const newPctSalary = isLoss ? 0 : Math.max(0, basePayout.netProfit * (def / 100) + (basePayout.ratingBonus ?? 0));
        const recomputed: UserPayout = { ...basePayout, percentage: def, salary: newPctSalary, isFixedSalary: false, baseSalary: undefined, adjustmentAmount: undefined, adjustmentMode: undefined, adjustmentValue: undefined };
        await writeUserSalaryMirror(applyEntries(applyAdjustment(recomputed, adjustments[editingPercentage.userId]), entriesByUser[editingPercentage.userId] || []));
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

  // حفظ مرتب ثابت لموظف (سارة ناصر مثلاً) — يلغي النسبة ويُدفع كامل حتى في شهر الخسارة
  const handleSaveFixedSalary = async () => {
    if (!firestore || !editingPercentage || isReadOnly) return;
    const amount = parseFloat(editFixedSalary);
    if (isNaN(amount) || amount < 0) {
      toast({ title: 'خطأ', description: 'أدخل مبلغاً صحيحاً للمرتب الثابت', variant: 'destructive' });
      return;
    }
    setSavingPercentage(true);
    try {
      await updateDoc(doc(firestore, 'users', editingPercentage.userId), {
        salaryType: 'fixed',
        fixedSalary: amount,
      });
      // مرآة فورية: المرتب الثابت + التعديل اليدوي + السلف/الجزاءات
      const base = [...designerPayouts, ...moderatorPayouts].find(p => p.userId === editingPercentage.userId);
      if (base) {
        const fixedPayout: UserPayout = { ...base, isFixedSalary: true, salary: amount, percentage: 0, ratingBonus: 0, baseSalary: undefined, adjustmentAmount: undefined, adjustmentMode: undefined, adjustmentValue: undefined };
        await writeUserSalaryMirror(applyEntries(applyAdjustment(fixedPayout, adjustments[editingPercentage.userId]), entriesByUser[editingPercentage.userId] || []));
      }
      await logSalaryAudit('salary_type_fixed', editingPercentage.userId, null, { fixedSalary: amount });
      toast({ title: 'تم الحفظ', description: `${editingPercentage.userName}: مرتب ثابت ${Math.round(amount).toLocaleString()} ج` });
      setEditingPercentage(null);
      setEditFixedSalary('');
    } catch (error) {
      console.error('Error saving fixed salary:', error);
      toast({ title: 'خطأ', description: 'حدث خطأ أثناء حفظ المرتب الثابت', variant: 'destructive' });
    } finally {
      setSavingPercentage(false);
    }
  };

  // فتح نافذة السلف/الجزاءات لموظف
  const openEntriesDialog = (userId: string, userName: string) => {
    setManagingEntries({ userId, userName });
    setEntryType('advance');
    setEntryAmount('');
    setEntryReason('');
  };

  // إضافة بند سلفة/جزاء/مكافأة لموظف لهذا الشهر
  const handleSaveEntry = async () => {
    if (!firestore || !user || !managingEntries || isReadOnly) return;
    const amount = parseFloat(entryAmount);
    if (isNaN(amount) || amount <= 0) {
      toast({ title: 'خطأ', description: 'أدخل مبلغاً موجباً', variant: 'destructive' });
      return;
    }
    setSavingEntry(true);
    try {
      const actor = user as { uid: string; name?: string; email?: string };
      const reason = entryReason.trim();
      const ref = await addDoc(collection(firestore, 'payroll_entries'), {
        userId: managingEntries.userId,
        monthKey,
        type: entryType,
        amount,
        reason,
        createdAt: Timestamp.now(),
        createdBy: actor.uid,
        createdByName: actor.name || actor.email || actor.uid,
      });
      const fresh: PayrollEntry[] = [
        ...(entriesByUser[managingEntries.userId] || []),
        { id: ref.id, userId: managingEntries.userId, monthKey, type: entryType, amount, reason, createdAt: Timestamp.now(), createdBy: actor.uid },
      ];
      await recomputeAndMirror(managingEntries.userId, fresh);
      await logSalaryAudit('payroll_entry_add', managingEntries.userId, null, { type: entryType, amount, reason });
      toast({ title: 'تمت الإضافة', description: `${entryType === 'bonus' ? 'مكافأة' : entryType === 'advance' ? 'سلفة' : 'جزاء'} ${Math.round(amount).toLocaleString()} ج` });
      setEntryAmount('');
      setEntryReason('');
    } catch (error) {
      console.error('Error adding payroll entry:', error);
      toast({ title: 'خطأ', description: 'تعذّر حفظ البند', variant: 'destructive' });
    } finally {
      setSavingEntry(false);
    }
  };

  // حذف بند سلفة/جزاء/مكافأة. خصم الحضور التلقائي (id يبدأ بـ attendance_) بيتعمله «إعفاء»
  // بدل الحذف — عشان الكرون اليومي مايرجّعوش تاني (بيحترم waived) والمرآة تتحدّث فورًا.
  const handleDeleteEntry = async (entryId: string) => {
    if (!firestore || !managingEntries || isReadOnly) return;
    try {
      const isAuto = entryId.startsWith('attendance_');
      if (isAuto) {
        await updateDoc(doc(firestore, 'payroll_entries', entryId), { waived: true, amount: 0 });
        const fresh = (entriesByUser[managingEntries.userId] || []).map(e => (e.id === entryId ? { ...e, amount: 0 } : e));
        await recomputeAndMirror(managingEntries.userId, fresh);
        await logSalaryAudit('payroll_entry_delete', managingEntries.userId, { entryId, waived: true }, null);
        toast({ title: 'تم الإعفاء من خصم الحضور' });
        return;
      }
      await deleteDoc(doc(firestore, 'payroll_entries', entryId));
      const fresh = (entriesByUser[managingEntries.userId] || []).filter(e => e.id !== entryId);
      await recomputeAndMirror(managingEntries.userId, fresh);
      await logSalaryAudit('payroll_entry_delete', managingEntries.userId, { entryId }, null);
      toast({ title: 'تم الحذف' });
    } catch (error) {
      console.error('Error deleting payroll entry:', error);
      toast({ title: 'خطأ', description: 'تعذّر حذف البند', variant: 'destructive' });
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

  /**
   * ترحيل المبلغ اللي الراتب مكفّاش لتغطيته إلى الشهر الجاي كسلفة.
   *
   * قرار المالك: الترحيل بموافقة الإدارة (مش تلقائي) والموظف يشوف المبلغ. من غير ده كان
   * الفرق بيتبخّر — الراتب بيتقفل عند صفر والباقي ما بيظهرش في أي رقم ولا بيترحّل، فالشركة
   * تخسر باقي السلفة/الجزاء من غير أثر في الدفاتر.
   */
  const handleCarryForward = async (payout: UserPayout) => {
    const amount = Math.round(payout.unrecovered ?? 0);
    if (!firestore || !user || isReadOnly || amount <= 0) return;
    const nextY = selectedMonth === 12 ? selectedYear + 1 : selectedYear;
    const nextM = selectedMonth === 12 ? 1 : selectedMonth + 1;
    const nextKey = `${nextY}-${nextM.toString().padStart(2, '0')}`;
    setCarryingOver(payout.userId);
    try {
      const actor = user as { uid: string; name?: string; email?: string };
      await addDoc(collection(firestore, 'payroll_entries'), {
        userId: payout.userId,
        monthKey: nextKey,
        type: 'advance' as PayrollEntryType,
        amount,
        reason: `مرحّل من ${monthKey} (الراتب مكفّاش لتغطية الخصم)`,
        carriedFrom: monthKey,
        createdAt: Timestamp.now(),
        createdBy: actor.uid,
        createdByName: actor.name || actor.email || actor.uid,
      });
      await logSalaryAudit('carry_forward', payout.userId, { monthKey }, { toMonth: nextKey, amount });
      toast({
        title: 'تم الترحيل',
        description: `${Math.round(amount).toLocaleString()} جنيه اتضافت كسلفة على ${payout.userName} في شهر ${nextKey}`,
      });
    } catch (error) {
      console.error('carry forward error:', error);
      toast({ title: 'خطأ', description: 'تعذّر ترحيل المبلغ — حاول تاني', variant: 'destructive' });
    } finally {
      setCarryingOver(null);
    }
  };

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
          isFixedSalary: payout.isFixedSalary,
          ratingBonus: payout.ratingBonus,
          adjustmentAmount: payout.adjustmentAmount,
          entriesNet: computeEntriesNet(entriesByUser[payout.userId] || []),
        },
        personTasks,
        // الإجماليات بتيجي من اللقطة المجمّدة بينما personTasks حيّة — نقول ده في الكشف
        // بدل ما الموظف يلاقي الجدول مش جامع على الإجمالي ويفتكره غلط.
        { monthLabel, year: selectedYear, frozenNotice: useSnapshot }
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
  // نقيس على راتب النسبة الصافي فقط من الأساس (قبل التعديل/السلف): نستثني مكافأة التقييم
  // (ratingBonus) والمرتبات الثابتة — عشان المكافآت/الثوابت ما تطلّعش تحذير "خارج الهدف" بالغلط.
  const metricDesignerBase = useSnapshot ? Object.values(savedSnapshot!.designerPayouts || {}) : designerPayouts;
  const metricModeratorBase = useSnapshot ? Object.values(savedSnapshot!.moderatorPayouts || {}) : moderatorPayouts;
  const baseTotalSalaries = [...metricDesignerBase, ...metricModeratorBase]
    .filter(p => !p.isFixedSalary)
    .reduce((sum, p) => sum + ((p.baseSalary ?? p.salary) - (p.ratingBonus ?? 0)), 0);
  // المقام مستثنى منه شغل أصحاب المرتب الثابت (زي البسط) عشان النسبة تبقى متّسقة
  const salaryPercentage = metricAssignedNetRevenue > 0 ? (baseTotalSalaries / metricAssignedNetRevenue) * 100 : 0;

  // ✅ ربح المالك = صافي الإيرادات − مصروف الرواتب المكتسب.
  // مصروف الرواتب هنا = الأساس + التعديل اليدوي + المكافأة − الجزاء، **بدون** أثر السلفة:
  // السلفة قرض بيتسدّد مش مصروف، فما بتأثرش على ربح المالك سواء كانت أقل أو أكبر من الراتب
  // (نحسبه بنفس دوال العرض على الأساس مع استبعاد بنود السلفة فقط — يتفادى مشاكل التقصيف عند صفر).
  const ownerSalaryExpense =
    [...metricDesignerBase, ...metricModeratorBase].reduce((sum, p) =>
      sum + applyEntries(
        applyAdjustment(p, adjustments[p.userId]),
        (entriesByUser[p.userId] || []).filter(e => e.type !== 'advance')
      ).salary, 0)
    + totalManagerSalaries; // رواتب المديرين (لقطات قديمة فقط) كما هي
  // صافي الإيرادات المعروض (المجمّد لو الشهر مُعتمَد) — مش الحي — عشان ربح المالك
  // في شهر مُعتمَد ما يفضلش يتحرك مع تعديلات المهام بينما الرواتب مجمّدة.
  const ownerProfit = displayNetRevenue - ownerSalaryExpense;

  // ✅ تصدير كشف مرتبات الشهر كامل (CSV بترميز UTF-8 للعربي)
  const handleExportPayroll = () => {
    const monthLabel = months.find(m => m.value === selectedMonth)?.label || '';
    const r = (n: number | undefined) => Math.round(n || 0);
    const esc = (v: string | number) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['الاسم', 'الدور', 'الخدمات', 'إجمالي (مدفوع)', 'نصيب التكاليف', 'صافي الربح', 'النسبة %', 'الراتب الأساسي', 'مكافأة التقييم', 'تعديل يدوي', 'سلف/جزاءات (صافي)', 'الراتب النهائي'];
    const body: (string | number)[][] = [];
    const addRow = (p: UserPayout, role: string) => {
      const entriesNet = computeEntriesNet(entriesByUser[p.userId] || []);
      // نشتق الأساس من الراتب النهائي (top-down زي الـ PDF) عشان البنود تجمع للنهائي دايماً —
      // حتى لو التقصيف على صفر خلّى الأساس سالباً: pctOnly + مكافأة + تعديل + سلف/جزاءات = النهائي.
      const pctOnly = p.salary - (p.ratingBonus ?? 0) - (p.adjustmentAmount || 0) - entriesNet;
      body.push([p.userName, role, p.servicesCount, r(p.totalRevenue), r(p.advertisingCost), r(p.netProfit), p.isFixedSalary ? 'ثابت' : p.percentage, r(pctOnly), r(p.ratingBonus), r(p.adjustmentAmount), r(entriesNet), r(p.salary)]);
    };
    displayDesignerPayouts.forEach(p => addRow(p, 'مصمم'));
    displayModeratorPayouts.forEach(p => addRow(p, 'مودريتور'));
    body.push(['الإجمالي', '', '', '', '', '', '', '', '', '', '', r(totalSalaries)]);
    const meta: (string | number)[][] = [
      ['الشهر', `${monthLabel} ${selectedYear}`],
      ['تكلفة الإعلان (شامل الضريبة)', r(totalAdCostWithVat)],
      ['مصاريف إضافية', r(additionalCostsNum)],
      ['صافي الإيرادات', r(displayNetRevenue)],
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

      {/* ⚠️ فشل قراءة إعدادات الحضور: شرائح العمولة المعروضة وقتها افتراضية، فأي مودريتور
          على نظام «ثابت + عمولة» ممكن يبان برقم مختلف عن صفحته. لازم يتقال بصوت عالي. */}
      {attendanceSettingsError && (
        <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-lg">
          <p className="text-sm text-amber-800 dark:text-amber-200">
            ⚠️ متعرفناش نقرا إعدادات الحضور، فشرائح العمولة المعروضة دلوقتي هي الافتراضية.
            لو فيه مودريتور على نظام «مرتب ثابت + عمولة» متعتمدش على رقمه لحد ما الصفحة تتحمّل تاني.
          </p>
        </div>
      )}

      {/* 🔒 بانر القفل: أرشيف (شهر قديم) أو معتمَد (مجمّد) */}
      {isReadOnly && (
        <div className="flex items-center justify-between gap-2 p-3 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg">
          <p className="text-sm text-slate-700 dark:text-slate-200 flex items-center gap-2">
            <span className="text-lg">🔒</span>
            {isFinalized ? (
              // البانر ده كان بيوعد بالتجميد الكامل لأي شهر مُعتمَد. اللقطات اللي اتحفظت قبل
              // ما `totalMonthRevenue` يتخزّن مفيهاش الرقم ده، فبترجع للحساب الحي وبتفضل
              // تتحرك مع تعديلات المهام — يعني الوعد كان غلط بالظبط في الشهور القديمة.
              // مفيش backfill (قرار المالك)، فالحل إن الرسالة تقول الحقيقة لكل حالة.
              isRevenueFrozen ? (
                <span><span className="font-semibold">شهر مُعتمَد (مجمّد).</span> الأرقام متجمّدة زي ما اتحفظت ومش بتتغير لو اتعدّلت مهمة. اضغط &quot;إعادة فتح&quot; عشان تعدّل.</span>
              ) : (
                <span><span className="font-semibold">شهر مُعتمَد — الرواتب متجمّدة.</span> بس إجمالي الإيراد بيتحسب لايف (الشهر ده اتعُمد قبل تفعيل تجميد الإيراد)، فأرقام الإيراد وربح المالك ممكن تتغير لو اتعدّلت مهمة. اضغط &quot;إعادة فتح&quot; ثم &quot;اعتماد&quot; تاني عشان تجمّدها.</span>
              )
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
                <p className="text-base sm:text-lg font-bold">{displayTotalServices}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <DollarSign className="h-4 w-4 sm:h-5 sm:w-5 text-emerald-600" />
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">إجمالي الإيرادات</p>
                <p className="text-base sm:text-lg font-bold">
                  {Math.round(displayTotalMonthRevenue).toLocaleString()} جنيه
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
              {displayIsLoss
                ? <TrendingDown className="h-4 w-4 sm:h-5 sm:w-5 text-red-600" />
                : <DollarSign className="h-4 w-4 sm:h-5 sm:w-5 text-green-700" />}
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">{displayIsLoss ? 'صافي الخسارة' : 'صافي الإيرادات'}</p>
                <p className={`text-base sm:text-lg font-bold ${displayIsLoss ? 'text-red-600' : 'text-green-700'}`}>
                  {displayIsLoss ? '-' : ''}{Math.abs(Math.round(displayNetRevenue)).toLocaleString()} جنيه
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
          {!isLoss && !isReadOnly && metricAssignedNetRevenue > 0 && Math.abs(salaryPercentage - targetPct) > 1 && (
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
                    <p>• صافي إيراد الشغل المتعيّن: {Math.round(metricAssignedNetRevenue).toLocaleString()} جنيه</p>
                    <p>• الرواتب المتوقعة ({targetPct}%): {Math.round(metricAssignedNetRevenue * (targetPct / 100)).toLocaleString()} جنيه</p>
                    <p>• رواتب النسبة الفعلية: {Math.round(baseTotalSalaries).toLocaleString()} جنيه</p>
                    <p className="font-bold">• الفرق: {Math.round(Math.abs(metricAssignedNetRevenue * (targetPct / 100) - baseTotalSalaries)).toLocaleString()} جنيه</p>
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
                                const u = users?.find(x => x.uid === payout.userId);
                                setEditingPercentage({
                                  userId: payout.userId,
                                  userName: payout.userName,
                                  currentPercentage: payout.percentage,
                                  defaultPercentage: DEFAULT_DESIGNER_PERCENTAGE,
                                  role: 'designer',
                                });
                                setEditSalaryMode(u?.salaryType === 'fixed' ? 'fixed' : 'percentage');
                                setEditFixedSalary(u?.fixedSalary != null ? String(u.fixedSalary) : '');
                                setNewPercentage(payout.percentage.toString());
                              }}
                              className="text-muted-foreground hover:text-foreground"
                              title="نسبة / مرتب ثابت"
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
                              title="خصم / إضافة (تعديل واحد)"
                            >
                              <Wallet className="h-4 w-4" />
                            </Button>
                          )}
                          {!isReadOnly && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openEntriesDialog(payout.userId, payout.userName)}
                              className="text-muted-foreground hover:text-foreground"
                              title="سلف / جزاءات / مكافآت"
                            >
                              <HandCoins className="h-4 w-4" />
                            </Button>
                          )}
                          <div className="text-right">
                            <p className="text-2xl font-bold text-green-600">
                              {Math.round(payout.salary).toLocaleString()} جنيه
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {payout.isFixedSalary ? (
                                <span className="text-indigo-600 font-semibold">مرتب ثابت</span>
                              ) : (
                                <>
                                  الراتب ({payout.percentage}%)
                                  {payout.isCustomPercentage && payout.percentage !== payout.defaultPercentage && (
                                    <span className="text-orange-600"> ← {payout.defaultPercentage}%</span>
                                  )}
                                </>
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
                            {computeEntriesNet(entriesByUser[payout.userId] || []) !== 0 && (
                              <p className={`text-[11px] ${computeEntriesNet(entriesByUser[payout.userId] || []) >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                                سلف/جزاءات {computeEntriesNet(entriesByUser[payout.userId] || []) >= 0 ? '+' : '-'}{Math.abs(Math.round(computeEntriesNet(entriesByUser[payout.userId] || []))).toLocaleString()}
                              </p>
                            )}
                            {/* الخصم اللي الراتب مكفّاش لتغطيته. الراتب بيتقفل عند صفر، فمن غير
                                السطر ده الفرق كان بيختفي خالص — لا بيتخصم ولا بيترحّل ولا بيتسجل.
                                الترحيل بموافقة الإدارة (قرار المالك) مش تلقائي. */}
                            {(payout.unrecovered ?? 0) > 0 && (
                              <div className="mt-1 flex flex-wrap items-center gap-2">
                                <p className="text-[11px] text-red-700 dark:text-red-400 font-semibold">
                                  متبقي عليه {Math.round(payout.unrecovered!).toLocaleString()} جنيه (الراتب مكفّاش)
                                </p>
                                {!isReadOnly && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-7 text-[11px] gap-1"
                                    disabled={carryingOver === payout.userId}
                                    onClick={() => handleCarryForward(payout)}
                                  >
                                    {carryingOver === payout.userId ? 'جارٍ...' : 'رحّل للشهر الجاي'}
                                  </Button>
                                )}
                              </div>
                            )}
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
                        <div className={`p-2 rounded text-center ${payout.isFixedSalary ? 'bg-indigo-50' : payout.isCustomPercentage ? 'bg-orange-50' : 'bg-emerald-50'}`}>
                          <p className={`font-bold ${payout.isFixedSalary ? 'text-indigo-700' : payout.isCustomPercentage ? 'text-orange-700' : 'text-emerald-700'}`}>
                            {payout.isFixedSalary ? 'ثابت' : `${payout.percentage}%`}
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
                                const u = users?.find(x => x.uid === payout.userId);
                                setEditingPercentage({
                                  userId: payout.userId,
                                  userName: payout.userName,
                                  currentPercentage: payout.percentage,
                                  defaultPercentage: DEFAULT_MODERATOR_PERCENTAGE,
                                  role: 'moderator',
                                });
                                setEditSalaryMode(u?.salaryType === 'fixed' ? 'fixed' : 'percentage');
                                setEditFixedSalary(u?.fixedSalary != null ? String(u.fixedSalary) : '');
                                setNewPercentage(payout.percentage.toString());
                              }}
                              className="text-muted-foreground hover:text-foreground"
                              title="نسبة / مرتب ثابت"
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
                              title="خصم / إضافة (تعديل واحد)"
                            >
                              <Wallet className="h-4 w-4" />
                            </Button>
                          )}
                          {!isReadOnly && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openEntriesDialog(payout.userId, payout.userName)}
                              className="text-muted-foreground hover:text-foreground"
                              title="سلف / جزاءات / مكافآت"
                            >
                              <HandCoins className="h-4 w-4" />
                            </Button>
                          )}
                          <div className="text-right">
                            <p className="text-2xl font-bold text-green-600">
                              {Math.round(payout.salary).toLocaleString()} جنيه
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {payout.isFixedSalary ? (
                                <span className="text-indigo-600 font-semibold">مرتب ثابت</span>
                              ) : (
                                <>
                                  الراتب ({payout.percentage}%)
                                  {payout.isCustomPercentage && payout.percentage !== payout.defaultPercentage && (
                                    <span className="text-orange-600"> ← {payout.defaultPercentage}%</span>
                                  )}
                                </>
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
                            {computeEntriesNet(entriesByUser[payout.userId] || []) !== 0 && (
                              <p className={`text-[11px] ${computeEntriesNet(entriesByUser[payout.userId] || []) >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                                سلف/جزاءات {computeEntriesNet(entriesByUser[payout.userId] || []) >= 0 ? '+' : '-'}{Math.abs(Math.round(computeEntriesNet(entriesByUser[payout.userId] || []))).toLocaleString()}
                              </p>
                            )}
                            {/* الخصم اللي الراتب مكفّاش لتغطيته. الراتب بيتقفل عند صفر، فمن غير
                                السطر ده الفرق كان بيختفي خالص — لا بيتخصم ولا بيترحّل ولا بيتسجل.
                                الترحيل بموافقة الإدارة (قرار المالك) مش تلقائي. */}
                            {(payout.unrecovered ?? 0) > 0 && (
                              <div className="mt-1 flex flex-wrap items-center gap-2">
                                <p className="text-[11px] text-red-700 dark:text-red-400 font-semibold">
                                  متبقي عليه {Math.round(payout.unrecovered!).toLocaleString()} جنيه (الراتب مكفّاش)
                                </p>
                                {!isReadOnly && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-7 text-[11px] gap-1"
                                    disabled={carryingOver === payout.userId}
                                    onClick={() => handleCarryForward(payout)}
                                  >
                                    {carryingOver === payout.userId ? 'جارٍ...' : 'رحّل للشهر الجاي'}
                                  </Button>
                                )}
                              </div>
                            )}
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
                        <div className={`p-2 rounded text-center ${payout.isFixedSalary ? 'bg-indigo-50' : payout.isCustomPercentage ? 'bg-orange-50' : 'bg-emerald-50'}`}>
                          <p className={`font-bold ${payout.isFixedSalary ? 'text-indigo-700' : payout.isCustomPercentage ? 'text-orange-700' : 'text-emerald-700'}`}>
                            {payout.isFixedSalary ? 'ثابت' : `${payout.percentage}%`}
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

      {/* نافذة تعديل النسبة / المرتب الثابت */}
      <Dialog open={!!editingPercentage} onOpenChange={(open) => !open && setEditingPercentage(null)}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Percent className="h-5 w-5" />
              نظام راتب الموظف
            </DialogTitle>
            <DialogDescription>
              <span className="font-bold">{editingPercentage?.userName}</span>
              <br />
              <span className="text-xs">
                الدور: {editingPercentage?.role === 'designer' ? 'مصمم' : 'مودريتور'} |
                النسبة الافتراضية: {editingPercentage?.defaultPercentage}%
              </span>
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            {/* اختيار النظام: نسبة أو مرتب ثابت */}
            <div className="flex items-center gap-2">
              <Button type="button" variant={editSalaryMode === 'percentage' ? 'default' : 'outline'} size="sm" onClick={() => setEditSalaryMode('percentage')} className="flex-1">
                نسبة من الربح
              </Button>
              <Button type="button" variant={editSalaryMode === 'fixed' ? 'default' : 'outline'} size="sm" onClick={() => setEditSalaryMode('fixed')} className="flex-1">
                مرتب ثابت
              </Button>
            </div>

            {editSalaryMode === 'percentage' ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-4 items-center gap-4">
                  <Label htmlFor="percentage" className="text-right">النسبة الجديدة</Label>
                  <div className="col-span-3 flex items-center gap-2">
                    <Input id="percentage" type="number" min="0" max="100" step="0.5" value={newPercentage} onChange={(e) => setNewPercentage(e.target.value)} className="flex-1" />
                    <span className="text-lg font-bold">%</span>
                  </div>
                </div>
                <div className="text-sm text-muted-foreground">
                  <p>• النسبة الحالية: <span className="font-bold">{editingPercentage?.currentPercentage}%</span></p>
                  <p>• النسبة الافتراضية: <span className="font-bold">{editingPercentage?.defaultPercentage}%</span></p>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-4 items-center gap-4">
                  <Label htmlFor="fixedSalary" className="text-right">المرتب الشهري</Label>
                  <div className="col-span-3 flex items-center gap-2">
                    <Input id="fixedSalary" type="number" min="0" step="100" placeholder="مثال: 8000" value={editFixedSalary} onChange={(e) => setEditFixedSalary(e.target.value)} className="flex-1" />
                    <span className="text-lg font-bold">ج</span>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  مبلغ ثابت شهرياً — لا يتأثر بالنسبة ولا يُصفّر في شهر الخسارة. (الموظف هيشوف "مرتبك الثابت" بدل النسبة).
                </p>
              </>
            )}
          </div>
          <DialogFooter className="flex gap-2 sm:gap-0">
            {editSalaryMode === 'percentage' && editingPercentage?.currentPercentage !== editingPercentage?.defaultPercentage && (
              <Button variant="outline" onClick={handleResetPercentage} disabled={savingPercentage} className="flex items-center gap-1">
                <RotateCcw className="h-4 w-4" />
                إعادة للافتراضي
              </Button>
            )}
            <Button onClick={editSalaryMode === 'fixed' ? handleSaveFixedSalary : handleSavePercentage} disabled={savingPercentage}>
              {savingPercentage ? 'جاري الحفظ...' : editSalaryMode === 'fixed' ? 'حفظ المرتب الثابت' : 'حفظ النسبة'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* نافذة السلف / الجزاءات / المكافآت (بنود متعددة) */}
      <Dialog open={!!managingEntries} onOpenChange={(open) => !open && setManagingEntries(null)}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <HandCoins className="h-5 w-5" />
              السلف / الجزاءات / المكافآت
            </DialogTitle>
            <DialogDescription>
              لـ <span className="font-bold">{managingEntries?.userName}</span> — لشهر {selectedMonth}/{selectedYear}
              <br />
              <span className="text-xs">سلفة وجزاء = خصم من الراتب • مكافأة = إضافة</span>
            </DialogDescription>
          </DialogHeader>

          {/* قائمة البنود الحالية */}
          <div className="max-h-48 overflow-y-auto space-y-2">
            {(entriesByUser[managingEntries?.userId || ''] || []).length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-3">لا توجد بنود لهذا الشهر</p>
            ) : (
              (entriesByUser[managingEntries?.userId || ''] || [])
                .slice()
                .sort((a, b) => toDate(b.createdAt).getTime() - toDate(a.createdAt).getTime())
                .map(e => (
                  <div key={e.id} className="flex items-center justify-between gap-2 p-2 rounded border bg-muted/30">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`text-xs font-semibold px-1.5 py-0.5 rounded ${e.type === 'bonus' ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                        {e.type === 'bonus' ? 'مكافأة' : e.type === 'advance' ? 'سلفة' : 'جزاء'}
                      </span>
                      <span className={`text-sm font-bold ${e.type === 'bonus' ? 'text-emerald-600' : 'text-red-600'}`}>
                        {e.type === 'bonus' ? '+' : '-'}{Math.round(e.amount).toLocaleString()} ج
                      </span>
                      {e.reason ? <span className="text-xs text-muted-foreground truncate">• {e.reason}</span> : null}
                    </div>
                    {/* بدون h-7 w-7: كان 28px جنب سطر سلفة/جزاء، أقل من حد الـ 44px
                        الآمن للمس — والدوسة الغلط هنا بتمسح بند مرتّب. */}
                    {!isReadOnly && (
                      <Button variant="ghost" size="icon" className="shrink-0 text-red-500 hover:text-red-700" onClick={() => handleDeleteEntry(e.id)} title="حذف">
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                ))
            )}
          </div>

          {/* إجمالي صافي البنود */}
          {(() => {
            const net = computeEntriesNet(entriesByUser[managingEntries?.userId || ''] || []);
            return net !== 0 ? (
              <div className={`text-sm font-semibold ${net >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                صافي البنود: {net >= 0 ? '+' : '-'}{Math.abs(Math.round(net)).toLocaleString()} ج
              </div>
            ) : null;
          })()}

          {/* إضافة بند جديد */}
          {!isReadOnly && (
            <div className="border-t pt-3 space-y-3">
              <div className="flex items-center gap-2">
                <Button type="button" variant={entryType === 'advance' ? 'default' : 'outline'} size="sm" onClick={() => setEntryType('advance')} className="flex-1">سلفة</Button>
                <Button type="button" variant={entryType === 'penalty' ? 'default' : 'outline'} size="sm" onClick={() => setEntryType('penalty')} className="flex-1">جزاء</Button>
                <Button type="button" variant={entryType === 'bonus' ? 'default' : 'outline'} size="sm" onClick={() => setEntryType('bonus')} className="flex-1">مكافأة</Button>
              </div>
              <div className="flex items-center gap-2">
                <Input type="number" min="0" step="50" placeholder="المبلغ (جنيه)" value={entryAmount} onChange={(e) => setEntryAmount(e.target.value)} className="flex-1" />
                <span className="text-lg font-bold">ج</span>
              </div>
              <Input type="text" placeholder="السبب (اختياري)" value={entryReason} onChange={(e) => setEntryReason(e.target.value)} />
              <Button onClick={handleSaveEntry} disabled={savingEntry} className="w-full gap-1">
                <Plus className="h-4 w-4" />
                {savingEntry ? 'جاري الإضافة...' : 'إضافة'}
              </Button>
            </div>
          )}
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
