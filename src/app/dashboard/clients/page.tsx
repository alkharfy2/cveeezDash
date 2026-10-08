'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { ClientListFilters, ClientListPage, ClientRow } from '@/lib/task-list';
import { assertListSelectionScope } from '@/lib/task-list';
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
import { useUser } from '@/firebase';
import { useTaskList, requestTaskList } from '@/hooks/use-task-list';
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
  const { user, loading: userLoading } = useUser();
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
  const hasAccess = !!user?.role && ['admin', 'team_leader', 'designer_manager', 'moderator_manager'].includes(user.role);
  const clientFilters: ClientListFilters = useMemo(() => ({
    searchQuery, statusFilter, moderatorFilter, designerFilter, paymentMethodFilter,
    minAmount, maxAmount, sortOrder,
    dateFromMs: dateFrom ? new Date(dateFrom).setHours(0, 0, 0, 0) : undefined,
    dateToMs: dateTo ? new Date(dateTo).setHours(23, 59, 59, 999) : undefined,
  }), [searchQuery, statusFilter, moderatorFilter, designerFilter, paymentMethodFilter,
    minAmount, maxAmount, sortOrder, dateFrom, dateTo]);
  const { data: list, loading, error: listError, refreshing, refresh, isCurrent } = useTaskList<ClientListPage>(
    'clients', clientFilters, hasAccess && user?.uid ? user.uid + ':' + user.role : null, currentPage, itemsPerPage,
  );
  const users = list?.users || [];
  const moderators = filterActiveUsers(users.filter(u => u.role === 'moderator'));
  const designers = filterActiveUsers(users.filter(u => u.role === 'designer'));
  const paginatedRows = list?.items || [];
  const totalMatched = list?.totalMatched || 0;
  const totalPages = list?.totalPages || 1;
  const statistics = list?.statistics || { total: 0, new: 0, inProgress: 0, done: 0, totalRevenue: 0 };
  const [exporting, setExporting] = useState(false);
  const exportKey = JSON.stringify({ uid: user?.uid, role: user?.role, filters: clientFilters });
  const exportScope = useRef({ key: exportKey, version: 0 });
  if (exportScope.current.key !== exportKey) {
    exportScope.current = { key: exportKey, version: exportScope.current.version + 1 };
  }
  useEffect(() => {
    if (isCurrent && list && list.page !== currentPage) setCurrentPage(list.page);
  }, [list, currentPage, isCurrent]);

  const exportToCSV = async () => {
    if (!isCurrent || exporting) return;
    const startedScope = String(exportScope.current.version);
    setExporting(true);
    try {
      // Export every matching row, including rows beyond the visible page.
      const result = await requestTaskList<{ items: ClientRow[] }>({ view: 'clients', filters: clientFilters, mode: 'all' });
      assertListSelectionScope(startedScope, String(exportScope.current.version));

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

    const rows = result.items.map((r) => [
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
      // Safari cancels the download if the blob URL is revoked in the same tick as click().
      const href = link.href;
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (error) {
      toast({ variant: 'destructive', title: 'فشل التصدير', description: error instanceof Error ? error.message : 'حاول تاني' });
    } finally {
      setExporting(false);
    }
  };

  const openImageModal = (images: string[], title: string) => {
    setSelectedImages(images);
    setModalTitle(title);
    setImageModalOpen(true);
  };

  // إعادة توجيه المستخدمين غير المصرح لهم
  useEffect(() => {
    if (!userLoading && user && !hasAccess) {
      router.push('/dashboard');
      toast({
        variant: 'destructive',
        title: 'غير مصرح',
        description: 'ليس لديك صلاحية الوصول إلى هذه الصفحة',
      });
    }
  }, [hasAccess, userLoading, user?.uid, router, toast]);

  if (loading || userLoading || (!user && !listError)) {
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
        <Button variant="outline" onClick={() => { void exportToCSV(); }} disabled={exporting || !isCurrent || refreshing} className="w-full sm:w-auto">
          <Download className="h-4 w-4 mr-2" />
          تصدير CSV
        </Button>
      </div>

      <div className="flex items-center gap-3">
        <Button variant="outline" size="sm" onClick={() => { void refresh(); }} disabled={refreshing}>
          {refreshing ? 'جاري التحديث…' : 'تحديث القائمة'}
        </Button>
        {listError && <p role="alert" className="text-sm text-destructive">{listError}</p>}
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
          <CardTitle className="text-lg sm:text-xl">قائمة العملاء ({totalMatched})</CardTitle>
        </CardHeader>
        <CardContent className="p-2 sm:p-4">
          {totalMatched === 0 ? (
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
        عرض {paginatedRows.length} من {totalMatched} مهمة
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
