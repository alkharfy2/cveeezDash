'use client';

import React, { useState, useMemo, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, orderBy, where, Timestamp, QueryConstraint } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import { Calendar as DayCalendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Search,
  MessageSquare,
  CheckCircle,
  XCircle,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Phone,
  DollarSign,
  Calendar,
  Clock,
  TrendingUp,
  Filter,
  Download,
  Eye,
  Copy,
  Trash2,
  Edit,
  AlertTriangle,
  Megaphone,
} from 'lucide-react';
import type { SmsPayment } from '@/lib/types';
import { cn } from '@/lib/utils';
import { getAdSpendByDateRange, isFacebookAPIConfigured } from '@/lib/facebook-ads-service';
import { useToast } from '@/hooks/use-toast';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { doc, updateDoc } from 'firebase/firestore';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

// الثوابت
const ITEMS_PER_PAGE = 20;

// دالة لتنسيق التاريخ
const formatDate = (date: any) => {
  if (!date) return 'غير محدد';
  const d = date.toDate ? date.toDate() : new Date(date);
  return d.toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

// دالة لتنسيق الوقت النسبي
const formatRelativeTime = (date: any) => {
  if (!date) return '';
  const d = date.toDate ? date.toDate() : new Date(date);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMins = Math.floor(diffMs / (1000 * 60));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffMins < 1) return 'الآن';
  if (diffMins < 60) return `منذ ${diffMins} دقيقة`;
  if (diffHours < 24) return `منذ ${diffHours} ساعة`;
  if (diffDays < 7) return `منذ ${diffDays} يوم`;
  
  return formatDate(date);
};

// دالة لتنسيق المبلغ
const formatCurrency = (amount: number | null, currency: string = 'EGP') => {
  if (amount === null) return 'غير محدد';
  return new Intl.NumberFormat('ar-EG', {
    style: 'currency',
    currency: currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
};

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-96" />
    </div>
  );
}

export default function SmsPaymentsPage() {
  const { user, loading: userLoading } = useUser();
  const db = useFirestore();
  const { toast } = useToast();
  
  // States
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState<string>('all');
  const [specificDay, setSpecificDay] = useState<Date | undefined>(undefined);
  const [matchFilter, setMatchFilter] = useState<string>('all');
  const [walletFilter, setWalletFilter] = useState<string>('all');
  const [currentPage, setCurrentPage] = useState(1);
  // أي تغيير في الفلاتر يرجّع لأول صفحة: وإنت على صفحة 5 وفلترت لـ10 نتايج كانت
  // الشريحة المعروضة فاضية والباجينيشن بيختفي — جدول فاضي من غير طريق رجوع.
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, dateFilter, specificDay, matchFilter, walletFilter]);
  const [selectedPayment, setSelectedPayment] = useState<SmsPayment | null>(null);
  const [showDetailDialog, setShowDetailDialog] = useState(false);
  
  // States للحذف والتعديل
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [paymentToDelete, setPaymentToDelete] = useState<SmsPayment | null>(null);
  const [paymentToEdit, setPaymentToEdit] = useState<SmsPayment | null>(null);
  const [editNotes, setEditNotes] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [isEditing, setIsEditing] = useState(false);

  // التحقق من صلاحية الأدمن والمودريتور
  const isAdmin = user?.role === 'admin';
  const isModerator = user?.role === 'moderator';
  const canAccess = isAdmin || isModerator;

  // حساب نطاق التاريخ [start, end) حسب الفلتر — يدعم النهارده/امبارح/اول امبارح + يوم محدد
  const getDateRange = (): { start: Date | null; end: Date | null } => {
    const now = new Date();
    const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
    const today = startOfDay(now);
    switch (dateFilter) {
      case 'today':
        return { start: today, end: null };
      case 'yesterday':
        return { start: addDays(today, -1), end: today };
      case 'dayBefore':
        return { start: addDays(today, -2), end: addDays(today, -1) };
      case 'week':
        // 7 calendar days incl. today. Was a rolling 7×24h window, which the ad-spend card
        // (day-granular Meta API) turned into 8 calendar days — ads and payments disagreed.
        return { start: addDays(today, -6), end: null };
      case 'month':
        return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: null };
      case 'specific':
        if (specificDay) {
          const s = startOfDay(specificDay);
          return { start: s, end: addDays(s, 1) };
        }
        return { start: null, end: null };
      default:
        return { start: null, end: null };
    }
  };

  // جلب رسائل المدفوعات
  const paymentsQuery = useMemo(() => {
    if (!db || !canAccess) return null;

    const { start, end } = getDateRange();
    const constraints: QueryConstraint[] = [];
    if (start) constraints.push(where('receivedAt', '>=', Timestamp.fromDate(start)));
    if (end) constraints.push(where('receivedAt', '<', Timestamp.fromDate(end)));
    constraints.push(orderBy('receivedAt', 'desc'));

    return query(collection(db, 'sms_payments'), ...constraints);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, canAccess, dateFilter, specificDay]);

  const { data: allPayments, loading: paymentsLoading } = useCollection<SmsPayment>(paymentsQuery);

  // ملخّصات النوافذ الثابتة (اليوم/آخر 3 أيام/الأسبوع/الشهر) — استعلام واحد مستقل عن
  // فلتر الفترة يغطّي أوسع نافذة، ونشتق منه كل المجاميع كلاينت-سايد (أقل قراءات).
  const summaryQuery = useMemo(() => {
    if (!db || !canAccess) return null;
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const lower = monthStart < weekStart ? monthStart : weekStart;
    return query(
      collection(db, 'sms_payments'),
      where('receivedAt', '>=', Timestamp.fromDate(lower)),
      orderBy('receivedAt', 'desc'),
    );
  }, [db, canAccess]);

  const { data: summaryPayments } = useCollection<SmsPayment>(summaryQuery);

  const windowStats = useMemo(() => {
    const list = summaryPayments || [];
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const start3 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2).getTime();
    const startWeek = now.getTime() - 7 * 24 * 60 * 60 * 1000;
    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const acc = {
      today: { messages: 0, amount: 0 },
      last3: { messages: 0, amount: 0 },
      week: { messages: 0, amount: 0 },
      month: { messages: 0, amount: 0 },
    };
    for (const p of list) {
      if ((p as { voided?: boolean }).voided) continue; // ملغية: محفوظة كدليل بس مابتتحسبش
      const t = p.receivedAt?.toDate?.()?.getTime();
      if (t == null) continue;
      const amt = p.extractedAmount || 0;
      if (t >= startMonth) { acc.month.messages++; acc.month.amount += amt; }
      if (t >= startWeek) { acc.week.messages++; acc.week.amount += amt; }
      if (t >= start3) { acc.last3.messages++; acc.last3.amount += amt; }
      if (t >= startToday) { acc.today.messages++; acc.today.amount += amt; }
    }
    return acc;
  }, [summaryPayments]);

  // مصاريف إعلانات فيسبوك للفترة المحددة — تتغيّر مع الفلتر (اليوم/3 أيام/أسبوع/شهر/يوم محدد)
  const [adSpend, setAdSpend] = useState<number | null>(null);
  const [adSpendLoading, setAdSpendLoading] = useState(false);

  const periodLabel = useMemo(() => {
    switch (dateFilter) {
      case 'today': return 'النهارده';
      case 'yesterday': return 'امبارح';
      case 'dayBefore': return 'اول امبارح';
      case 'week': return 'آخر أسبوع';
      case 'month': return 'هذا الشهر';
      case 'specific': return specificDay ? specificDay.toLocaleDateString('ar-EG') : 'يوم محدد';
      default: return 'هذا الشهر';
    }
  }, [dateFilter, specificDay]);

  useEffect(() => {
    if (!canAccess || !isFacebookAPIConfigured()) { setAdSpend(null); return; }
    const { start, end } = getDateRange();
    const now = new Date();
    const ymd = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    // «كل الوقت» (بدون start) → نعرض مصاريف الشهر الحالي كافتراضي معقول.
    const since = start ?? new Date(now.getFullYear(), now.getMonth(), 1);
    const until = end ? new Date(end.getTime() - 1) : now; // end حصري (بداية اليوم التالي)
    let cancelled = false;
    setAdSpendLoading(true);
    getAdSpendByDateRange(ymd(since), ymd(until))
      // ×1.18: كل الصفحات الشقيقة (المحاسبة/الأرباح اليومية/التقارير) بتعرض الإعلان شامل
      // الضريبة — الكارت هنا كان الوحيد بالرقم الخام، ففيه فجوة 18% عن نفس الشهر جنبهم.
      .then((res) => { if (!cancelled) setAdSpend(res?.spend != null ? res.spend * 1.18 : null); })
      .catch(() => { if (!cancelled) setAdSpend(null); })
      .finally(() => { if (!cancelled) setAdSpendLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAccess, dateFilter, specificDay]);

  // فلترة البيانات
  const filteredPayments = useMemo(() => {
    if (!allPayments) return [];
    
    return allPayments.filter(payment => {
      // الرسايل الملغية بتفضل في قاعدة البيانات كدليل (مفيش مسح) بس مابتظهرش.
      if ((payment as { voided?: boolean }).voided) return false;
      // فلتر البحث
      if (searchQuery) {
        const search = searchQuery.toLowerCase();
        const matchesSearch = 
          payment.message?.toLowerCase().includes(search) ||
          payment.sender?.toLowerCase().includes(search) ||
          payment.senderName?.toLowerCase().includes(search) ||
          payment.matchedClientName?.toLowerCase().includes(search) ||
          payment.extractedAmount?.toString().includes(search);
        if (!matchesSearch) return false;
      }

      // فلتر المطابقة
      if (matchFilter === 'matched' && !payment.isMatched) return false;
      if (matchFilter === 'unmatched' && payment.isMatched) return false;

      // فلتر المحفظة
      if (walletFilter !== 'all') {
        if (walletFilter === 'unknown' && payment.receiverNumber) return false;
        if (walletFilter !== 'unknown' && payment.receiverNumber !== walletFilter) return false;
      }

      return true;
    });
  }, [allPayments, searchQuery, matchFilter, walletFilter]);

  // إحصائيات الفترة المحددة (من القائمة المفلترة بالتاريخ)
  const stats = useMemo(() => {
    if (!allPayments) return null;

    let totalAmount = 0;
    let matchedCount = 0;
    for (const payment of allPayments) {
      if (payment.extractedAmount) totalAmount += payment.extractedAmount;
      if (payment.isMatched) matchedCount++;
    }
    const totalMessages = allPayments.length;

    return {
      totalMessages,
      totalAmount,
      matchedCount,
      unmatchedCount: totalMessages - matchedCount,
    };
  }, [allPayments]);

  // Pagination
  const totalPages = Math.ceil(filteredPayments.length / ITEMS_PER_PAGE);
  const paginatedPayments = filteredPayments.slice(
    (currentPage - 1) * ITEMS_PER_PAGE,
    currentPage * ITEMS_PER_PAGE
  );

  // نسخ نص الرسالة
  const copyMessage = (message: string) => {
    navigator.clipboard.writeText(message);
    toast({
      title: 'تم النسخ',
      description: 'تم نسخ نص الرسالة',
    });
  };

  // عرض تفاصيل الرسالة
  const viewDetails = (payment: SmsPayment) => {
    setSelectedPayment(payment);
    setShowDetailDialog(true);
  };

  // فتح نافذة الحذف
  const openDeleteDialog = (payment: SmsPayment) => {
    setPaymentToDelete(payment);
    setShowDeleteDialog(true);
  };

  // فتح نافذة التعديل
  const openEditDialog = (payment: SmsPayment) => {
    setPaymentToEdit(payment);
    setEditAmount(payment.extractedAmount?.toString() || '');
    setEditNotes(payment.notes || '');
    setShowEditDialog(true);
  };

  // «حذف» الرسالة = إلغاء (قاعدة المالك، أكتوبر 2026). رسالة البنك دليل مالي: بتفضل محفوظة
  // ومين ألغاها وإمتى، بس بتختفي من القايمة والمجاميع ومن المطابقة الأوتوماتيك.
  const handleDelete = async () => {
    if (!paymentToDelete || !db) return;

    setIsDeleting(true);
    try {
      await updateDoc(doc(db, 'sms_payments', paymentToDelete.id), {
        voided: true,
        voidedAt: Timestamp.now(),
        voidedBy: user?.uid ?? null,
        voidReason: 'deleted_from_sms_page',
      });
      toast({
        title: 'اتلغت الرسالة',
        description: 'اختفت من القايمة والمجاميع، ومحفوظة كدليل',
      });
      setShowDeleteDialog(false);
      setPaymentToDelete(null);
    } catch (error) {
      console.error('Error deleting payment:', error);
      toast({
        title: 'خطأ',
        description: 'فشل في إلغاء الرسالة',
        variant: 'destructive',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  // تعديل الرسالة
  const handleEdit = async () => {
    if (!paymentToEdit || !db) return;
    
    setIsEditing(true);
    try {
      const updateData: any = {
        notes: editNotes || null,
      };
      
      // تحديث المبلغ إذا تم تغييره
      const newAmount = parseFloat(editAmount);
      if (!isNaN(newAmount) && newAmount >= 0) {
        updateData.extractedAmount = newAmount;
      }
      
      await updateDoc(doc(db, 'sms_payments', paymentToEdit.id), updateData);
      toast({
        title: 'تم التحديث',
        description: 'تم تحديث الرسالة بنجاح',
      });
      setShowEditDialog(false);
      setPaymentToEdit(null);
    } catch (error) {
      console.error('Error updating payment:', error);
      toast({
        title: 'خطأ',
        description: 'فشل في تحديث الرسالة',
        variant: 'destructive',
      });
    } finally {
      setIsEditing(false);
    }
  };

  // التحقق من الصلاحيات
  if (userLoading) {
    return <PageSkeleton />;
  }

  if (!canAccess) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center">
        <XCircle className="w-16 h-16 text-red-500 mb-4" />
        <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mb-2">
          غير مصرح
        </h2>
        <p className="text-slate-600 dark:text-slate-400">
          هذه الصفحة متاحة للمديرين والمشرفين فقط
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <MessageSquare className="w-7 h-7 text-emerald-500" />
            رسائل المدفوعات
          </h1>
          <p className="text-slate-600 dark:text-slate-400 mt-1">
            رسائل SMS من البنوك والمحافظ + مدفوعات Kashier أونلاين
          </p>
        </div>
        <Button variant="outline" className="gap-2">
          <Download className="w-4 h-4" />
          تصدير
        </Button>
      </div>

      {/* Stats Cards */}
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {/* صف 1 — الفترة المحددة + مصاريف الإعلان + المطابقة */}
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-blue-100 dark:bg-blue-900/30">
                  <MessageSquare className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                </div>
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">رسائل الفترة</p>
                  <p className="text-xl font-bold text-slate-900 dark:text-white">{stats.totalMessages}</p>
                  <p className="text-[11px] text-slate-400">{periodLabel}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-emerald-100 dark:bg-emerald-900/30">
                  <DollarSign className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">إجمالي الفترة</p>
                  <p className="text-xl font-bold text-slate-900 dark:text-white">
                    {formatCurrency(stats.totalAmount)}
                  </p>
                  <p className="text-[11px] text-slate-400">{periodLabel}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-rose-100 dark:bg-rose-900/30">
                  <Megaphone className="w-5 h-5 text-rose-600 dark:text-rose-400" />
                </div>
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">مصاريف الإعلان</p>
                  <p className="text-xl font-bold text-slate-900 dark:text-white">
                    {adSpendLoading ? '…' : adSpend == null ? '—' : formatCurrency(adSpend)}
                  </p>
                  <p className="text-[11px] text-slate-400">{periodLabel}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-purple-100 dark:bg-purple-900/30">
                  <CheckCircle className="w-5 h-5 text-purple-600 dark:text-purple-400" />
                </div>
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">المطابقة</p>
                  <div className="flex items-center gap-2">
                    <span className="text-xl font-bold text-emerald-600">{stats.matchedCount}</span>
                    <span className="text-slate-400">/</span>
                    <span className="text-xl font-bold text-amber-600">{stats.unmatchedCount}</span>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* صف 2 — مجاميع نوافذ ثابتة (مستقلة عن الفلتر) */}
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-amber-100 dark:bg-amber-900/30">
                  <TrendingUp className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                </div>
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">النهارده</p>
                  <p className="text-xl font-bold text-slate-900 dark:text-white">{windowStats.today.messages} رسالة</p>
                  <p className="text-xs text-emerald-600">{formatCurrency(windowStats.today.amount)}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-indigo-100 dark:bg-indigo-900/30">
                  <Calendar className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                </div>
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">آخر 3 أيام</p>
                  <p className="text-xl font-bold text-slate-900 dark:text-white">{windowStats.last3.messages} رسالة</p>
                  <p className="text-xs text-emerald-600">{formatCurrency(windowStats.last3.amount)}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-cyan-100 dark:bg-cyan-900/30">
                  <Calendar className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />
                </div>
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">آخر أسبوع</p>
                  <p className="text-xl font-bold text-slate-900 dark:text-white">{windowStats.week.messages} رسالة</p>
                  <p className="text-xs text-emerald-600">{formatCurrency(windowStats.week.amount)}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-teal-100 dark:bg-teal-900/30">
                  <Calendar className="w-5 h-5 text-teal-600 dark:text-teal-400" />
                </div>
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">هذا الشهر</p>
                  <p className="text-xl font-bold text-slate-900 dark:text-white">{windowStats.month.messages} رسالة</p>
                  <p className="text-xs text-emerald-600">{formatCurrency(windowStats.month.amount)}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-col sm:flex-row gap-4">
            {/* Search */}
            <div className="relative flex-1">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <Input
                placeholder="بحث في الرسائل..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pr-10"
              />
            </div>

            {/* Date Filter */}
            <Select value={dateFilter} onValueChange={(v) => { setDateFilter(v); setCurrentPage(1); }}>
              <SelectTrigger className="w-full sm:w-[160px]">
                <Calendar className="w-4 h-4 ml-2" />
                <SelectValue placeholder="الفترة" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل الوقت</SelectItem>
                <SelectItem value="today">النهارده</SelectItem>
                <SelectItem value="yesterday">امبارح</SelectItem>
                <SelectItem value="dayBefore">اول امبارح</SelectItem>
                <SelectItem value="week">هذا الأسبوع</SelectItem>
                <SelectItem value="month">هذا الشهر</SelectItem>
                {specificDay && (
                  <SelectItem value="specific">{specificDay.toLocaleDateString('ar-EG')}</SelectItem>
                )}
              </SelectContent>
            </Select>

            {/* Specific-day picker */}
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className={cn(
                    'w-full sm:w-auto gap-2 justify-start',
                    dateFilter === 'specific' && 'border-emerald-500 text-emerald-600',
                  )}
                >
                  <Calendar className="w-4 h-4" />
                  {dateFilter === 'specific' && specificDay
                    ? specificDay.toLocaleDateString('ar-EG')
                    : 'يوم محدد'}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="end">
                <DayCalendar
                  mode="single"
                  selected={specificDay}
                  onSelect={(d) => {
                    if (d) {
                      setSpecificDay(d);
                      setDateFilter('specific');
                      setCurrentPage(1);
                    }
                  }}
                  disabled={(d) => d > new Date()}
                  initialFocus
                />
              </PopoverContent>
            </Popover>

            {/* Match Filter */}
            <Select value={matchFilter} onValueChange={setMatchFilter}>
              <SelectTrigger className="w-full sm:w-[160px]">
                <Filter className="w-4 h-4 ml-2" />
                <SelectValue placeholder="الحالة" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">الكل</SelectItem>
                <SelectItem value="matched">تم المطابقة</SelectItem>
                <SelectItem value="unmatched">لم تتم المطابقة</SelectItem>
              </SelectContent>
            </Select>

            {/* Wallet Filter */}
            <Select value={walletFilter} onValueChange={setWalletFilter}>
              <SelectTrigger className="w-full sm:w-[180px]">
                <Phone className="w-4 h-4 ml-2" />
                <SelectValue placeholder="المحفظة" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل المحافظ</SelectItem>
                <SelectItem value="01065236963">01065236963</SelectItem>
                <SelectItem value="01029010778">01029010778</SelectItem>
                <SelectItem value="unknown">غير محدد</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">
            الرسائل ({filteredPayments.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {paymentsLoading ? (
            <div className="space-y-4">
              {[1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-16" />
              ))}
            </div>
          ) : filteredPayments.length === 0 ? (
            <div className="text-center py-12">
              <MessageSquare className="w-12 h-12 text-slate-300 mx-auto mb-4" />
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-2">
                لا توجد رسائل
              </h3>
              <p className="text-slate-600 dark:text-slate-400">
                لم يتم استلام أي رسائل دفع بعد
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table className="min-w-[800px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-right">المرسل</TableHead>
                      <TableHead className="text-right">اسم المرسل</TableHead>
                      <TableHead className="text-right">الرسالة</TableHead>
                      <TableHead className="text-right">المبلغ</TableHead>
                      <TableHead className="text-right">المحفظة المستلمة</TableHead>
                      <TableHead className="text-right">الوقت</TableHead>
                      <TableHead className="text-right">الحالة</TableHead>
                      <TableHead className="text-center">الإجراءات</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paginatedPayments.map((payment) => (
                      <TableRow key={payment.id}>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Phone className="w-4 h-4 text-slate-400" />
                            <span className="font-medium text-slate-900 dark:text-white">
                              {payment.sender || 'غير معروف'}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className={cn(
                            "text-sm",
                            payment.senderName 
                              ? "text-slate-900 dark:text-white font-medium"
                              : "text-slate-400 italic"
                          )}>
                            {payment.senderName || '-'}
                          </span>
                        </TableCell>
                        <TableCell className="max-w-xs">
                          <p className="text-sm text-slate-600 dark:text-slate-400 truncate">
                            {payment.message}
                          </p>
                        </TableCell>
                        <TableCell>
                          <span className={cn(
                            "font-bold text-lg",
                            payment.extractedAmount 
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-slate-400"
                          )}>
                            {formatCurrency(payment.extractedAmount, payment.currency)}
                          </span>
                        </TableCell>
                        <TableCell>
                          {payment.receiverNumber ? (
                            <Badge 
                              className={cn(
                                "font-mono text-xs",
                                payment.receiverNumber === '01065236963' 
                                  ? "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400"
                                  : payment.receiverNumber === '01029010778'
                                  ? "bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400"
                                  : "bg-slate-100 text-slate-800 dark:bg-slate-900/30 dark:text-slate-400"
                              )}
                            >
                              {payment.receiverNumber}
                            </Badge>
                          ) : (
                            <span className="text-slate-400 text-sm">غير محدد</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1 text-slate-600 dark:text-slate-400">
                            <Clock className="w-4 h-4" />
                            <span className="text-sm">
                              {formatRelativeTime(payment.receivedAt)}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          {payment.isMatched ? (
                            <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400">
                              <CheckCircle className="w-3 h-3 ml-1" />
                              تم المطابقة
                            </Badge>
                          ) : (
                            <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400">
                              <RefreshCw className="w-3 h-3 ml-1" />
                              بانتظار المطابقة
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center justify-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => viewDetails(payment)}
                              title="عرض التفاصيل"
                            >
                              <Eye className="w-4 h-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => copyMessage(payment.message)}
                              title="نسخ الرسالة"
                            >
                              <Copy className="w-4 h-4" />
                            </Button>
                            {/* أزرار التعديل والحذف للمدير فقط */}
                            {isAdmin && (
                              <>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openEditDialog(payment)}
                                  title="تعديل"
                                  className="text-blue-600 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-900/20"
                                >
                                  <Edit className="w-4 h-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openDeleteDialog(payment)}
                                  title="حذف"
                                  className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </Button>
                              </>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex items-center justify-between mt-4 pt-4 border-t">
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    عرض {((currentPage - 1) * ITEMS_PER_PAGE) + 1} - {Math.min(currentPage * ITEMS_PER_PAGE, filteredPayments.length)} من {filteredPayments.length}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      disabled={currentPage === 1}
                    >
                      <ChevronRight className="w-4 h-4" />
                    </Button>
                    <span className="text-sm text-slate-600 dark:text-slate-400">
                      {currentPage} / {totalPages}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                      disabled={currentPage === totalPages}
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Detail Dialog */}
      <Dialog open={showDetailDialog} onOpenChange={setShowDetailDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-emerald-500" />
              تفاصيل الرسالة
            </DialogTitle>
          </DialogHeader>
          
          {selectedPayment && (
            <div className="space-y-4">
              {/* المرسل */}
              <div className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-900/50 rounded-lg">
                <Phone className="w-5 h-5 text-slate-400" />
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">المرسل</p>
                  <p className="font-semibold text-slate-900 dark:text-white">
                    {selectedPayment.sender || 'غير معروف'}
                  </p>
                </div>
              </div>

              {/* اسم المرسل */}
              {selectedPayment.senderName && (
                <div className="flex items-center gap-3 p-3 bg-orange-50 dark:bg-orange-900/20 rounded-lg">
                  <span className="text-lg">👤</span>
                  <div>
                    <p className="text-sm text-slate-600 dark:text-slate-400">اسم المرسل (من الرسالة)</p>
                    <p className="font-semibold text-orange-600 dark:text-orange-400">
                      {selectedPayment.senderName}
                    </p>
                  </div>
                </div>
              )}

              {/* المبلغ */}
              <div className="flex items-center gap-3 p-3 bg-emerald-50 dark:bg-emerald-900/20 rounded-lg">
                <DollarSign className="w-5 h-5 text-emerald-500" />
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">المبلغ المستخرج</p>
                  <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                    {formatCurrency(selectedPayment.extractedAmount, selectedPayment.currency)}
                  </p>
                </div>
              </div>

              {/* رقم المحفظة المستلمة */}
              <div className="flex items-center gap-3 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
                <Phone className="w-5 h-5 text-blue-500" />
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">المحفظة المستلمة</p>
                  {selectedPayment.receiverNumber ? (
                    <p className={cn(
                      "font-bold font-mono",
                      selectedPayment.receiverNumber === '01065236963' 
                        ? "text-blue-600 dark:text-blue-400"
                        : selectedPayment.receiverNumber === '01029010778'
                        ? "text-purple-600 dark:text-purple-400"
                        : "text-slate-900 dark:text-white"
                    )}>
                      {selectedPayment.receiverNumber}
                    </p>
                  ) : (
                    <p className="text-slate-400">غير محدد</p>
                  )}
                </div>
              </div>

              {/* نص الرسالة */}
              <div>
                <p className="text-sm text-slate-600 dark:text-slate-400 mb-2">نص الرسالة</p>
                <div className="p-3 bg-slate-100 dark:bg-slate-800 rounded-lg">
                  <p className="text-sm text-slate-900 dark:text-white whitespace-pre-wrap">
                    {selectedPayment.message}
                  </p>
                </div>
              </div>

              {/* الوقت */}
              <div className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-900/50 rounded-lg">
                <Clock className="w-5 h-5 text-slate-400" />
                <div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">وقت الاستلام</p>
                  <p className="font-semibold text-slate-900 dark:text-white">
                    {formatDate(selectedPayment.receivedAt)}
                  </p>
                </div>
              </div>

              {/* الحالة */}
              <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-900/50 rounded-lg">
                <span className="text-sm text-slate-600 dark:text-slate-400">حالة المطابقة</span>
                {selectedPayment.isMatched ? (
                  <Badge className="bg-emerald-100 text-emerald-800">
                    <CheckCircle className="w-3 h-3 ml-1" />
                    تم المطابقة
                  </Badge>
                ) : (
                  <Badge className="bg-amber-100 text-amber-800">
                    <RefreshCw className="w-3 h-3 ml-1" />
                    بانتظار المطابقة
                  </Badge>
                )}
              </div>

              {/* زر النسخ */}
              <Button
                variant="outline"
                className="w-full"
                onClick={() => copyMessage(selectedPayment.message)}
              >
                <Copy className="w-4 h-4 ml-2" />
                نسخ نص الرسالة
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="w-5 h-5" />
              تأكيد الحذف
            </DialogTitle>
            <DialogDescription>
              الرسالة هتختفي من القايمة والمجاميع ومن المطابقة الأوتوماتيك، بس هتفضل محفوظة كدليل (مفيش مسح).
            </DialogDescription>
          </DialogHeader>
          
          {paymentToDelete && (
            <div className="p-3 bg-slate-50 dark:bg-slate-900/50 rounded-lg">
              <p className="text-sm text-slate-600 dark:text-slate-400 mb-1">الرسالة:</p>
              <p className="text-sm font-medium text-slate-900 dark:text-white line-clamp-2">
                {paymentToDelete.message}
              </p>
              {paymentToDelete.extractedAmount && (
                <p className="text-sm text-emerald-600 mt-2">
                  المبلغ: {formatCurrency(paymentToDelete.extractedAmount, paymentToDelete.currency)}
                </p>
              )}
            </div>
          )}
          
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setShowDeleteDialog(false)}
              disabled={isDeleting}
            >
              إلغاء
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={isDeleting}
            >
              {isDeleting ? 'جاري الحذف...' : 'حذف'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Dialog */}
      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Edit className="w-5 h-5 text-blue-500" />
              تعديل الرسالة
            </DialogTitle>
          </DialogHeader>
          
          {paymentToEdit && (
            <div className="space-y-4">
              {/* نص الرسالة (للعرض فقط) */}
              <div>
                <Label className="text-sm text-slate-600 dark:text-slate-400">نص الرسالة</Label>
                <p className="text-sm p-2 bg-slate-50 dark:bg-slate-900/50 rounded mt-1 line-clamp-3">
                  {paymentToEdit.message}
                </p>
              </div>
              
              {/* تعديل المبلغ */}
              <div>
                <Label htmlFor="editAmount">المبلغ المستخرج</Label>
                <Input
                  id="editAmount"
                  type="number"
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                  placeholder="أدخل المبلغ"
                  className="mt-1"
                />
              </div>
              
              {/* الملاحظات */}
              <div>
                <Label htmlFor="editNotes">ملاحظات</Label>
                <Textarea
                  id="editNotes"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="أضف ملاحظات..."
                  className="mt-1"
                  rows={3}
                />
              </div>
            </div>
          )}
          
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setShowEditDialog(false)}
              disabled={isEditing}
            >
              إلغاء
            </Button>
            <Button
              onClick={handleEdit}
              disabled={isEditing}
            >
              {isEditing ? 'جاري الحفظ...' : 'حفظ التغييرات'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
