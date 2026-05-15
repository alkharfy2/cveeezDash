'use client';

import React, { useState, useMemo, useEffect } from 'react';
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
import { collection, query, where, doc, setDoc, getDoc, updateDoc, Timestamp } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import type { Task, User as UserType, MonthlySalary, UserPayout, ManagerPayout } from '@/lib/types';
import {
  Calculator,
  DollarSign,
  Users,
  Save,
  TrendingUp,
  AlertCircle,
  Settings2,
  Percent,
  RotateCcw,
  Crown,
} from 'lucide-react';
import { toDate } from '@/lib/date-utils';
import { useToast } from '@/hooks/use-toast';
import { PaymentRemindersPanel } from '@/components/payments/PaymentRemindersPanel';

const DailyProfitsContent = dynamic(
  () => import('@/app/dashboard/daily-profits/page'),
  { loading: () => <div className="flex items-center justify-center py-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" /></div> }
);

// النسب الافتراضية
const DEFAULT_DESIGNER_PERCENTAGE = 25;
const DEFAULT_MODERATOR_PERCENTAGE = 15;
const DEFAULT_DESIGNER_MANAGER_PERCENTAGE = 10;
const DEFAULT_MODERATOR_MANAGER_PERCENTAGE = 10;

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
  const [saving, setSaving] = useState(false);
  const [loadingSalaryData, setLoadingSalaryData] = useState(false);
  
  // حالة تعديل النسبة المخصصة
  const [editingPercentage, setEditingPercentage] = useState<{
    userId: string;
    userName: string;
    currentPercentage: number;
    defaultPercentage: number;
    role: 'designer' | 'moderator' | 'designer_manager' | 'moderator_manager';
  } | null>(null);
  const [newPercentage, setNewPercentage] = useState<string>('');
  const [savingPercentage, setSavingPercentage] = useState(false);

  // التحقق من الصلاحيات - المدير فقط
  const hasAccess = user?.role === 'admin';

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
    return query(collection(firestore, 'users'));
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

  // حساب تكلفة الخدمة الواحدة = إجمالي الإيرادات / عدد الخدمات
  const costPerService = useMemo(() => {
    if (totalServices === 0 || totalMonthRevenue === 0) return 0;
    return totalMonthRevenue / totalServices;
  }, [totalMonthRevenue, totalServices]);

  // حساب تكلفة الإعلان الكلية
  const totalAdCost = useMemo(() => {
    return parseFloat(advertisingCost) || 0;
  }, [advertisingCost]);

  // حساب صافي الإيرادات الكلي = إجمالي الإيرادات - تكلفة الإعلانات
  const totalNetRevenue = useMemo(() => {
    return Math.max(0, totalMonthRevenue - totalAdCost);
  }, [totalMonthRevenue, totalAdCost]);

  // ✅ تكلفة الإعلان للمهمة الواحدة = تكلفة الإعلان الكلية / عدد المهام
  const adCostPerTask = useMemo(() => {
    if (totalTasks === 0) return 0;
    return totalAdCost / totalTasks;
  }, [totalAdCost, totalTasks]);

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

      // ✅ تكلفة الإعلان للمصمم = عدد مهامه × تكلفة الإعلان للمهمة الواحدة
      const adCost = tasksCount * adCostPerTask;

      // ✅ صافي ربح المصمم = إيراداته - نصيبه من تكلفة الإعلان
      const netProfit = Math.max(0, totalRevenue - adCost);

      // استخدام النسبة المخصصة إذا وجدت، وإلا استخدام النسبة الافتراضية (30%)
      const percentage = designer.customPercentage ?? DEFAULT_DESIGNER_PERCENTAGE;
      const isCustomPercentage = designer.customPercentage !== undefined && designer.customPercentage !== null;
      
      // ✅ الراتب = صافي الربح × النسبة (30%)
      const salary = netProfit * (percentage / 100);

      const payout: UserPayout = {
        userId: designer.uid,
        userName: designer.name,
        servicesCount,
        totalRevenue,
        advertisingCost: adCost,
        netProfit,
        salary,
        percentage,
        defaultPercentage: DEFAULT_DESIGNER_PERCENTAGE,
        isCustomPercentage,
      };

      return payout;
    }).sort((a, b) => b.salary - a.salary);
  }, [users, filteredTasks, adCostPerTask]);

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

      // ✅ تكلفة الإعلان للمودريتور = عدد مهامه × تكلفة الإعلان للمهمة الواحدة
      const adCost = tasksCount * adCostPerTask;

      // ✅ صافي ربح المودريتور = إيراداته - نصيبه من تكلفة الإعلان
      const netProfit = Math.max(0, totalRevenue - adCost);

      // استخدام النسبة المخصصة إذا وجدت، وإلا استخدام النسبة الافتراضية (20%)
      const percentage = moderator.customPercentage ?? DEFAULT_MODERATOR_PERCENTAGE;
      const isCustomPercentage = moderator.customPercentage !== undefined && moderator.customPercentage !== null;
      
      // ✅ الراتب = صافي الربح × النسبة (20%)
      const salary = netProfit * (percentage / 100);

      const payout: UserPayout = {
        userId: moderator.uid,
        userName: moderator.name,
        servicesCount,
        totalRevenue,
        advertisingCost: adCost,
        netProfit,
        salary,
        percentage,
        defaultPercentage: DEFAULT_MODERATOR_PERCENTAGE,
        isCustomPercentage,
      };

      return payout;
    }).sort((a, b) => b.salary - a.salary);
  }, [users, filteredTasks, adCostPerTask]);

  // حساب إجمالي رواتب المصممين (لحساب راتب مدير المصممين)
  const totalDesignerSalaries = useMemo(() => {
    return designerPayouts.reduce((sum, p) => sum + p.salary, 0);
  }, [designerPayouts]);

  // حساب إجمالي رواتب المودريتورات (لحساب راتب مدير المودريتور)
  const totalModeratorSalaries = useMemo(() => {
    return moderatorPayouts.reduce((sum, p) => sum + p.salary, 0);
  }, [moderatorPayouts]);

  // حساب رواتب المديرين (مدير المصممين + مدير المودريتور)
  const managerPayouts = useMemo(() => {
    if (!users) return [];

    const teamLeaders = users.filter(u => u.role === 'designer_manager' || u.role === 'moderator_manager');

    return teamLeaders.map(manager => {
      const isDesignerManager = manager.role === 'designer_manager';
      const teamTotalSalaries = isDesignerManager ? totalDesignerSalaries : totalModeratorSalaries;
      const defaultPercentage = isDesignerManager ? DEFAULT_DESIGNER_MANAGER_PERCENTAGE : DEFAULT_MODERATOR_MANAGER_PERCENTAGE;
      const percentage = manager.customPercentage ?? defaultPercentage;
      const isCustomPercentage = manager.customPercentage !== undefined && manager.customPercentage !== null;
      const salary = teamTotalSalaries * (percentage / 100);
      const teamMembersCount = isDesignerManager 
        ? designerPayouts.length 
        : moderatorPayouts.length;

      const payout: ManagerPayout = {
        userId: manager.uid,
        userName: manager.name,
        managerType: manager.role as 'designer_manager' | 'moderator_manager',
        teamTotalNetProfit: teamTotalSalaries,
        salary,
        percentage,
        defaultPercentage,
        isCustomPercentage,
        teamMembersCount,
      };

      return payout;
    }).sort((a, b) => b.salary - a.salary);
  }, [users, totalDesignerSalaries, totalModeratorSalaries, designerPayouts.length, moderatorPayouts.length]);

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
          setAdvertisingCost(data.advertisingCost.toString());
        } else {
          setAdvertisingCost('');
        }
      } catch (error) {
        console.error('Error loading salary data:', error);
      } finally {
        setLoadingSalaryData(false);
      }
    };

    loadSalaryData();
  }, [firestore, hasAccess, selectedYear, selectedMonth]);

  // حفظ البيانات
  const handleSave = async () => {
    if (!firestore || !user) return;

    const adCost = parseFloat(advertisingCost);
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

      // تحويل المصفوفات إلى كائنات
      const designerPayoutsObj: { [key: string]: UserPayout } = {};
      designerPayouts.forEach(payout => {
        designerPayoutsObj[payout.userId] = payout;
      });

      const moderatorPayoutsObj: { [key: string]: UserPayout } = {};
      moderatorPayouts.forEach(payout => {
        moderatorPayoutsObj[payout.userId] = payout;
      });

      // تحويل رواتب المديرين
      const managerPayoutsObj: { [key: string]: ManagerPayout } = {};
      managerPayouts.forEach(payout => {
        managerPayoutsObj[payout.userId] = payout;
      });

      const salaryData: MonthlySalary = {
        id: salaryId,
        year: selectedYear,
        month: selectedMonth,
        advertisingCost: adCost,
        totalServices,
        costPerService,
        designerPayouts: designerPayoutsObj,
        moderatorPayouts: moderatorPayoutsObj,
        managerPayouts: managerPayoutsObj,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
        createdBy: user.uid,
      };

      const salaryRef = doc(firestore, 'salaries', salaryId);
      await setDoc(salaryRef, salaryData);

      // حفظ الراتب أيضاً في document كل مستخدم (احتياطي)
      const updatePromises: Promise<void>[] = [];
      
      // حفظ رواتب المصممين
      designerPayouts.forEach(payout => {
        const userRef = doc(firestore, 'users', payout.userId);
        updatePromises.push(
          updateDoc(userRef, {
            [`salaries.${salaryId}`]: {
              salary: payout.salary,
              netProfit: payout.netProfit,
              totalRevenue: payout.totalRevenue,
              advertisingCost: payout.advertisingCost,
              percentage: payout.percentage,
              updatedAt: Timestamp.now(),
            }
          })
        );
      });
      
      // حفظ رواتب المودريتورات
      moderatorPayouts.forEach(payout => {
        const userRef = doc(firestore, 'users', payout.userId);
        updatePromises.push(
          updateDoc(userRef, {
            [`salaries.${salaryId}`]: {
              salary: payout.salary,
              netProfit: payout.netProfit,
              totalRevenue: payout.totalRevenue,
              advertisingCost: payout.advertisingCost,
              percentage: payout.percentage,
              updatedAt: Timestamp.now(),
            }
          })
        );
      });

      // حفظ رواتب المديرين
      managerPayouts.forEach(payout => {
        const userRef = doc(firestore, 'users', payout.userId);
        updatePromises.push(
          updateDoc(userRef, {
            [`salaries.${salaryId}`]: {
              salary: payout.salary,
              teamTotalNetProfit: payout.teamTotalNetProfit,
              managerType: payout.managerType,
              percentage: payout.percentage,
              updatedAt: Timestamp.now(),
            }
          })
        );
      });
      
      await Promise.all(updatePromises);

      toast({
        title: 'تم الحفظ',
        description: 'تم حفظ بيانات الرواتب بنجاح',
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

  // حفظ النسبة المخصصة للمستخدم
  const handleSavePercentage = async () => {
    if (!firestore || !editingPercentage) return;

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
    if (!firestore || !editingPercentage) return;

    setSavingPercentage(true);
    try {
      const userRef = doc(firestore, 'users', editingPercentage.userId);
      await updateDoc(userRef, {
        customPercentage: null,
      });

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

  if (userLoading || tasksLoading || usersLoading || loadingSalaryData) {
    return <PageSkeleton />;
  }

  if (!user || !hasAccess) {
    return <PageSkeleton />;
  }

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

  const totalManagerSalaries = managerPayouts.reduce((sum, p) => sum + p.salary, 0);
  const totalSalaries = totalDesignerSalaries + totalModeratorSalaries + totalManagerSalaries;

  // حساب صافي الإيرادات = إجمالي الإيرادات - تكلفة الإعلانات
  const adCost = parseFloat(advertisingCost) || 0;
  const netRevenue = totalMonthRevenue - adCost;

  // حساب المهام بدون مصمم أو مودريتور
  const tasksWithoutDesigner = filteredTasks.filter(t => !t.designerId).length;
  const tasksWithoutModerator = filteredTasks.filter(t => !t.moderatorId).length;
  const revenueWithoutDesigner = filteredTasks.filter(t => !t.designerId).reduce((sum, t) => sum + (t.financialPaid || 0), 0);
  const revenueWithoutModerator = filteredTasks.filter(t => !t.moderatorId).reduce((sum, t) => sum + (t.financialPaid || 0), 0);

  // النسبة المئوية للرواتب من صافي الإيرادات (يجب أن تكون 60%: 25% مصممين + 15% مودريتورات + 10% مدير مصممين + 10% مدير مودريتور)
  const salaryPercentage = netRevenue > 0 ? (totalSalaries / netRevenue) * 100 : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl sm:text-3xl font-headline font-bold">الحسابات والرواتب</h1>
        <p className="text-muted-foreground">إدارة رواتب الموظفين وتكاليف الإعلانات والمدفوعات المتأخرة</p>
      </div>

      {/* لوحة تذكيرات الدفع */}
      <PaymentRemindersPanel />

      {/* الفلاتر وتكلفة الإعلان */}
      <Card>
        <CardHeader>
          <CardTitle>إعدادات الشهر</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
            {/* اختيار السنة */}
            <div>
              <Label>السنة</Label>
              <Select
                value={selectedYear.toString()}
                onValueChange={(v) => setSelectedYear(parseInt(v))}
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
                onValueChange={(v) => setSelectedMonth(parseInt(v))}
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
              <Input
                type="number"
                placeholder="50000"
                value={advertisingCost}
                onChange={(e) => setAdvertisingCost(e.target.value)}
                min="0"
                step="100"
              />
            </div>

            {/* زر الحفظ */}
            <div className="flex items-end">
              <Button onClick={handleSave} disabled={saving} className="w-full">
                <Save className="h-4 w-4 mr-2" />
                {saving ? 'جاري الحفظ...' : 'حفظ'}
              </Button>
            </div>
          </div>

          {/* معلومات إضافية */}
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 sm:gap-3 mt-4 pt-4 border-t">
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
              <DollarSign className="h-4 w-4 sm:h-5 sm:w-5 text-green-700" />
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">صافي الإيرادات</p>
                <p className="text-base sm:text-lg font-bold text-green-700">
                  {Math.round(netRevenue).toLocaleString()} جنيه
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
              <div className={`h-4 w-4 sm:h-5 sm:w-5 rounded-full ${
                Math.abs(salaryPercentage - 60) < 1 ? 'bg-green-600' : 'bg-orange-600'
              }`} />
              <div>
                <p className="text-xs sm:text-sm text-muted-foreground">نسبة الرواتب</p>
                <p className={`text-base sm:text-lg font-bold ${
                  Math.abs(salaryPercentage - 60) < 1 ? 'text-green-600' : 'text-orange-600'
                }`}>
                  {salaryPercentage.toFixed(1)}%
                </p>
              </div>
            </div>
          </div>

          {/* تحذير إذا لم يتم إدخال تكلفة الإعلان */}
          {!advertisingCost && (
            <div className="flex items-center gap-2 mt-4 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
              <AlertCircle className="h-5 w-5 text-yellow-600" />
              <p className="text-sm text-yellow-800">
                الرجاء إدخال تكلفة الإعلان لحساب الرواتب بدقة
              </p>
            </div>
          )}

          {/* تحذير إذا كانت نسبة الرواتب ليست 60% */}
          {netRevenue > 0 && Math.abs(salaryPercentage - 60) > 1 && (
            <div className="flex items-center gap-2 mt-4 p-3 bg-orange-50 border border-orange-200 rounded-lg">
              <AlertCircle className="h-5 w-5 text-orange-600 flex-shrink-0" />
              <div className="flex-1">
                <p className="text-sm font-semibold text-orange-800">
                  تنبيه: نسبة الرواتب {salaryPercentage.toFixed(1)}% من صافي الإيرادات
                </p>
                <p className="text-xs text-orange-700 mt-1">
                  المفروض تكون 60% بالضبط (25% مصممين + 15% مودريتورات + 10% مدير مصممين + 10% مدير مودريتور)
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2 text-xs text-orange-700">
                  <div>
                    <p>• إجمالي الإيرادات: {Math.round(totalMonthRevenue).toLocaleString()} جنيه</p>
                    <p>• تكلفة الإعلانات: {Math.round(adCost).toLocaleString()} جنيه</p>
                    <p>• صافي الإيرادات: {Math.round(netRevenue).toLocaleString()} جنيه</p>
                    <p>• الرواتب المتوقعة (60%): {Math.round(netRevenue * 0.6).toLocaleString()} جنيه</p>
                    <p>• الرواتب الفعلية: {Math.round(totalSalaries).toLocaleString()} جنيه</p>
                    <p className="font-bold">• الفرق: {Math.round(Math.abs(netRevenue * 0.6 - totalSalaries)).toLocaleString()} جنيه</p>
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
      <Tabs defaultValue="designers" className="space-y-4">
        <TabsList className="grid w-full grid-cols-2 sm:grid-cols-4">
          <TabsTrigger value="designers">
            المصممين ({designerPayouts.length})
          </TabsTrigger>
          <TabsTrigger value="moderators">
            المودريتورات ({moderatorPayouts.length})
          </TabsTrigger>
          <TabsTrigger value="managers">
            المديرين ({managerPayouts.length})
          </TabsTrigger>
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
              {designerPayouts.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Users className="h-12 w-12 mx-auto mb-4 opacity-50" />
                  <p>لا توجد بيانات للمصممين في هذا الشهر</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {designerPayouts.map((payout) => (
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
                          <div className="text-right">
                            <p className="text-2xl font-bold text-green-600">
                              {Math.round(payout.salary).toLocaleString()} جنيه
                            </p>
                            <p className="text-xs text-muted-foreground">
                              الراتب ({payout.percentage}%)
                              {payout.isCustomPercentage && payout.percentage !== DEFAULT_DESIGNER_PERCENTAGE && (
                                <span className="text-orange-600"> ← {DEFAULT_DESIGNER_PERCENTAGE}%</span>
                              )}
                            </p>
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
              {moderatorPayouts.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Users className="h-12 w-12 mx-auto mb-4 opacity-50" />
                  <p>لا توجد بيانات للمودريتورات في هذا الشهر</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {moderatorPayouts.map((payout) => (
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
                          <div className="text-right">
                            <p className="text-2xl font-bold text-green-600">
                              {Math.round(payout.salary).toLocaleString()} جنيه
                            </p>
                            <p className="text-xs text-muted-foreground">
                              الراتب ({payout.percentage}%)
                              {payout.isCustomPercentage && payout.percentage !== DEFAULT_MODERATOR_PERCENTAGE && (
                                <span className="text-orange-600"> ← {DEFAULT_MODERATOR_PERCENTAGE}%</span>
                              )}
                            </p>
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

        {/* تاب المديرين */}
        <TabsContent value="managers">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2">
                  <Crown className="h-5 w-5 text-amber-600" />
                  رواتب المديرين
                </CardTitle>
                <div className="text-sm text-muted-foreground">
                  إجمالي: <span className="font-bold text-foreground">
                    {Math.round(totalManagerSalaries).toLocaleString()} جنيه
                  </span>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {managerPayouts.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Crown className="h-12 w-12 mx-auto mb-4 opacity-50" />
                  <p>لا يوجد مديرين معينين</p>
                  <p className="text-xs mt-2">يجب إضافة مستخدم بدور "مدير المصممين" أو "مدير المودريتور" من صفحة المستخدمين</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {managerPayouts.map((payout) => (
                    <div key={payout.userId} className="border rounded-lg p-4 hover:shadow-md transition-shadow">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                        <div className="flex items-center gap-3">
                          <div className={`w-10 h-10 rounded-full flex items-center justify-center text-white font-bold shrink-0 ${
                            payout.managerType === 'designer_manager' 
                              ? 'bg-gradient-to-br from-indigo-500 to-purple-600' 
                              : 'bg-gradient-to-br from-amber-500 to-orange-600'
                          }`}>
                            {payout.userName?.charAt(0) || 'M'}
                          </div>
                          <div>
                            <p className="font-bold">{payout.userName}</p>
                            <div className="flex items-center gap-1">
                              <p className="text-xs text-muted-foreground">
                                {payout.managerType === 'designer_manager' ? 'مدير المصممين' : 'مدير المودريتور'}
                              </p>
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
                            onClick={() => {
                              setEditingPercentage({
                                userId: payout.userId,
                                userName: payout.userName,
                                currentPercentage: payout.percentage,
                                defaultPercentage: payout.defaultPercentage,
                                role: payout.managerType,
                              });
                              setNewPercentage(payout.percentage.toString());
                            }}
                            className="text-muted-foreground hover:text-foreground"
                          >
                            <Settings2 className="h-4 w-4" />
                          </Button>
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
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs sm:text-sm">
                        <div className="bg-blue-50 p-2 rounded text-center">
                          <p className="font-bold text-blue-700">{payout.teamMembersCount}</p>
                          <p className="text-xs text-muted-foreground">عدد أعضاء الفريق</p>
                        </div>
                        <div className="bg-purple-50 p-2 rounded text-center">
                          <p className="font-bold text-purple-700">
                            {Math.round(payout.teamTotalNetProfit).toLocaleString()}
                          </p>
                          <p className="text-xs text-muted-foreground">إجمالي رواتب الفريق</p>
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
                الدور: {editingPercentage?.role === 'designer' ? 'مصمم' : editingPercentage?.role === 'moderator' ? 'مودريتور' : editingPercentage?.role === 'designer_manager' ? 'مدير المصممين' : 'مدير المودريتور'} | 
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
    </div>
  );
}
