'use client';

import React, { useState, useMemo, useRef } from 'react';
import { apiFetch } from '@/lib/api-client';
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
import { collection, query, doc, updateDoc, Timestamp, orderBy } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import {
  Search,
  AlertTriangle,
  CheckCircle,
  XCircle,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
  FileWarning,
  DollarSign,
  TrendingUp,
  TrendingDown,
  Loader2,
  Upload,
  Link as LinkIcon,
  BarChart3,
} from 'lucide-react';
import type { Task, User as UserType, PaymentVerificationStatus, InstapayComparisonResult } from '@/lib/types';
import { cn } from '@/lib/utils';
import { toDate } from '@/lib/date-utils';
import { useToast } from '@/hooks/use-toast';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import Link from 'next/link';

// الثوابت
const ITEMS_PER_PAGE = 20;

// ألوان حالة التحقق
const VERIFICATION_STATUS_COLORS: Record<PaymentVerificationStatus, { color: string; label: string; icon: any }> = {
  pending: { color: 'bg-warning/10 text-warning', label: 'في انتظار التحقق', icon: RefreshCw },
  matched: { color: 'bg-success/10 text-success', label: 'متطابق', icon: CheckCircle },
  mismatched: { color: 'bg-danger/10 text-danger', label: 'غير متطابق', icon: XCircle },
  approved: { color: 'bg-info/10 text-info', label: 'تمت الموافقة', icon: CheckCircle },
};

// دالة لتنسيق المبلغ
const formatCurrency = (amount: number) => {
  return new Intl.NumberFormat('ar-EG-u-nu-latn', {
    style: 'currency',
    currency: 'EGP',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
};

function PageSkeleton() {
  return (
    <div className="space-y-6 text-start text-text min-w-0">
      <Skeleton className="h-12 w-full" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-96" />
    </div>
  );
}

export default function UnverifiedPaymentsPage() {
  const { user, loading: userLoading } = useUser();
  const db = useFirestore();
  const { toast } = useToast();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('mismatched');
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [showApprovalDialog, setShowApprovalDialog] = useState(false);
  const [approvalNote, setApprovalNote] = useState('');
  const [isApproving, setIsApproving] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyingTaskId, setVerifyingTaskId] = useState<string | null>(null);
  const [showImageDialog, setShowImageDialog] = useState(false);
  const [selectedImage, setSelectedImage] = useState<string>('');
  
  // InstaPay Comparison States
  const [selectedMonth, setSelectedMonth] = useState<string>('');
  const [isUploadingPdf, setIsUploadingPdf] = useState(false);
  const [isComparing, setIsComparing] = useState(false);
  const [comparisonResult, setComparisonResult] = useState<InstapayComparisonResult | null>(null);
  const [showComparisonDialog, setShowComparisonDialog] = useState(false);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  // التحقق من صلاحية الأدمن
  const isAdmin = user?.role === 'admin';

  // جلب المهام التي تحتوي على صور دفع
  const tasksQuery = useMemo(() => {
    if (!db || !isAdmin) return null;
    return query(
      collection(db, 'tasks'),
      orderBy('createdAt', 'desc')
    );
  }, [db, isAdmin]);

  const { data: allTasks, loading: tasksLoading } = useCollection<Task>(tasksQuery);

  // جلب بيانات المستخدمين
  const usersQuery = useMemo(() => {
    if (!db) return null;
    return query(collection(db, 'users'));
  }, [db]);

  const { data: users } = useCollection<UserType>(usersQuery);

  // إنشاء map للمستخدمين
  const usersMap = useMemo(() => {
    const map: Record<string, UserType> = {};
    users?.forEach((u) => {
      map[u.id] = u;
    });
    return map;
  }, [users]);

  // فلترة المهام التي تحتوي على صور دفع
  const tasksWithPayments = useMemo(() => {
    if (!allTasks) return [];
    
    return allTasks.filter((task) => {
      // التحقق من وجود صور دفع
      const hasPaymentImages = 
        (task.payment1Urls && task.payment1Urls.length > 0) ||
        (task.payment2Urls && task.payment2Urls.length > 0);
      
      if (!hasPaymentImages) return false;

      // فلترة حسب الحالة
      if (statusFilter === 'all') return true;
      if (statusFilter === 'mismatched') {
        return task.paymentVerificationStatus === 'mismatched';
      }
      if (statusFilter === 'pending') {
        return !task.paymentVerified || task.paymentVerificationStatus === 'pending';
      }
      if (statusFilter === 'approved') {
        return task.paymentVerificationStatus === 'approved';
      }
      if (statusFilter === 'matched') {
        return task.paymentVerificationStatus === 'matched';
      }
      
      return true;
    });
  }, [allTasks, statusFilter]);

  // فلترة حسب البحث
  const filteredTasks = useMemo(() => {
    if (!searchQuery.trim()) return tasksWithPayments;
    
    const query = searchQuery.toLowerCase();
    return tasksWithPayments.filter((task) => {
      return (
        task.clientName?.toLowerCase().includes(query) ||
        task.clientPhone?.includes(query) ||
        task.taskId?.toLowerCase().includes(query)
      );
    });
  }, [tasksWithPayments, searchQuery]);

  // إحصائيات
  const stats = useMemo(() => {
    const all = allTasks?.filter(t => 
      (t.payment1Urls && t.payment1Urls.length > 0) ||
      (t.payment2Urls && t.payment2Urls.length > 0)
    ) || [];
    
    return {
      total: all.length,
      pending: all.filter(t => !t.paymentVerified || t.paymentVerificationStatus === 'pending').length,
      mismatched: all.filter(t => t.paymentVerificationStatus === 'mismatched').length,
      matched: all.filter(t => t.paymentVerificationStatus === 'matched').length,
      approved: all.filter(t => t.paymentVerificationStatus === 'approved').length,
    };
  }, [allTasks]);

  // Pagination
  const totalPages = Math.ceil(filteredTasks.length / ITEMS_PER_PAGE);
  const paginatedTasks = filteredTasks.slice(
    (currentPage - 1) * ITEMS_PER_PAGE,
    currentPage * ITEMS_PER_PAGE
  );

  // دالة التحقق من صورة الدفع
  const verifyPayment = async (task: Task) => {
    if (!db || !task.payment1Urls?.length) {
      toast({
        title: 'خطأ',
        description: 'لا توجد صورة دفع للتحقق منها',
        variant: 'destructive',
      });
      return;
    }

    setVerifyingTaskId(task.id);
    setIsVerifying(true);

    try {
      // استدعاء API للتحقق من أول صورة
      const imageUrl = task.payment1Urls[0];
      
      const response = await apiFetch('/api/verify-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageUrl }),
      });

      const result = await response.json();

      if (!result.success || result.extractedAmount === null) {
        // تحديث المهمة بحالة فشل التحقق
        await updateDoc(doc(db, 'tasks', task.id), {
          paymentVerified: true,
          paymentVerificationStatus: 'pending',
          paymentVerificationNote: 'لم يتم التعرف على المبلغ من الصورة',
          paymentVerifiedAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });

        toast({
          title: 'تنبيه',
          description: 'لم يتم التعرف على المبلغ من الصورة',
          variant: 'destructive',
        });
        return;
      }

      const extractedAmount = result.extractedAmount;
      // «المسجل» = المدفوع المسجّل فعلاً. الصيغة القديمة `financialPaid || financialTotal`
      // كانت بتعامل «لسه متسجلش» (صفر) كأنه «دفع الفاتورة كاملة»، فإيصال عربون 2,000 على
      // مهمة بـ5,000 كان بيتعلّم أحمر «غير متطابق −3,000» ويدخل طابور الاشتباه بالغلط.
      const recordedAmount = Number(task.financialPaid) || 0;
      const difference = extractedAmount - recordedAmount;
      const isMatched = Math.abs(difference) < 1; // تسامح 1 جنيه

      // تحديد حالة التحقق
      const verificationStatus: PaymentVerificationStatus = isMatched ? 'matched' : 'mismatched';

      // تحديث المهمة
      await updateDoc(doc(db, 'tasks', task.id), {
        paymentVerified: true,
        paymentVerificationStatus: verificationStatus,
        extractedPaymentAmount: extractedAmount,
        paymentVerificationNote: isMatched 
          ? 'المبلغ متطابق' 
          : `اختلاف في المبلغ: ${difference > 0 ? '+' : ''}${formatCurrency(difference)}`,
        paymentVerifiedAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });

      toast({
        title: isMatched ? 'تم التحقق بنجاح' : 'تم اكتشاف اختلاف',
        description: isMatched 
          ? 'المبلغ في الصورة متطابق مع المسجل'
          : `المبلغ المستخرج: ${formatCurrency(extractedAmount)} - المسجل: ${formatCurrency(recordedAmount)}`,
        variant: isMatched ? 'default' : 'destructive',
      });

    } catch (error) {
      console.error('Error verifying payment:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء التحقق من الدفع',
        variant: 'destructive',
      });
    } finally {
      setIsVerifying(false);
      setVerifyingTaskId(null);
    }
  };

  // دالة الموافقة على الدفعة
  const approvePayment = async () => {
    if (!db || !selectedTask) return;

    setIsApproving(true);

    try {
      await updateDoc(doc(db, 'tasks', selectedTask.id), {
        paymentVerificationStatus: 'approved',
        paymentApprovedBy: user?.id,
        paymentApprovedAt: Timestamp.now(),
        paymentVerificationNote: approvalNote || 'تمت الموافقة من الأدمن',
        updatedAt: Timestamp.now(),
      });

      toast({
        title: 'تم بنجاح',
        description: 'تمت الموافقة على الدفعة وإزالتها من القائمة',
      });

      setShowApprovalDialog(false);
      setSelectedTask(null);
      setApprovalNote('');
    } catch (error) {
      console.error('Error approving payment:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء الموافقة',
        variant: 'destructive',
      });
    } finally {
      setIsApproving(false);
    }
  };

  // التحقق من جميع المهام
  const verifyAllPending = async () => {
    // من كل المهام اللي ليها صور دفع — مش القايمة المفلترة بالدروب-داون. الفلتر الافتراضي
    // «غير متطابق» صفوفه كلها paymentVerified=true بحكم كتابتها، فتقاطعها مع شرط «غير
    // متحقق» كان فاضي دايماً: الزرار بيرد «لا توجد مهام تحتاج للتحقق» والـ37 إيصال
    // المنتظرين عمرهم ما بيتفحصوا إلا لو الأدمن غيّر الدروب-داون الأول.
    const pendingTasks = (allTasks || []).filter(
      t =>
        ((t.payment1Urls && t.payment1Urls.length > 0) || (t.payment2Urls && t.payment2Urls.length > 0)) &&
        (!t.paymentVerified || t.paymentVerificationStatus === 'pending')
    );

    if (pendingTasks.length === 0) {
      toast({
        title: 'تنبيه',
        description: 'لا توجد مهام تحتاج للتحقق',
      });
      return;
    }

    toast({
      title: 'جاري التحقق',
      description: `جاري التحقق من ${pendingTasks.length} مهمة...`,
    });

    for (const task of pendingTasks) {
      await verifyPayment(task);
      // انتظار قليلاً بين كل طلب
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    toast({
      title: 'تم',
      description: 'تم الانتهاء من التحقق من جميع المهام',
    });
  };

  // دالة مقارنة InstaPay
  const handleInstapayComparison = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!selectedMonth) {
      toast({
        title: 'خطأ',
        description: 'يرجى اختيار الشهر أولاً',
        variant: 'destructive',
      });
      return;
    }

    if (!file.name.toLowerCase().endsWith('.pdf')) {
      toast({
        title: 'خطأ',
        description: 'يرجى رفع ملف PDF فقط',
        variant: 'destructive',
      });
      return;
    }

    setIsUploadingPdf(true);

    try {
      // إرسال الملف كـ FormData
      const formData = new FormData();
      formData.append('file', file);
      formData.append('month', selectedMonth);

      // استخراج المعاملات من PDF
      const parseResponse = await apiFetch('/api/parse-bank-statement', {
        method: 'POST',
        body: formData,
      });

      const parseResult = await parseResponse.json();

      if (!parseResult.success) {
        toast({
          title: 'خطأ في استخراج البيانات',
          description: parseResult.error || 'حدث خطأ أثناء قراءة ملف PDF',
          variant: 'destructive',
        });
        setIsUploadingPdf(false);
        return;
      }

      toast({
        title: 'تم استخراج البيانات',
        description: `تم العثور على ${parseResult.totalTransactions} معاملة في الملف`,
      });

      setIsUploadingPdf(false);
      setIsComparing(true);

      // مقارنة المعاملات محلياً (Frontend) باستخدام البيانات الموجودة
      const pdfTransactions = parseResult.transactions;
      
      // حساب بداية ونهاية الشهر
      const [year, monthNum] = selectedMonth.split('-').map(Number);
      const startOfMonth = new Date(year, monthNum - 1, 1);
      const endOfMonth = new Date(year, monthNum, 0, 23, 59, 59, 999);
      
      // تصفية المهام التي تستخدم InstaPay في الشهر المحدد
      const instapayTasks = allTasks?.filter((task) => {
        const taskDate = toDate(task.createdAt) || new Date();
        const isInMonth = taskDate >= startOfMonth && taskDate <= endOfMonth;
        const isInstapay = task.paymentMethod === 'instapay' || task.paymentMethod2 === 'instapay';
        return isInMonth && isInstapay;
      }) || [];
      
      // تحويل المهام لصيغة المقارنة
      const systemPayments = instapayTasks.map(task => ({
        taskId: task.id,
        taskRef: task.taskId || task.id.slice(-6),
        clientName: task.clientName || 'غير معروف',
        clientPhone: task.clientPhone || '',
        amount: Number(task.financialPaid) || 0,
        paymentMethod: 'instapay',
      }));
      
      // إجراء المقارنة
      const matched: any[] = [];
      const missing: any[] = [];
      const matchedPdfIndices = new Set<number>();
      
      for (const systemPayment of systemPayments) {
        let bestMatch: { index: number; confidence: 'high' | 'medium' | 'low' } | null = null;
        let bestScore = 0;
        
        for (let i = 0; i < pdfTransactions.length; i++) {
          if (matchedPdfIndices.has(i)) continue;
          
          const pdfTx = pdfTransactions[i];
          // حساب درجة التطابق (بناءً على المبلغ بشكل أساسي)
          const amountDiff = Math.abs(systemPayment.amount - pdfTx.amount);
          let score = 0;
          
          if (amountDiff === 0) score = 80;
          else if (amountDiff <= 1) score = 70;
          else if (amountDiff <= 5) score = 60;
          else if (amountDiff <= 10) score = 50;
          
          if (score > bestScore && score >= 50) {
            bestScore = score;
            bestMatch = {
              index: i,
              confidence: score >= 70 ? 'high' : score >= 60 ? 'medium' : 'low',
            };
          }
        }
        
        if (bestMatch) {
          matched.push({
            pdfTransaction: pdfTransactions[bestMatch.index],
            taskPayment: systemPayment,
            matchConfidence: bestMatch.confidence,
          });
          matchedPdfIndices.add(bestMatch.index);
        } else {
          missing.push({
            taskPayment: systemPayment,
            reason: 'لم يتم العثور على هذه المعاملة في كشف البنك',
          });
        }
      }
      
      // حساب الملخص
      const summary = {
        totalInPdf: pdfTransactions.length,
        totalInSystem: systemPayments.length,
        matchedCount: matched.length,
        missingCount: missing.length,
        totalAmountPdf: pdfTransactions.reduce((sum: number, t: any) => sum + t.amount, 0),
        totalAmountSystem: systemPayments.reduce((sum: number, t: any) => sum + t.amount, 0),
      };
      
      const compareResult: InstapayComparisonResult = {
        success: true,
        comparisonId: `local_${Date.now()}`,
        month: selectedMonth,
        summary,
        matched,
        missing,
      };

      setComparisonResult(compareResult);
      setShowComparisonDialog(true);
      toast({
        title: 'تمت المقارنة بنجاح',
        description: `${compareResult.summary.matchedCount} مطابق، ${compareResult.summary.missingCount} مفقود`,
      });
    } catch (err) {
      console.error('Comparison error:', err);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء المقارنة',
        variant: 'destructive',
      });
    } finally {
      setIsComparing(false);
      setIsUploadingPdf(false);
    }

    // إعادة تعيين input
    if (pdfInputRef.current) {
      pdfInputRef.current.value = '';
    }
  };

  // توليد خيارات الأشهر
  const monthOptions = useMemo(() => {
    const options = [];
    const now = new Date();
    for (let i = 0; i < 12; i++) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      const label = date.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'long' });
      options.push({ value, label });
    }
    return options;
  }, []);

  if (userLoading) {
    return <PageSkeleton />;
  }

  // التحقق من أن المستخدم أدمن
  if (!isAdmin) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] text-center">
        <FileWarning className="h-16 w-16 text-danger mb-4" />
        <h2 className="text-xl font-bold text-danger mb-2">غير مصرح بالوصول</h2>
        <p className="text-text-muted">هذه الصفحة متاحة للمسؤولين فقط</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 text-start text-text min-w-0">
      {/* العنوان */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
            <AlertTriangle className="h-6 w-6 text-warning" />
            عمليات دفع غير موثقة
          </h1>
          <p className="text-text-muted mt-1">
            مراجعة المدفوعات التي تحتاج للتحقق أو بها اختلافات
          </p>
        </div>
        <Button
          onClick={verifyAllPending}
          disabled={isVerifying}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          {isVerifying ? (
            <Loader2 className="h-4 w-4 ml-2 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4 ml-2" />
          )}
          تحقق من الكل
        </Button>
      </div>

      {/* الإحصائيات */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 md:gap-4">
        <Card className={`cursor-pointer hover:shadow-md transition-shadow min-w-0 rounded-xl border-border bg-surface text-text shadow-sm ${statusFilter === 'all' ? 'ring-2 ring-primary' : ''}`} onClick={() => setStatusFilter('all')}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-text-muted">الإجمالي</p>
                <p className="text-2xl font-bold">{stats.total}</p>
              </div>
              <DollarSign className="h-8 w-8 text-text-muted" />
            </div>
          </CardContent>
        </Card>
        
        <Card className={`min-w-0 rounded-xl border-border bg-surface text-text shadow-sm ${cn("cursor-pointer hover:shadow-md transition-shadow", statusFilter === 'pending' && "ring-2 ring-primary")}`} onClick={() => setStatusFilter('pending')}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-text-muted">في الانتظار</p>
                <p className="text-2xl font-bold text-warning">{stats.pending}</p>
              </div>
              <RefreshCw className="h-8 w-8 text-warning" />
            </div>
          </CardContent>
        </Card>
        
        <Card className={`min-w-0 rounded-xl border-border bg-surface text-text shadow-sm ${cn("cursor-pointer hover:shadow-md transition-shadow", statusFilter === 'mismatched' && "ring-2 ring-primary")}`} onClick={() => setStatusFilter('mismatched')}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-text-muted">غير متطابق</p>
                <p className="text-2xl font-bold text-danger">{stats.mismatched}</p>
              </div>
              <XCircle className="h-8 w-8 text-danger" />
            </div>
          </CardContent>
        </Card>
        
        <Card className={`min-w-0 rounded-xl border-border bg-surface text-text shadow-sm ${cn("cursor-pointer hover:shadow-md transition-shadow", statusFilter === 'matched' && "ring-2 ring-primary")}`} onClick={() => setStatusFilter('matched')}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-text-muted">متطابق</p>
                <p className="text-2xl font-bold text-success">{stats.matched}</p>
              </div>
              <CheckCircle className="h-8 w-8 text-success" />
            </div>
          </CardContent>
        </Card>
        
        <Card className={`min-w-0 rounded-xl border-border bg-surface text-text shadow-sm ${cn("cursor-pointer hover:shadow-md transition-shadow", statusFilter === 'approved' && "ring-2 ring-primary")}`} onClick={() => setStatusFilter('approved')}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-text-muted">تمت الموافقة</p>
                <p className="text-2xl font-bold text-info">{stats.approved}</p>
              </div>
              <CheckCircle className="h-8 w-8 text-info" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* قسم مقارنة InstaPay */}
      <Card className="border border-border bg-surface min-w-0 rounded-xl text-text shadow-sm hover:shadow-md transition-shadow">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-primary text-start text-text">
            <BarChart3 className="h-5 w-5" />
            مقارنة تحويلات InstaPay مع كشف البنك
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col md:flex-row md:flex-wrap gap-4 items-stretch md:items-end [&>*]:min-w-0">
            <div className="flex-1 space-y-2">
              <label className="text-sm font-medium text-text">اختر الشهر</label>
              <Select value={selectedMonth} onValueChange={setSelectedMonth}>
                <SelectTrigger className="border-border bg-surface text-text focus:ring-primary">
                  <SelectValue placeholder="اختر الشهر للمقارنة" />
                </SelectTrigger>
                <SelectContent className="border-border bg-surface text-text">
                  {monthOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1">
              <input
                type="file"
                ref={pdfInputRef}
                accept=".pdf"
                onChange={handleInstapayComparison}
                className="hidden"
              />
              <Button
                onClick={() => pdfInputRef.current?.click()}
                disabled={!selectedMonth || isUploadingPdf || isComparing}
                className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isUploadingPdf ? (
                  <>
                    <Loader2 className="h-4 w-4 ml-2 animate-spin" />
                    جاري قراءة PDF...
                  </>
                ) : isComparing ? (
                  <>
                    <Loader2 className="h-4 w-4 ml-2 animate-spin" />
                    جاري المقارنة...
                  </>
                ) : (
                  <>
                    <Upload className="h-4 w-4 ml-2" />
                    رفع كشف البنك (PDF)
                  </>
                )}
              </Button>
            </div>
          </div>
          <p className="text-xs text-text-muted mt-3">
            قم برفع كشف حساب البنك الأهلي المصري (NBE) بصيغة PDF لمقارنة تحويلات InstaPay الواردة مع المسجلة في النظام
          </p>
        </CardContent>
      </Card>

      {/* أدوات البحث والفلترة */}
      <FilterBar>
        <div className="flex w-full flex-col md:flex-row md:flex-wrap gap-4">
          <div className="relative w-full sm:min-w-[200px] flex-1">
            <Search className="absolute right-3 top-1/2 transform -translate-y-1/2 text-text-muted h-4 w-4" />
            <Input
              placeholder="بحث بالاسم أو الهاتف أو رقم المهمة..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pr-10 min-w-0 border-border bg-surface text-text"
            />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full md:w-[200px] border-border bg-surface text-text focus:ring-primary">
              <SelectValue placeholder="حالة التحقق" />
            </SelectTrigger>
            <SelectContent className="border-border bg-surface text-text">
              <SelectItem value="all">جميع الحالات</SelectItem>
              <SelectItem value="pending">في انتظار التحقق</SelectItem>
              <SelectItem value="mismatched">غير متطابق</SelectItem>
              <SelectItem value="matched">متطابق</SelectItem>
              <SelectItem value="approved">تمت الموافقة</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </FilterBar>

      {/* جدول المهام */}
      <Card className="min-w-0 rounded-xl border-border bg-surface text-text shadow-sm hover:shadow-md transition-shadow">
        <CardContent className="p-0">
          {tasksLoading ? (
            <div className="p-4 sm:p-8 text-center">
              <Loader2 className="h-8 w-8 animate-spin mx-auto text-primary" />
              <p className="mt-2 text-text-muted">جاري تحميل البيانات...</p>
            </div>
          ) : paginatedTasks.length === 0 ? (
            <div className="p-4 sm:p-8 text-center">
              <CheckCircle className="h-12 w-12 mx-auto text-success mb-4" />
              <p className="text-text-muted">لا توجد عمليات دفع تحتاج للمراجعة</p>
            </div>
          ) : (
            <div className="min-w-0 rounded-xl md:border md:border-border bg-surface md:overflow-x-auto [&>div]:mx-0 [&>div]:px-0">
              <Table className="md:min-w-[900px] block md:table w-full text-start text-text [&>tbody>tr>td]:text-start [&>tbody>tr>td]:min-w-0 [&>tbody>tr>td]:break-words [&>tbody>tr>td]:block md:[&>tbody>tr>td]:table-cell [&>tbody>tr>td]:px-2 md:[&>tbody>tr>td]:px-4 [&>tbody>tr>td]:py-2 md:[&>tbody>tr>td]:py-3 [&>tbody>tr>td:last-child]:col-span-2">
                <TableHeader className="hidden md:table-header-group sticky top-0 z-10 bg-surface [&_th]:text-text-muted [&_tr]:border-border">
                  <TableRow>
                    <TableHead className="text-right">رقم المهمة</TableHead>
                    <TableHead className="text-right">العميل</TableHead>
                    <TableHead className="text-right">المودريتور</TableHead>
                    <TableHead className="text-right">المبلغ المسجل</TableHead>
                    <TableHead className="text-right">المبلغ المستخرج</TableHead>
                    <TableHead className="text-right">الفرق</TableHead>
                    <TableHead className="text-right">الحالة</TableHead>
                    <TableHead className="text-right">الصورة</TableHead>
                    <TableHead className="text-right">الإجراءات</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="block space-y-3 md:table-row-group md:space-y-0 [&>tr]:grid [&>tr]:grid-cols-2 [&>tr]:gap-2 [&>tr]:rounded-xl [&>tr]:border [&>tr]:border-border [&>tr]:p-3 [&>tr:last-child]:border md:[&>tr]:table-row md:[&>tr]:rounded-none md:[&>tr]:border-x-0 md:[&>tr]:border-t-0 md:[&>tr]:p-0">
                  {paginatedTasks.map((task) => {
                    const moderator = usersMap[task.moderatorId];
                    const recordedAmount = Number(task.financialPaid) || 0;
                    const extractedAmount = task.extractedPaymentAmount || 0;
                    const difference = extractedAmount - recordedAmount;
                    const status = task.paymentVerificationStatus || 'pending';
                    const StatusIcon = VERIFICATION_STATUS_COLORS[status as PaymentVerificationStatus]?.icon || RefreshCw;

                    return (
                      <TableRow key={task.id}>
                        <TableCell className="font-mono text-sm"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">رقم المهمة</span><div className="min-w-0">
                          {task.taskId}
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">العميل</span><div className="min-w-0">
                          <div>
                            <p className="font-medium">{task.clientName}</p>
                            <p className="text-xs text-text-muted" dir="ltr">{task.clientPhone}</p>
                          </div>
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المودريتور</span><div className="min-w-0">{moderator?.name || 'غير معروف'}</div></TableCell>
                        <TableCell className="font-medium"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المبلغ المسجل</span><div className="min-w-0">
                          {formatCurrency(recordedAmount)}
                        </div></TableCell>
                        <TableCell className="font-medium"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المبلغ المستخرج</span><div className="min-w-0">
                          {extractedAmount > 0 ? formatCurrency(extractedAmount) : '-'}
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الفرق</span><div className="min-w-0">
                          {extractedAmount > 0 ? (
                            <span className={cn(
                              "font-semibold flex items-center gap-1",
                              difference > 0 ? "text-success" : difference < 0 ? "text-danger" : "text-text-muted"
                            )}>
                              {difference > 0 ? (
                                <TrendingUp className="h-4 w-4" />
                              ) : difference < 0 ? (
                                <TrendingDown className="h-4 w-4" />
                              ) : null}
                              {difference !== 0 ? `${difference > 0 ? '+' : ''}${formatCurrency(difference)}` : 'متطابق'}
                            </span>
                          ) : '-'}
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الحالة</span><div className="min-w-0">
                          <Badge className={cn(VERIFICATION_STATUS_COLORS[status as PaymentVerificationStatus]?.color)}>
                            <StatusIcon className="h-3 w-3 ml-1" />
                            {VERIFICATION_STATUS_COLORS[status as PaymentVerificationStatus]?.label || status}
                          </Badge>
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الصورة</span><div className="min-w-0">
                          {task.payment1Urls?.[0] && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setSelectedImage(task.payment1Urls![0]);
                                setShowImageDialog(true);
                              }}
                            >
                              <ImageIcon className="h-4 w-4" />
                            </Button>
                          )}
                        </div></TableCell>
                        <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الإجراءات</span><div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => verifyPayment(task)}
                              disabled={isVerifying && verifyingTaskId === task.id}
                            >
                              {isVerifying && verifyingTaskId === task.id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <RefreshCw className="h-4 w-4" />
                              )}
                            </Button>
                            {status === 'mismatched' && (
                              <Button
                                variant="default"
                                size="sm"
                                className="bg-primary text-primary-foreground hover:bg-primary/90"
                                onClick={() => {
                                  setSelectedTask(task);
                                  setShowApprovalDialog(true);
                                }}
                              >
                                <CheckCircle className="h-4 w-4 ml-1" />
                                موافقة
                              </Button>
                            )}
                          </div>
                        </div></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-t border-border">
              <p className="text-sm text-text-muted">
                عرض {((currentPage - 1) * ITEMS_PER_PAGE) + 1} إلى {Math.min(currentPage * ITEMS_PER_PAGE, filteredTasks.length)} من {filteredTasks.length}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <span className="text-sm">
                  {currentPage} / {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dialog للموافقة */}
      <Dialog open={showApprovalDialog} onOpenChange={setShowApprovalDialog}>
        <DialogContent className="sm:max-w-lg w-[calc(100vw-2rem)] max-w-[95vw] max-h-[90vh] overflow-y-auto border-border bg-surface text-start text-text">
          <DialogHeader>
            <DialogTitle>الموافقة على الدفعة</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {selectedTask && (
              <div className="bg-surface p-4 rounded-lg space-y-2">
                <p><strong>رقم المهمة:</strong> {selectedTask.taskId}</p>
                <p><strong>العميل:</strong> {selectedTask.clientName}</p>
                <p><strong>المبلغ المسجل:</strong> {formatCurrency(Number(selectedTask.financialPaid) || 0)}</p>
                <p><strong>المبلغ المستخرج:</strong> {formatCurrency(selectedTask.extractedPaymentAmount || 0)}</p>
                <p className="text-danger font-medium">
                  <strong>الفرق:</strong> {formatCurrency((selectedTask.extractedPaymentAmount || 0) - (Number(selectedTask.financialPaid) || 0))}
                </p>
              </div>
            )}
            <div className="space-y-2">
              <label className="text-sm font-medium">ملاحظة (اختياري)</label>
              <Textarea className="border-border bg-surface text-text"
                value={approvalNote}
                onChange={(e) => setApprovalNote(e.target.value)}
                placeholder="أضف ملاحظة عن سبب الموافقة..."
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowApprovalDialog(false)}>
              إلغاء
            </Button>
            <Button 
              onClick={approvePayment} 
              disabled={isApproving}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {isApproving ? (
                <Loader2 className="h-4 w-4 ml-2 animate-spin" />
              ) : (
                <CheckCircle className="h-4 w-4 ml-2" />
              )}
              تأكيد الموافقة
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog لعرض الصورة */}
      <Dialog open={showImageDialog} onOpenChange={setShowImageDialog}>
        <DialogContent className="max-w-[95vw] sm:max-w-3xl w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto border-border bg-surface text-start text-text">
          <DialogHeader>
            <DialogTitle>صورة إيصال الدفع</DialogTitle>
          </DialogHeader>
          <div className="flex justify-center">
            {selectedImage && (
              <img
                src={selectedImage}
                alt="إيصال الدفع"
                className="max-w-full max-h-[70vh] object-contain rounded-lg"
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog نتيجة مقارنة InstaPay */}
      <Dialog open={showComparisonDialog} onOpenChange={setShowComparisonDialog}>
        <DialogContent className="max-w-[95vw] sm:max-w-4xl max-h-[90vh] overflow-y-auto w-[calc(100vw-2rem)] border-border bg-surface text-start text-text">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5" />
              نتيجة مقارنة InstaPay - {comparisonResult?.month}
            </DialogTitle>
          </DialogHeader>
          
          {comparisonResult && (
            <div className="space-y-6 text-start text-text min-w-0">
              {/* ملخص النتائج */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <Card className="bg-surface min-w-0 rounded-xl border-border text-text shadow-sm hover:shadow-md transition-shadow">
                  <CardContent className="p-4 text-center">
                    <p className="text-sm text-text-muted">في PDF</p>
                    <p className="text-2xl font-bold text-info">{comparisonResult.summary.totalInPdf}</p>
                  </CardContent>
                </Card>
                <Card className="bg-surface min-w-0 rounded-xl border-border text-text shadow-sm hover:shadow-md transition-shadow">
                  <CardContent className="p-4 text-center">
                    <p className="text-sm text-text-muted">في النظام</p>
                    <p className="text-2xl font-bold text-primary">{comparisonResult.summary.totalInSystem}</p>
                  </CardContent>
                </Card>
                <Card className="bg-surface min-w-0 rounded-xl border-border text-text shadow-sm hover:shadow-md transition-shadow">
                  <CardContent className="p-4 text-center">
                    <p className="text-sm text-text-muted">متطابق</p>
                    <p className="text-2xl font-bold text-success">{comparisonResult.summary.matchedCount}</p>
                  </CardContent>
                </Card>
                <Card className="bg-surface min-w-0 rounded-xl border-border text-text shadow-sm hover:shadow-md transition-shadow">
                  <CardContent className="p-4 text-center">
                    <p className="text-sm text-text-muted">مفقود</p>
                    <p className="text-2xl font-bold text-danger">{comparisonResult.summary.missingCount}</p>
                  </CardContent>
                </Card>
              </div>

              {/* المبالغ */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 bg-surface rounded-lg">
                <div>
                  <p className="text-sm text-text-muted">إجمالي مبالغ PDF</p>
                  <p className="text-xl font-bold">{formatCurrency(comparisonResult.summary.totalAmountPdf)}</p>
                </div>
                <div>
                  <p className="text-sm text-text-muted">إجمالي مبالغ النظام</p>
                  <p className="text-xl font-bold">{formatCurrency(comparisonResult.summary.totalAmountSystem)}</p>
                </div>
              </div>

              {/* المعاملات المفقودة */}
              {comparisonResult.missing.length > 0 && (
                <div>
                  <h3 className="text-lg font-semibold text-danger mb-3 flex items-center gap-2">
                    <XCircle className="h-5 w-5" />
                    معاملات مفقودة في كشف البنك ({comparisonResult.missing.length})
                  </h3>
                  <div className="border border-border bg-surface rounded-xl max-h-64 overflow-y-auto overflow-x-auto">
                    <Table className="block md:table w-full text-start text-text [&>tbody>tr>td]:text-start [&>tbody>tr>td]:min-w-0 [&>tbody>tr>td]:break-words [&>tbody>tr>td]:block md:[&>tbody>tr>td]:table-cell [&>tbody>tr>td]:px-2 md:[&>tbody>tr>td]:px-4 [&>tbody>tr>td]:py-2 md:[&>tbody>tr>td]:py-3 [&>tbody>tr>td:last-child]:col-span-2">
                      <TableHeader className="hidden md:table-header-group sticky top-0 z-10 bg-surface [&_th]:text-text-muted [&_tr]:border-border">
                        <TableRow>
                          <TableHead className="text-right">رقم المهمة</TableHead>
                          <TableHead className="text-right">اسم العميل</TableHead>
                          <TableHead className="text-right">المبلغ</TableHead>
                          <TableHead className="text-right">السبب</TableHead>
                          <TableHead className="text-right">رابط</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody className="block space-y-3 md:table-row-group md:space-y-0 [&>tr]:grid [&>tr]:grid-cols-2 [&>tr]:gap-2 [&>tr]:rounded-xl [&>tr]:border [&>tr]:border-border [&>tr]:p-3 [&>tr:last-child]:border md:[&>tr]:table-row md:[&>tr]:rounded-none md:[&>tr]:border-x-0 md:[&>tr]:border-t-0 md:[&>tr]:p-0">
                        {comparisonResult.missing.map((item, index) => (
                          <TableRow key={index} className="bg-danger/10">
                            <TableCell className="font-mono"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">رقم المهمة</span><div className="min-w-0">{item.taskPayment.taskRef}</div></TableCell>
                            <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">اسم العميل</span><div className="min-w-0">{item.taskPayment.clientName}</div></TableCell>
                            <TableCell className="font-medium"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المبلغ</span><div className="min-w-0">{formatCurrency(item.taskPayment.amount)}</div></TableCell>
                            <TableCell className="text-danger text-sm"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">السبب</span><div className="min-w-0">{item.reason}</div></TableCell>
                            <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">رابط</span><div className="min-w-0">
                              <Link 
                                href={`/dashboard/tasks/${item.taskPayment.taskId}`}
                                target="_blank"
                                className="text-info hover:underline flex items-center gap-1"
                              >
                                <LinkIcon className="h-4 w-4" />
                                فتح
                              </Link>
                            </div></TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}

              {/* المعاملات المتطابقة */}
              {comparisonResult.matched.length > 0 && (
                <div>
                  <h3 className="text-lg font-semibold text-success mb-3 flex items-center gap-2">
                    <CheckCircle className="h-5 w-5" />
                    معاملات متطابقة ({comparisonResult.matched.length})
                  </h3>
                  <div className="border border-border bg-surface rounded-xl max-h-64 overflow-y-auto overflow-x-auto">
                    <Table className="block md:table w-full text-start text-text [&>tbody>tr>td]:text-start [&>tbody>tr>td]:min-w-0 [&>tbody>tr>td]:break-words [&>tbody>tr>td]:block md:[&>tbody>tr>td]:table-cell [&>tbody>tr>td]:px-2 md:[&>tbody>tr>td]:px-4 [&>tbody>tr>td]:py-2 md:[&>tbody>tr>td]:py-3 [&>tbody>tr>td:last-child]:col-span-2">
                      <TableHeader className="hidden md:table-header-group sticky top-0 z-10 bg-surface [&_th]:text-text-muted [&_tr]:border-border">
                        <TableRow>
                          <TableHead className="text-right">رقم المهمة</TableHead>
                          <TableHead className="text-right">العميل (النظام)</TableHead>
                          <TableHead className="text-right">المرسل (PDF)</TableHead>
                          <TableHead className="text-right">المبلغ</TableHead>
                          <TableHead className="text-right">الثقة</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody className="block space-y-3 md:table-row-group md:space-y-0 [&>tr]:grid [&>tr]:grid-cols-2 [&>tr]:gap-2 [&>tr]:rounded-xl [&>tr]:border [&>tr]:border-border [&>tr]:p-3 [&>tr:last-child]:border md:[&>tr]:table-row md:[&>tr]:rounded-none md:[&>tr]:border-x-0 md:[&>tr]:border-t-0 md:[&>tr]:p-0">
                        {comparisonResult.matched.map((item, index) => (
                          <TableRow key={index}>
                            <TableCell className="font-mono"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">رقم المهمة</span><div className="min-w-0">{item.taskPayment.taskRef}</div></TableCell>
                            <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">العميل (النظام)</span><div className="min-w-0">{item.taskPayment.clientName}</div></TableCell>
                            <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المرسل (PDF)</span><div className="min-w-0">{item.pdfTransaction.senderName}</div></TableCell>
                            <TableCell className="font-medium"><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">المبلغ</span><div className="min-w-0">{formatCurrency(item.pdfTransaction.amount)}</div></TableCell>
                            <TableCell><span className="mb-1 block text-xs font-medium text-text-muted md:hidden" dir="rtl">الثقة</span><div className="min-w-0">
                              <Badge className={cn(
                                item.matchConfidence === 'high' ? 'bg-success/10 text-success' :
                                item.matchConfidence === 'medium' ? 'bg-warning/10 text-warning' :
                                'bg-warning/10 text-warning'
                              )}>
                                {item.matchConfidence === 'high' ? 'عالية' :
                                 item.matchConfidence === 'medium' ? 'متوسطة' : 'منخفضة'}
                              </Badge>
                            </div></TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </div>
          )}
          
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowComparisonDialog(false)}>
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
