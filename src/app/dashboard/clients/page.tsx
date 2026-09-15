'use client';

import React, { useState, useMemo, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { countsAsRevenue } from '@/lib/payroll';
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
import { collection, query, where } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import {
  Search,
  Filter,
  Download,
  Users as UsersIcon,
  ChevronLeft,
  ChevronRight,
  Eye,
  Calendar,
  DollarSign,
  FileText,
  User,
  Briefcase,
  Image as ImageIcon,
  Wallet,
} from 'lucide-react';
import type { User as UserType, Task } from '@/lib/types';
import { WALLET_NUMBERS } from '@/lib/constants';
import { cn } from '@/lib/utils';
import { filterActiveUsers } from '@/lib/users';
import { useToast } from '@/hooks/use-toast';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

// نوع بيانات العميل المدمجة
interface ClientRow {
  taskId: string;
  clientId: string;
  clientName: string;
  clientPhone: string;
  clientEmail?: string;
  moderatorName: string;
  designerName: string;
  clientCreatedAt: any;
  taskDate: any;
  payment1Urls: string[];
  payment2Urls: string[];
  deliveryUrls: string[];
  services: any[];
  status: string;
  /** false = المهمة اتولدت من غير سعر (مثلاً من MCP) — بنعرضها «بدون سعر» بدل 0 مضلّل */
  hasPrice: boolean;
  financialTotal: number;
  financialPaid: number;
  financialRemaining: number;
  currency: string;
  paymentMethod?: string;
}

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-96" />
    </div>
  );
}

// دالة للحصول على لون الحالة
const getStatusColor = (status: string) => {
  const colors: Record<string, string> = {
    new: 'bg-teal-500',
    in_progress: 'bg-amber-500',
    submitted: 'bg-cyan-500',
    to_review: 'bg-emerald-600',
    done: 'bg-green-500',
    cancelled: 'bg-gray-500',
  };
  return colors[status] || 'bg-gray-500';
};

// دالة للحصول على نص الحالة بالعربية
const getStatusText = (status: string) => {
  const texts: Record<string, string> = {
    new: 'جديد',
    in_progress: 'قيد التنفيذ',
    submitted: 'تم التسليم',
    to_review: 'قيد المراجعة',
    done: 'مكتمل',
    cancelled: 'ملغي',
  };
  return texts[status] || status;
};

// دالة لتنسيق التاريخ
const formatDate = (date: any) => {
  if (!date) return 'غير محدد';
  const d = date.toDate ? date.toDate() : new Date(date);
  return d.toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

export default function ClientsPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();
  const { toast } = useToast();

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [moderatorFilter, setModeratorFilter] = useState<string>('all');
  const [designerFilter, setDesignerFilter] = useState<string>('all');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState<string>('all');
  const [minAmount, setMinAmount] = useState<string>('');
  const [maxAmount, setMaxAmount] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [sortOrder, setSortOrder] = useState<string>('newest'); // newest or oldest
  const [currentPage, setCurrentPage] = useState(1);
  // أي تغيير في الفلاتر يرجّع لأول صفحة — وإلا شريحة الصفحة الحالية ممكن تبقى فاضية
  // والباجينيشن يختفي (totalPages بقت 1) فتفضل قدام جدول فاضي من غير طريق رجوع.
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter, moderatorFilter, designerFilter, paymentMethodFilter, minAmount, maxAmount, dateFrom, dateTo]);
  const [imageModalOpen, setImageModalOpen] = useState(false);
  const [selectedImages, setSelectedImages] = useState<string[]>([]);
  const [modalTitle, setModalTitle] = useState('');

  const itemsPerPage = 20;

  const goToClientTasks = (row: ClientRow) => {
    if (row.taskId) {
      router.push(`/dashboard/tasks/${row.taskId}`);
      return;
    }
    const params = new URLSearchParams();
    if (row.clientId) params.set('clientId', row.clientId);
    if (row.clientPhone) params.set('clientPhone', row.clientPhone);
    if (row.clientEmail) params.set('clientEmail', row.clientEmail);
    if (row.clientName) params.set('clientName', row.clientName);
    router.push('/dashboard/tasks?' + params.toString());
  };

  // جلب بيانات المستخدم الحالي من Firestore
  const currentUserQuery = useMemo(() => {
    if (!firestore || !user) return null;
    return query(collection(firestore, 'users'), where('uid', '==', user.uid));
  }, [firestore, user]);

  const { data: currentUserData, loading: currentUserLoading } = useCollection<UserType>(currentUserQuery);
  const currentUser = currentUserData?.[0];

  // التحقق من صلاحيات المدير أو قائد الفريق
  const hasAccess = currentUser?.role === 'admin' || currentUser?.role === 'team_leader' || currentUser?.role === 'designer_manager' || currentUser?.role === 'moderator_manager';

  // جلب جميع المستخدمين
  const usersQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'users'));
  }, [firestore]);

  const { data: users, loading: usersLoading } = useCollection<UserType>(usersQuery);

  // جلب جميع المهام
  const tasksQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'tasks'));
  }, [firestore]);

  const { data: tasks, loading: tasksLoading } = useCollection<Task>(tasksQuery);

  // إنشاء map للمستخدمين للوصول السريع
  const usersMap = useMemo(() => {
    if (!users) return new Map();
    const map = new Map<string, UserType>();
    users.forEach(u => map.set(u.uid, u));
    return map;
  }, [users]);

  // قائمة المودريتورات والمصممين للفلاتر
  const moderators = useMemo(() => {
    if (!users) return [];
    return filterActiveUsers(users.filter(u => u.role === 'moderator'));
  }, [users]);

  const designers = useMemo(() => {
    if (!users) return [];
    return filterActiveUsers(users.filter(u => u.role === 'designer'));
  }, [users]);

  // تحويل المهام إلى صفوف جدول
  const clientRows = useMemo(() => {
    if (!tasks) return [];

    // كل حقل بيتطبّع هنا مرة واحدة: مش كل مهمة في القاعدة مكتملة الحقول — مهام الـMCP
    // بتتولد من غير سعر خالص (financialTotal/Paid/Remaining مش موجودين)، فـ
    // `row.financialTotal.toLocaleString()` كان بيرمي TypeError وبيوقّع الصفحة كلها
    // بشاشة «حدث خطأ غير متوقع» بمجرد ما مهمة زي دي تدخل أول 20 صف. نفس الحماية
    // للمصفوفات (services/payment*Urls) ورقم التليفون (ممكن يكون رقم مش نص فيقع البحث).
    const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);

    const rows: ClientRow[] = tasks.map(task => {
      const financialTotal = num(task.financialTotal);
      const financialPaid = num(task.financialPaid);
      return {
        taskId: task.id || '',
        clientId: task.clientId || '',
        clientName: task.clientName || '-',
        clientPhone: task.clientPhone != null ? String(task.clientPhone) : '',
        clientEmail: task.clientEmail || undefined,
        moderatorName: usersMap.get(task.moderatorId)?.name || 'غير محدد',
        designerName: usersMap.get(task.designerId)?.name || 'غير محدد',
        clientCreatedAt: task.createdAt,
        taskDate: task.taskDate,
        payment1Urls: arr(task.payment1Urls),
        payment2Urls: arr(task.payment2Urls),
        deliveryUrls: arr(task.deliveryUrls),
        services: arr(task.services),
        status: task.status,
        hasPrice: task.financialTotal != null,
        financialTotal,
        financialPaid,
        financialRemaining:
          task.financialRemaining != null ? num(task.financialRemaining) : Math.max(0, financialTotal - financialPaid),
        currency: task.financialCurrency || 'EGP',
        paymentMethod: task.paymentMethod,
      };
    });

    return rows;
  }, [tasks, usersMap]);

  // تصفية البيانات
  const filteredRows = useMemo(() => {
    if (!clientRows) return [];

    let filtered = [...clientRows];

    // البحث
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (row) =>
          row.clientName?.toLowerCase().includes(query) ||
          row.clientPhone?.includes(query) ||
          row.clientEmail?.toLowerCase().includes(query)
      );
    }

    // تصفية حسب الحالة
    if (statusFilter !== 'all') {
      filtered = filtered.filter((row) => row.status === statusFilter);
    }

    // تصفية حسب المودريتور
    if (moderatorFilter !== 'all') {
      filtered = filtered.filter((row) => row.moderatorName === moderatorFilter);
    }

    // تصفية حسب المصمم
    if (designerFilter !== 'all') {
      filtered = filtered.filter((row) => row.designerName === designerFilter);
    }

    // تصفية حسب طريقة الدفع
    if (paymentMethodFilter !== 'all') {
      if (paymentMethodFilter === 'vodafone_1') {
        filtered = filtered.filter((row) => row.paymentMethod?.includes(WALLET_NUMBERS.VODAFONE_1));
      } else if (paymentMethodFilter === 'vodafone_2') {
        filtered = filtered.filter((row) => row.paymentMethod?.includes(WALLET_NUMBERS.VODAFONE_2));
      } else if (paymentMethodFilter === 'instapay') {
        filtered = filtered.filter((row) => row.paymentMethod?.toLowerCase().includes('انستا') || row.paymentMethod?.toLowerCase().includes('instapay'));
      } else if (paymentMethodFilter === 'other') {
        filtered = filtered.filter((row) => {
          if (!row.paymentMethod) return true;
          const pm = row.paymentMethod.toLowerCase();
          return !pm.includes(WALLET_NUMBERS.VODAFONE_1) && !pm.includes(WALLET_NUMBERS.VODAFONE_2) && !pm.includes('انستا') && !pm.includes('instapay');
        });
      }
    }

    // تصفية حسب المبلغ
    if (minAmount) {
      const min = parseFloat(minAmount);
      filtered = filtered.filter((row) => row.financialTotal >= min);
    }

    if (maxAmount) {
      const max = parseFloat(maxAmount);
      filtered = filtered.filter((row) => row.financialTotal <= max);
    }

    // تصفية حسب نطاق التاريخ
    if (dateFrom) {
      const fromDate = new Date(dateFrom);
      fromDate.setHours(0, 0, 0, 0);
      filtered = filtered.filter((row) => {
        if (!row.taskDate) return false;
        const taskDate = row.taskDate.toDate ? row.taskDate.toDate() : new Date(row.taskDate);
        return taskDate >= fromDate;
      });
    }

    if (dateTo) {
      const toDate = new Date(dateTo);
      toDate.setHours(23, 59, 59, 999);
      filtered = filtered.filter((row) => {
        if (!row.taskDate) return false;
        const taskDate = row.taskDate.toDate ? row.taskDate.toDate() : new Date(row.taskDate);
        return taskDate <= toDate;
      });
    }

    // الترتيب حسب التاريخ
    filtered.sort((a, b) => {
      const dateA = a.taskDate?.toMillis ? a.taskDate.toMillis() : new Date(a.taskDate).getTime();
      const dateB = b.taskDate?.toMillis ? b.taskDate.toMillis() : new Date(b.taskDate).getTime();

      if (sortOrder === 'newest') {
        return dateB - dateA; // الأحدث أولاً
      } else {
        return dateA - dateB; // الأقدم أولاً
      }
    });

    return filtered;
  }, [clientRows, searchQuery, statusFilter, moderatorFilter, designerFilter, paymentMethodFilter, minAmount, maxAmount, dateFrom, dateTo, sortOrder]);

  // Pagination
  const totalPages = Math.ceil(filteredRows.length / itemsPerPage);
  const paginatedRows = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    const end = start + itemsPerPage;
    return filteredRows.slice(start, end);
  }, [filteredRows, currentPage, itemsPerPage]);

  // إحصائيات
  const statistics = useMemo(() => {
    if (!clientRows) return { total: 0, new: 0, inProgress: 0, done: 0, totalRevenue: 0 };

    // كل الكروت من الصفوف المفلترة: الكروت فوق عنوان «قائمة العملاء (المفلترة)»، فأدمن
    // مفلتر على أكتوبر كان بيقرا إجمالي كل الزمن على إنه إيراد أكتوبر — والإيراد كان
    // بيحسب الملغي (فلوس رجعت) والقيم السالبة. countsAsRevenue بيستبعدهم.
    return {
      total: filteredRows.length,
      new: filteredRows.filter((r) => r.status === 'new').length,
      inProgress: filteredRows.filter((r) => r.status === 'in_progress').length,
      done: filteredRows.filter((r) => r.status === 'done').length,
      totalRevenue: filteredRows.reduce((sum, r) => sum + (countsAsRevenue(r) ? (r.financialPaid || 0) : 0), 0),
    };
  }, [filteredRows]);

  const exportToCSV = () => {
    if (!filteredRows) return;

    const headers = [
      'اسم العميل',
      'رقم الهاتف',
      'البريد الإلكتروني',
      'المودريتور',
      'المصمم',
      'تاريخ التسجيل',
      'تاريخ الرفع',
      'الخدمات',
      'الحالة',
      'المبلغ الكلي',
      'المبلغ المدفوع',
      'المبلغ المتبقي',
      'طريقة الدفع',
    ];

    const rows = filteredRows.map((r) => [
      r.clientName,
      r.clientPhone,
      r.clientEmail || '-',
      r.moderatorName,
      r.designerName,
      formatDate(r.clientCreatedAt),
      formatDate(r.taskDate),
      r.services.map(s => s.type).join('; '),
      getStatusText(r.status),
      r.financialTotal,
      r.financialPaid,
      r.financialRemaining,
      r.paymentMethod || '-',
    ]);

    // تعليب CSV صحيح: اسم عميل فيه فاصلة («شركة النور، القاهرة») كان بيزحزح كل الأعمدة
    // اللي بعده — التليفون يقع تحت «اسم العميل» والمدفوع تحت «الكلي» في الملف المصدَّر.
    const csvCell = (v: unknown) => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `clients_${new Date().toISOString().split('T')[0]}.csv`;
    link.click();
  };

  const openImageModal = (images: string[], title: string) => {
    setSelectedImages(images);
    setModalTitle(title);
    setImageModalOpen(true);
  };

  // إعادة توجيه المستخدمين غير المصرح لهم
  useEffect(() => {
    if (!currentUserLoading && currentUser && !hasAccess) {
      router.push('/dashboard');
      toast({
        variant: 'destructive',
        title: 'غير مصرح',
        description: 'ليس لديك صلاحية الوصول إلى هذه الصفحة',
      });
    }
  }, [hasAccess, currentUserLoading, currentUser, router, toast]);

  if (tasksLoading || usersLoading || currentUserLoading) {
    return <PageSkeleton />;
  }

  if (!hasAccess) {
    return <PageSkeleton />;
  }

  return (
    <div className="space-y-6 min-w-0 w-full overflow-x-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold">إدارة العملاء</h1>
          <p className="text-sm sm:text-base text-muted-foreground">
            عرض وإدارة جميع العملاء والمهام
          </p>
        </div>
        <Button variant="outline" onClick={exportToCSV} className="w-full sm:w-auto">
          <Download className="h-4 w-4 mr-2" />
          تصدير CSV
        </Button>
      </div>

      {/* Statistics Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2 sm:gap-4">
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="text-center">
              <UsersIcon className="h-5 w-5 sm:h-6 sm:w-6 mx-auto mb-2 text-gray-600" />
              <p className="text-xl sm:text-2xl font-bold">{statistics.total}</p>
              <p className="text-xs text-muted-foreground">إجمالي المهام</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="text-center">
              <div className="h-5 w-5 sm:h-6 sm:w-6 mx-auto mb-2 text-teal-600">📋</div>
              <p className="text-xl sm:text-2xl font-bold">{statistics.new}</p>
              <p className="text-xs text-muted-foreground">جديد</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="text-center">
              <div className="h-5 w-5 sm:h-6 sm:w-6 mx-auto mb-2 text-amber-600">⚙️</div>
              <p className="text-xl sm:text-2xl font-bold">{statistics.inProgress}</p>
              <p className="text-xs text-muted-foreground">قيد التنفيذ</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="text-center">
              <div className="h-5 w-5 sm:h-6 sm:w-6 mx-auto mb-2 text-green-600">✅</div>
              <p className="text-xl sm:text-2xl font-bold">{statistics.done}</p>
              <p className="text-xs text-muted-foreground">مكتمل</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 sm:p-4">
            <div className="text-center">
              <DollarSign className="h-5 w-5 sm:h-6 sm:w-6 mx-auto mb-2 text-emerald-600" />
              <p className="text-xl sm:text-2xl font-bold">{statistics.totalRevenue.toLocaleString()}</p>
              <p className="text-xs text-muted-foreground">إجمالي الإيرادات</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="space-y-4">
            {/* البحث */}
            <div className="flex-1 relative">
              <Search className="absolute right-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="البحث بالاسم، رقم الهاتف، أو البريد الإلكتروني..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pr-10"
              />
            </div>

            {/* الفلاتر - الصف الأول */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* فلتر الحالة */}
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger>
                  <Filter className="h-4 w-4 ml-2" />
                  <SelectValue placeholder="تصفية حسب الحالة" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">جميع الحالات</SelectItem>
                  <SelectItem value="new">جديد</SelectItem>
                  <SelectItem value="in_progress">قيد التنفيذ</SelectItem>
                  <SelectItem value="submitted">تم التسليم</SelectItem>
                  <SelectItem value="to_review">قيد المراجعة</SelectItem>
                  <SelectItem value="done">مكتمل</SelectItem>
                  <SelectItem value="cancelled">ملغي</SelectItem>
                </SelectContent>
              </Select>

              {/* فلتر المودريتور */}
              <Select value={moderatorFilter} onValueChange={setModeratorFilter}>
                <SelectTrigger>
                  <User className="h-4 w-4 ml-2" />
                  <SelectValue placeholder="تصفية حسب المودريتور" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">جميع المودريتورات</SelectItem>
                  {moderators.map((mod) => (
                    <SelectItem key={mod.id} value={mod.name}>
                      {mod.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {/* فلتر المصمم */}
              <Select value={designerFilter} onValueChange={setDesignerFilter}>
                <SelectTrigger>
                  <Briefcase className="h-4 w-4 ml-2" />
                  <SelectValue placeholder="تصفية حسب المصمم" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">جميع المصممين</SelectItem>
                  {designers.map((des) => (
                    <SelectItem key={des.id} value={des.name}>
                      {des.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {/* فلتر الترتيب حسب التاريخ */}
              <Select value={sortOrder} onValueChange={setSortOrder}>
                <SelectTrigger>
                  <Calendar className="h-4 w-4 ml-2" />
                  <SelectValue placeholder="ترتيب حسب التاريخ" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="newest">الأحدث أولاً ⬇️</SelectItem>
                  <SelectItem value="oldest">الأقدم أولاً ⬆️</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* الفلاتر - الصف الثاني */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* فلتر طريقة الدفع */}
              <Select value={paymentMethodFilter} onValueChange={setPaymentMethodFilter}>
                <SelectTrigger>
                  <Wallet className="h-4 w-4 ml-2" />
                  <SelectValue placeholder="تصفية حسب طريقة الدفع" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">جميع طرق الدفع</SelectItem>
                  <SelectItem value="vodafone_1">فودافون كاش ({WALLET_NUMBERS.VODAFONE_1})</SelectItem>
                  <SelectItem value="vodafone_2">فودافون كاش ({WALLET_NUMBERS.VODAFONE_2})</SelectItem>
                  <SelectItem value="instapay">انستا باي</SelectItem>
                  <SelectItem value="other">طرق دفع أخرى</SelectItem>
                </SelectContent>
              </Select>
              {/* فلتر نطاق التاريخ */}
              <div className="flex gap-2 items-center">
                <Calendar className="h-4 w-4 text-muted-foreground shrink-0" />
                <Input
                  type="date"
                  placeholder="من تاريخ"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="flex-1 min-w-0"
                />
                <span className="text-muted-foreground shrink-0">-</span>
                <Input
                  type="date"
                  placeholder="إلى تاريخ"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="flex-1 min-w-0"
                />
              </div>

              {/* فلتر المبلغ المالي */}
              <div className="flex gap-2 items-center">
                <DollarSign className="h-4 w-4 text-muted-foreground" />
                <Input
                  type="number"
                  placeholder="من مبلغ"
                  value={minAmount}
                  onChange={(e) => setMinAmount(e.target.value)}
                  className="flex-1"
                />
                <span className="text-muted-foreground">-</span>
                <Input
                  type="number"
                  placeholder="إلى مبلغ"
                  value={maxAmount}
                  onChange={(e) => setMaxAmount(e.target.value)}
                  className="flex-1"
                />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Clients Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg sm:text-xl">قائمة العملاء ({filteredRows.length})</CardTitle>
        </CardHeader>
        <CardContent className="p-2 sm:p-4">
          {filteredRows.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <UsersIcon className="h-12 w-12 mx-auto mb-4 opacity-50" />
              <p>لا يوجد عملاء</p>
            </div>
          ) : (
            <>
              {/* Desktop Table View */}
              <div className="hidden md:block overflow-x-scroll w-full">
                <Table className="min-w-[1950px]">
                  <TableHeader>
                  <TableRow>
                    <TableHead className="w-[150px]">اسم العميل</TableHead>
                    <TableHead className="w-[120px]">رقم الهاتف</TableHead>
                    <TableHead className="w-[120px]">المودريتور</TableHead>
                    <TableHead className="w-[120px]">المصمم</TableHead>
                    <TableHead className="w-[120px]">تاريخ الرفع</TableHead>
                    <TableHead className="w-[130px]">الدفع الأول</TableHead>
                    <TableHead className="w-[130px]">الدفع الثاني</TableHead>
                    <TableHead className="w-[110px]">الملفات</TableHead>
                    <TableHead className="w-[180px]">الخدمات</TableHead>
                    <TableHead className="w-[110px]">الحالة</TableHead>
                    <TableHead className="w-[120px]">المبلغ الكلي</TableHead>
                    <TableHead className="w-[120px]">المدفوع</TableHead>
                    <TableHead className="w-[120px]">المتبقي</TableHead>
                    <TableHead className="w-[150px]">طريقة الدفع</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedRows.map((row, index) => (
                    <TableRow key={index} onClick={() => goToClientTasks(row)} className="cursor-pointer hover:bg-muted/50">
                      <TableCell>
                        <div className="space-y-1">
                          <p className="font-medium">{row.clientName}</p>
                          {row.clientEmail && (
                            <p className="text-xs text-muted-foreground">{row.clientEmail}</p>
                          )}
                          <Button
                            variant="link"
                            size="sm"
                            className="px-0 text-primary"
                            onClick={(e) => { e.stopPropagation(); goToClientTasks(row); }}
                          >
                            عرض مهام العميل
                          </Button>
                        </div>
                      </TableCell>
                      <TableCell>{row.clientPhone}</TableCell>
                      <TableCell>{row.moderatorName}</TableCell>
                      <TableCell>{row.designerName}</TableCell>
                      <TableCell>{formatDate(row.taskDate)}</TableCell>
                      <TableCell>
                        {row.payment1Urls.length > 0 ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.payment1Urls, 'صور الدفع الأول'); }}
                          >
                            <ImageIcon className="h-4 w-4 mr-1" />
                            عرض ({row.payment1Urls.length})
                          </Button>
                        ) : (
                          <span className="text-muted-foreground text-sm">لا يوجد</span>
                        )}
                      </TableCell>
                      <TableCell>
                        {row.payment2Urls.length > 0 ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.payment2Urls, 'صور الدفع الثاني'); }}
                          >
                            <ImageIcon className="h-4 w-4 mr-1" />
                            عرض ({row.payment2Urls.length})
                          </Button>
                        ) : (
                          <span className="text-muted-foreground text-sm">لا يوجد</span>
                        )}
                      </TableCell>
                      <TableCell>
                        {row.deliveryUrls.length > 0 ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.deliveryUrls, 'ملفات التسليم'); }}
                          >
                            <FileText className="h-4 w-4 mr-1" />
                            عرض ({row.deliveryUrls.length})
                          </Button>
                        ) : (
                          <span className="text-muted-foreground text-sm">لا يوجد</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {row.services.slice(0, 2).map((service, idx) => (
                            <Badge key={idx} variant="secondary" className="text-xs">
                              {service.type}
                            </Badge>
                          ))}
                          {row.services.length > 2 && (
                            <Badge variant="secondary" className="text-xs">
                              +{row.services.length - 2}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge className={cn('text-white', getStatusColor(row.status))}>
                          {getStatusText(row.status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-medium">
                        {row.hasPrice ? (
                          <>{row.financialTotal.toLocaleString()} {row.currency}</>
                        ) : (
                          <Badge variant="outline" className="text-xs text-amber-700 border-amber-300">بدون سعر</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-green-600 font-medium">
                        {row.financialPaid.toLocaleString()} {row.currency}
                      </TableCell>
                      <TableCell className="text-red-600 font-medium">
                        {row.financialRemaining.toLocaleString()} {row.currency}
                      </TableCell>
                      <TableCell>
                        {row.paymentMethod ? (
                          <Badge variant="outline" className="text-xs">
                            {row.paymentMethod}
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground text-sm">غير محدد</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              </div>

              {/* Mobile Card View */}
              <div className="md:hidden space-y-4">
                {paginatedRows.map((row, index) => (
                  <Card key={index} className="border cursor-pointer hover:shadow" onClick={() => goToClientTasks(row)}>
                    <CardContent className="p-4 space-y-3">
                      {/* اسم العميل */}
                      <div className="flex items-start justify-between">
                        <div>
                          <h3 className="font-bold text-lg">{row.clientName}</h3>
                          {row.clientEmail && (
                            <p className="text-xs text-muted-foreground">{row.clientEmail}</p>
                          )}
                        </div>
                        <Badge className={cn('text-white text-xs', getStatusColor(row.status))}>
                          {getStatusText(row.status)}
                        </Badge>
                      </div>

                      {/* رقم الهاتف */}
                      <div className="flex items-center gap-2 text-sm">
                        <span className="text-muted-foreground">📱</span>
                        <span>{row.clientPhone}</span>
                      </div>

                      {/* المودريتور والمصمم */}
                      <div className="grid grid-cols-2 gap-2 text-sm">
                        <div>
                          <p className="text-muted-foreground text-xs">المودريتور</p>
                          <p className="font-medium">{row.moderatorName}</p>
                        </div>
                        <div>
                          <p className="text-muted-foreground text-xs">المصمم</p>
                          <p className="font-medium">{row.designerName}</p>
                        </div>
                      </div>

                      {/* تاريخ الرفع */}
                      <div className="flex items-center gap-2 text-sm">
                        <Calendar className="h-4 w-4 text-muted-foreground" />
                        <span>{formatDate(row.taskDate)}</span>
                      </div>

                      {/* الخدمات */}
                      {row.services.length > 0 && (
                        <div>
                          <p className="text-xs text-muted-foreground mb-1">الخدمات:</p>
                          <div className="flex flex-wrap gap-1">
                            {row.services.slice(0, 2).map((service, idx) => (
                              <Badge key={idx} variant="secondary" className="text-xs">
                                {service.type}
                              </Badge>
                            ))}
                            {row.services.length > 2 && (
                              <Badge variant="secondary" className="text-xs">
                                +{row.services.length - 2}
                              </Badge>
                            )}
                          </div>
                        </div>
                      )}

                      {/* المبالغ المالية */}
                      <div className="grid grid-cols-3 gap-2 text-sm pt-2 border-t keep-grid">
                        <div>
                          <p className="text-xs text-muted-foreground">الكلي</p>
                          <p className="font-bold">
                            {row.hasPrice ? `${row.financialTotal.toLocaleString()} ${row.currency}` : 'بدون سعر'}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">المدفوع</p>
                          <p className="font-bold text-green-600">{row.financialPaid.toLocaleString()} {row.currency}</p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">المتبقي</p>
                          <p className="font-bold text-red-600">{row.financialRemaining.toLocaleString()} {row.currency}</p>
                        </div>
                      </div>

                      {/* طريقة الدفع */}
                      {row.paymentMethod && (
                        <div className="flex items-center gap-2 text-sm">
                          <Wallet className="h-4 w-4 text-muted-foreground" />
                          <span className="text-muted-foreground">طريقة الدفع:</span>
                          <Badge variant="outline" className="text-xs">{row.paymentMethod}</Badge>
                        </div>
                      )}
                      <Button variant="outline" className="w-full text-sm" onClick={() => goToClientTasks(row)}>
                            عرض مهام العميل
                      </Button>


                      {/* أزرار عرض الصور */}
                      <div className="flex gap-2 pt-2">
                        {row.payment1Urls.length > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.payment1Urls, 'صور الدفع الأول'); }}
                            className="flex-1 text-xs"
                          >
                            <ImageIcon className="h-3 w-3 mr-1" />
                            دفع 1 ({row.payment1Urls.length})
                          </Button>
                        )}
                        {row.payment2Urls.length > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.payment2Urls, 'صور الدفع الثاني'); }}
                            className="flex-1 text-xs"
                          >
                            <ImageIcon className="h-3 w-3 mr-1" />
                            دفع 2 ({row.payment2Urls.length})
                          </Button>
                        )}
                        {row.deliveryUrls.length > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.deliveryUrls, 'ملفات التسليم'); }}
                            className="flex-1 text-xs"
                          >
                            <FileText className="h-3 w-3 mr-1" />
                            ملفات ({row.deliveryUrls.length})
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex flex-col sm:flex-row items-center justify-center gap-2">
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
            >
              <ChevronRight className="h-4 w-4 ml-1" />
              السابق
            </Button>
            <span className="text-sm text-muted-foreground px-3">
              {currentPage} / {totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
            >
              التالي
              <ChevronLeft className="h-4 w-4 mr-1" />
            </Button>
          </div>
        </div>
      )}

      {/* Results count */}
      <p className="text-center text-sm text-muted-foreground">
        عرض {paginatedRows.length} من {filteredRows.length} مهمة
      </p>

      {/* Image Modal */}
      <Dialog open={imageModalOpen} onOpenChange={setImageModalOpen}>
        <DialogContent className="max-w-[95vw] sm:max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{modalTitle}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {selectedImages.map((url, index) => (
              <div key={index} className="relative">
                <img
                  src={url}
                  alt={`${modalTitle} ${index + 1}`}
                  className="w-full h-auto rounded-lg border"
                />
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="absolute top-2 right-2 bg-white/90 hover:bg-white p-2 rounded-lg shadow-md transition-colors"
                >
                  <Eye className="h-4 w-4" />
                </a>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
