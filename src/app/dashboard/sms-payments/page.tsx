'use client';

import React, { useState, useMemo, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FilterBar } from '@/components/ds';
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
  return d.toLocaleDateString('ar-EG-u-nu-latn', {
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
  return new Intl.NumberFormat('ar-EG-u-nu-latn', {
    style: 'currency',
    currency: currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
};

function PageSkeleton() {
  return (
    <div className="space-y-6 text-start text-text min-w-0">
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
      case 'specific': return specificDay ? specificDay.toLocaleDateString('ar-EG-u-nu-latn') : 'يوم محدد';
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
        <XCircle className="w-16 h-16 text-danger mb-4" />
        <h2 className="text-xl sm:text-2xl font-bold text-text mb-2">
          غير مصرح
        </h2>
        <p className="text-text-muted">
          هذه الصفحة متاحة للمديرين والمشرفين فقط
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6 text-start text-text min-w-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-text flex items-center gap-2">
            <MessageSquare className="w-7 h-7 text-success" />
            رسائل المدفوعات
          </h1>
          <p className="text-text-muted mt-1">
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
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
          {/* صف 1 — الفترة المحددة + مصاريف الإعلان + المطابقة */}
          <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex flex-wrap items-center gap-3 [&>div]:min-w-0">
                <div className="p-2 rounded-xl bg-surface/80 border border-border shrink-0">
                  <MessageSquare className="w-5 h-5 text-info" />
                </div>
                <div>
                  <p className="text-sm text-text-muted">رسائل الفترة</p>
                  <p className="text-lg md:text-xl font-bold text-text tabular-nums break-words">{stats.totalMessages}</p>
                  <p className="text-[11px] text-text-muted">{periodLabel}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex flex-wrap items-center gap-3 [&>div]:min-w-0">
                <div className="p-2 rounded-xl bg-surface/80 border border-border shrink-0">
                  <DollarSign className="w-5 h-5 text-success" />
                </div>
                <div>
                  <p className="text-sm text-text-muted">إجمالي الفترة</p>
                  <p className="text-lg md:text-xl font-bold text-text tabular-nums break-words">
                    {formatCurrency(stats.totalAmount)}
                  </p>
                  <p className="text-[11px] text-text-muted">{periodLabel}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex flex-wrap items-center gap-3 [&>div]:min-w-0">
                <div className="p-2 rounded-xl bg-surface/80 border border-border shrink-0">
                  <Megaphone className="w-5 h-5 text-danger" />
                </div>
                <div>
                  <p className="text-sm text-text-muted">مصاريف الإعلان</p>
                  <p className="text-lg md:text-xl font-bold text-text tabular-nums break-words">
                    {adSpendLoading ? '…' : adSpend == null ? '—' : formatCurrency(adSpend)}
                  </p>
                  <p className="text-[11px] text-text-muted">{periodLabel}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex flex-wrap items-center gap-3 [&>div]:min-w-0">
                <div className="p-2 rounded-xl bg-surface/80 border border-border shrink-0">
                  <CheckCircle className="w-5 h-5 text-primary" />
                </div>
                <div>
                  <p className="text-sm text-text-muted">المطابقة</p>
                  <div className="flex items-center gap-2">
                    <span className="text-xl font-bold text-success">{stats.matchedCount}</span>
                    <span className="text-text-muted">/</span>
                    <span className="text-xl font-bold text-warning">{stats.unmatchedCount}</span>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* صف 2 — مجاميع نوافذ ثابتة (مستقلة عن الفلتر) */}
          <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex flex-wrap items-center gap-3 [&>div]:min-w-0">
                <div className="p-2 rounded-xl bg-surface/80 border border-border shrink-0">
                  <TrendingUp className="w-5 h-5 text-warning" />
                </div>
                <div>
                  <p className="text-sm text-text-muted">النهارده</p>
                  <p className="text-lg md:text-xl font-bold text-text tabular-nums break-words">{windowStats.today.messages} رسالة</p>
                  <p className="text-xs text-success">{formatCurrency(windowStats.today.amount)}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex flex-wrap items-center gap-3 [&>div]:min-w-0">
                <div className="p-2 rounded-xl bg-surface/80 border border-border shrink-0">
                  <Calendar className="w-5 h-5 text-info" />
                </div>
                <div>
                  <p className="text-sm text-text-muted">آخر 3 أيام</p>
                  <p className="text-lg md:text-xl font-bold text-text tabular-nums break-words">{windowStats.last3.messages} رسالة</p>
                  <p className="text-xs text-success">{formatCurrency(windowStats.last3.amount)}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex flex-wrap items-center gap-3 [&>div]:min-w-0">
                <div className="p-2 rounded-xl bg-surface/80 border border-border shrink-0">
                  <Calendar className="w-5 h-5 text-info" />
                </div>
                <div>
                  <p className="text-sm text-text-muted">آخر أسبوع</p>
                  <p className="text-lg md:text-xl font-bold text-text tabular-nums break-words">{windowStats.week.messages} رسالة</p>
                  <p className="text-xs text-success">{formatCurrency(windowStats.week.amount)}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex flex-wrap items-center gap-3 [&>div]:min-w-0">
                <div className="p-2 rounded-lg bg-teal-100 dark:bg-teal-900/30">
                  <Calendar className="w-5 h-5 text-teal-600 dark:text-teal-400" />
                </div>
                <div>
                  <p className="text-sm text-text-muted">هذا الشهر</p>
                  <p className="text-lg md:text-xl font-bold text-text tabular-nums break-words">{windowStats.month.messages} رسالة</p>
                  <p className="text-xs text-success">{formatCurrency(windowStats.month.amount)}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Filters */}
      <FilterBar>
        <div className="flex w-full flex-col sm:flex-row sm:flex-wrap gap-4 [&>*]:min-w-0">
          {/* Search */}
          <div className="relative w-full sm:min-w-[200px] flex-1">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
            <Input
              placeholder="بحث في الرسائل..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pr-10 min-w-0 border-border bg-surface text-text"
            />
          </div>

          {/* Date Filter */}
          <Select value={dateFilter} onValueChange={(v) => { setDateFilter(v); setCurrentPage(1); }}>
            <SelectTrigger className="w-full sm:w-[160px] border-border bg-surface text-text focus:ring-primary">
              <Calendar className="w-4 h-4 ml-2" />
              <SelectValue placeholder="الفترة" />
            </SelectTrigger>
            <SelectContent className="border-border bg-surface text-text">
              <SelectItem value="all">كل الوقت</SelectItem>
              <SelectItem value="today">النهارده</SelectItem>
              <SelectItem value="yesterday">امبارح</SelectItem>
              <SelectItem value="dayBefore">اول امبارح</SelectItem>
              <SelectItem value="week">هذا الأسبوع</SelectItem>
              <SelectItem value="month">هذا الشهر</SelectItem>
              {specificDay && (
                <SelectItem value="specific">{specificDay.toLocaleDateString('ar-EG-u-nu-latn')}</SelectItem>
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
                  dateFilter === 'specific' && 'border-border text-success',
                )}
              >
                <Calendar className="w-4 h-4" />
                {dateFilter === 'specific' && specificDay
                  ? specificDay.toLocaleDateString('ar-EG-u-nu-latn')
                  : 'يوم محدد'}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0 max-w-[calc(100vw-2rem)] border-border bg-surface text-text" align="end">
              <DayCalendar className="bg-surface text-text [&_th]:text-text-muted"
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
            <SelectTrigger className="w-full sm:w-[160px] border-border bg-surface text-text focus:ring-primary">
              <Filter className="w-4 h-4 ml-2" />
              <SelectValue placeholder="الحالة" />
            </SelectTrigger>
            <SelectContent className="border-border bg-surface text-text">
              <SelectItem value="all">الكل</SelectItem>
              <SelectItem value="matched">تم المطابقة</SelectItem>
              <SelectItem value="unmatched">لم تتم المطابقة</SelectItem>
            </SelectContent>
          </Select>

          {/* Wallet Filter */}
          <Select value={walletFilter} onValueChange={setWalletFilter}>
            <SelectTrigger className="w-full sm:w-[180px] border-border bg-surface text-text focus:ring-primary">
              <Phone className="w-4 h-4 ml-2" />
              <SelectValue placeholder="المحفظة" />
            </SelectTrigger>
            <SelectContent className="border-border bg-surface text-text">
              <SelectItem value="all">كل المحافظ</SelectItem>
              <SelectItem value="01065236963">01065236963</SelectItem>
              <SelectItem value="01029010778">01029010778</SelectItem>
              <SelectItem value="unknown">غير محدد</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </FilterBar>

      {/* Table */}
      <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
        <CardHeader>
          <CardTitle className="text-lg text-start text-text">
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
              <MessageSquare className="w-12 h-12 text-text-muted mx-auto mb-4" />
              <h3 className="text-lg font-semibold text-text mb-2">
                لا توجد رسائل
              </h3>
              <p className="text-text-muted">
                لم يتم استلام أي رسائل دفع بعد
              </p>
            </div>
          ) : (
            <>
              <div className="min-w-0 rounded-xl md:border md:border-border bg-surface md:overflow-x-auto [&>div]:mx-0 [&>div]:px-0">
                <Table className="md:min-w-[800px] block md:table w-full text-start text-text [&>tbody>tr>td]:text-start [&>tbody>tr>td]:min-w-0 [&>tbody>tr>td]:break-words [&>tbody>tr>td]:block md:[&>tbody>tr>td]:table-cell [&>tbody>tr>td]:px-2 md:[&>tbody>tr>td]:px-4 [&>tbody>tr>td]:py-2 md:[&>tbody>tr>td]:py-3 [&>tbody>tr>td:last-child]:col-span-2">
                  <TableHeader className="hidden md:table-header-group sticky top-0 z-10 bg-surface [&_th]:text-text-muted [&_tr]:border-border">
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
                  <TableBody className="block space-y-3 md:table-row-group md:space-y-0 [&>tr]:grid [&>tr]:grid-cols-2 [&>tr]:gap-2 [&>tr]:rounded-xl [&>tr]:border [&>tr]:border-border [&>tr]:p-3 [&>tr:last-child]:border md:[&>tr]:table-row md:[&>tr]:rounded-none md:[&>tr]:border-x-0 md:[&>tr]:border-t-0 md:[&>tr]:p-0">
                    {paginatedPayments.map((payment) => (
                      <TableRow key={payment.id}>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المرسل</span><div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Phone className="w-4 h-4 text-text-muted" />
                            <span className="font-medium text-text">
                              {payment.sender || 'غير معروف'}
                            </span>
                          </div>
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">اسم المرسل</span><div className="min-w-0">
                          <span className={cn(
                            "text-sm",
                            payment.senderName 
                              ? "text-text font-medium"
                              : "text-text-muted italic"
                          )}>
                            {payment.senderName || '-'}
                          </span>
                        </div></TableCell>
                        <TableCell className="max-w-none md:max-w-xs"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الرسالة</span><div className="min-w-0">
                          <p className="text-sm text-text-muted break-words md:truncate">
                            {payment.message}
                          </p>
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المبلغ</span><div className="min-w-0">
                          <span className={cn(
                            "font-bold text-lg",
                            payment.extractedAmount 
                              ? "text-success"
                              : "text-text-muted"
                          )}>
                            {formatCurrency(payment.extractedAmount, payment.currency)}
                          </span>
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المحفظة المستلمة</span><div className="min-w-0">
                          {payment.receiverNumber ? (
                            <Badge 
                              className={cn(
                                "font-mono text-xs px-2 py-0.5 rounded-full border border-border",
                                payment.receiverNumber === '01065236963' 
                                  ? "bg-info/10 text-info"
                                  : payment.receiverNumber === '01029010778'
                                  ? "bg-primary/10 text-primary"
                                  : "bg-surface text-text"
                              )}
                            >
                              {payment.receiverNumber}
                            </Badge>
                          ) : (
                            <span className="text-text-muted text-sm">غير محدد</span>
                          )}
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الوقت</span><div className="min-w-0">
                          <div className="flex items-center gap-1 text-text-muted">
                            <Clock className="w-4 h-4" />
                            <span className="text-sm">
                              {formatRelativeTime(payment.receivedAt)}
                            </span>
                          </div>
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الحالة</span><div className="min-w-0">
                          {payment.isMatched ? (
                            <Badge className="bg-success/10 text-success">
                              <CheckCircle className="w-3 h-3 ml-1" />
                              تم المطابقة
                            </Badge>
                          ) : (
                            <Badge className="bg-warning/10 text-warning">
                              <RefreshCw className="w-3 h-3 ml-1" />
                              بانتظار المطابقة
                            </Badge>
                          )}
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الإجراءات</span><div className="min-w-0">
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
                                  className="text-info hover:text-info hover:bg-surface"
                                >
                                  <Edit className="w-4 h-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openDeleteDialog(payment)}
                                  title="حذف"
                                  className="text-danger hover:text-danger hover:bg-surface"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </Button>
                              </>
                            )}
                          </div>
                        </div></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-t border-border">
                  <p className="text-sm text-text-muted">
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
                    <span className="text-sm text-text-muted">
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
        <DialogContent className="sm:max-w-lg w-[calc(100vw-2rem)] max-w-[95vw] max-h-[90vh] overflow-y-auto border-border bg-surface text-start text-text">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-success" />
              تفاصيل الرسالة
            </DialogTitle>
          </DialogHeader>
          
          {selectedPayment && (
            <div className="space-y-4">
              {/* المرسل */}
              <div className="flex items-center gap-3 p-3 bg-surface rounded-lg">
                <Phone className="w-5 h-5 text-text-muted" />
                <div>
                  <p className="text-sm text-text-muted">المرسل</p>
                  <p className="font-semibold text-text">
                    {selectedPayment.sender || 'غير معروف'}
                  </p>
                </div>
              </div>

              {/* اسم المرسل */}
              {selectedPayment.senderName && (
                <div className="flex items-center gap-3 p-3 bg-surface rounded-lg">
                  <span className="text-lg">👤</span>
                  <div>
                    <p className="text-sm text-text-muted">اسم المرسل (من الرسالة)</p>
                    <p className="font-semibold text-warning">
                      {selectedPayment.senderName}
                    </p>
                  </div>
                </div>
              )}

              {/* المبلغ */}
              <div className="flex items-center gap-3 p-3 bg-surface rounded-lg">
                <DollarSign className="w-5 h-5 text-success" />
                <div>
                  <p className="text-sm text-text-muted">المبلغ المستخرج</p>
                  <p className="text-2xl font-bold text-success">
                    {formatCurrency(selectedPayment.extractedAmount, selectedPayment.currency)}
                  </p>
                </div>
              </div>

              {/* رقم المحفظة المستلمة */}
              <div className="flex items-center gap-3 p-3 bg-surface rounded-lg">
                <Phone className="w-5 h-5 text-info" />
                <div>
                  <p className="text-sm text-text-muted">المحفظة المستلمة</p>
                  {selectedPayment.receiverNumber ? (
                    <p className={cn(
                      "font-bold font-mono",
                      selectedPayment.receiverNumber === '01065236963' 
                        ? "text-info"
                        : selectedPayment.receiverNumber === '01029010778'
                        ? "text-primary"
                        : "text-text"
                    )}>
                      {selectedPayment.receiverNumber}
                    </p>
                  ) : (
                    <p className="text-text-muted">غير محدد</p>
                  )}
                </div>
              </div>

              {/* نص الرسالة */}
              <div>
                <p className="text-sm text-text-muted mb-2">نص الرسالة</p>
                <div className="p-3 bg-surface rounded-lg">
                  <p className="text-sm text-text whitespace-pre-wrap">
                    {selectedPayment.message}
                  </p>
                </div>
              </div>

              {/* الوقت */}
              <div className="flex items-center gap-3 p-3 bg-surface rounded-lg">
                <Clock className="w-5 h-5 text-text-muted" />
                <div>
                  <p className="text-sm text-text-muted">وقت الاستلام</p>
                  <p className="font-semibold text-text">
                    {formatDate(selectedPayment.receivedAt)}
                  </p>
                </div>
              </div>

              {/* الحالة */}
              <div className="flex items-center justify-between p-3 bg-surface rounded-lg">
                <span className="text-sm text-text-muted">حالة المطابقة</span>
                {selectedPayment.isMatched ? (
                  <Badge className="bg-success/10 text-success">
                    <CheckCircle className="w-3 h-3 ml-1" />
                    تم المطابقة
                  </Badge>
                ) : (
                  <Badge className="bg-warning/10 text-warning">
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
        <DialogContent className="sm:max-w-md w-[calc(100vw-2rem)] max-w-[95vw] max-h-[90vh] overflow-y-auto border-border bg-surface text-start text-text">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-danger">
              <AlertTriangle className="w-5 h-5" />
              تأكيد الحذف
            </DialogTitle>
            <DialogDescription className="text-text-muted">
              الرسالة هتختفي من القايمة والمجاميع ومن المطابقة الأوتوماتيك، بس هتفضل محفوظة كدليل (مفيش مسح).
            </DialogDescription>
          </DialogHeader>
          
          {paymentToDelete && (
            <div className="p-3 bg-surface rounded-lg">
              <p className="text-sm text-text-muted mb-1">الرسالة:</p>
              <p className="text-sm font-medium text-text line-clamp-2">
                {paymentToDelete.message}
              </p>
              {paymentToDelete.extractedAmount && (
                <p className="text-sm text-success mt-2">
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
        <DialogContent className="sm:max-w-md w-[calc(100vw-2rem)] max-w-[95vw] max-h-[90vh] overflow-y-auto border-border bg-surface text-start text-text">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Edit className="w-5 h-5 text-info" />
              تعديل الرسالة
            </DialogTitle>
          </DialogHeader>
          
          {paymentToEdit && (
            <div className="space-y-4">
              {/* نص الرسالة (للعرض فقط) */}
              <div>
                <Label className="text-sm text-text-muted">نص الرسالة</Label>
                <p className="text-sm p-2 bg-surface rounded mt-1 line-clamp-3">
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
                  className="mt-1 min-w-0 border-border bg-surface text-text"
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
                  className="mt-1 border-border bg-surface text-text"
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
