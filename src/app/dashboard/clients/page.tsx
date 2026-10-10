'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { ClientListFilters, ClientListPage, ClientRow } from '@/lib/task-list';
import { assertListSelectionScope } from '@/lib/task-list';
import { PageHeader, StatCard, FilterBar, EmptyState, MoneyText, fmtNumber } from '@/components/ds';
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
    new: 'bg-teal-500/10 text-teal-700 dark:text-teal-300',
    in_progress: 'bg-warning/10 text-warning',
    submitted: 'bg-cyan-500/10 text-cyan-700 dark:text-cyan-300',
    to_review: 'bg-success/10 text-success',
    done: 'bg-green-500/10 text-green-700 dark:text-green-300',
    cancelled: 'bg-danger/10 text-danger',
  };
  return colors[status] || 'bg-danger/10 text-danger';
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
  return d.toLocaleDateString('ar-EG-u-nu-latn', {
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
    <div className="space-y-6 min-w-0 w-full overflow-x-auto text-text">
      {/* Header */}
      <PageHeader
        title="إدارة العملاء"
        description="عرض وإدارة جميع العملاء والمهام"
        actions={
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <Button variant="outline" onClick={() => { void exportToCSV(); }} disabled={exporting || !isCurrent || refreshing} className="w-full sm:w-auto border-border text-text">
              <Download className="h-4 w-4 me-2" />
              تصدير CSV
            </Button>
            <Button variant="outline" size="sm" onClick={() => { void refresh(); }} disabled={refreshing}>
              {refreshing ? 'جاري التحديث…' : 'تحديث القائمة'}
            </Button>
          </div>
        }
      />
      {listError && <p role="alert" className="text-sm text-danger">{listError}</p>}

      {/* Statistics Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <StatCard label="إجمالي المهام" value={fmtNumber(statistics.total)} icon={<UsersIcon className="h-5 w-5 text-text-muted" />} />
        <StatCard label="جديد" value={fmtNumber(statistics.new)} variant="violet" icon={<span>📋</span>} />
        <StatCard label="قيد التنفيذ" value={fmtNumber(statistics.inProgress)} variant="orange" icon={<span>⚙️</span>} />
        <StatCard label="مكتمل" value={fmtNumber(statistics.done)} variant="emerald" icon={<span>✅</span>} />
        <StatCard label="إجمالي الإيرادات" value={fmtNumber(statistics.totalRevenue, 2)} icon={<DollarSign className="h-5 w-5 text-text-muted" />} />
      </div>

      {/* Filters */}
      <FilterBar>
        <div className="w-full min-w-0 space-y-4">
          {/* البحث */}
          <div className="flex-1 relative">
            <Search className="absolute end-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-text-muted" />
            <Input
              className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary pe-10"
              placeholder="البحث بالاسم، رقم الهاتف، أو البريد الإلكتروني..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {/* الفلاتر - الصف الأول */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* فلتر الحالة */}
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary">
                <Filter className="h-4 w-4 ms-2" />
                <SelectValue placeholder="تصفية حسب الحالة" />
              </SelectTrigger>
              <SelectContent className="border-border bg-surface text-text">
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
              <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary">
                <User className="h-4 w-4 ms-2" />
                <SelectValue placeholder="تصفية حسب المودريتور" />
              </SelectTrigger>
              <SelectContent className="border-border bg-surface text-text">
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
              <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary">
                <Briefcase className="h-4 w-4 ms-2" />
                <SelectValue placeholder="تصفية حسب المصمم" />
              </SelectTrigger>
              <SelectContent className="border-border bg-surface text-text">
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
              <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary">
                <Calendar className="h-4 w-4 ms-2" />
                <SelectValue placeholder="ترتيب حسب التاريخ" />
              </SelectTrigger>
              <SelectContent className="border-border bg-surface text-text">
                <SelectItem value="newest">الأحدث أولاً ⬇️</SelectItem>
                <SelectItem value="oldest">الأقدم أولاً ⬆️</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* الفلاتر - الصف الثاني */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* فلتر طريقة الدفع */}
            <Select value={paymentMethodFilter} onValueChange={setPaymentMethodFilter}>
              <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary">
                <Wallet className="h-4 w-4 ms-2" />
                <SelectValue placeholder="تصفية حسب طريقة الدفع" />
              </SelectTrigger>
              <SelectContent className="border-border bg-surface text-text">
                <SelectItem value="all">جميع طرق الدفع</SelectItem>
                <SelectItem value="vodafone_1">فودافون كاش ({WALLET_NUMBERS.VODAFONE_1})</SelectItem>
                <SelectItem value="vodafone_2">فودافون كاش ({WALLET_NUMBERS.VODAFONE_2})</SelectItem>
                <SelectItem value="instapay">انستا باي</SelectItem>
                <SelectItem value="other">طرق دفع أخرى</SelectItem>
              </SelectContent>
            </Select>
            {/* فلتر نطاق التاريخ */}
            <div className="flex gap-2 items-center">
              <Calendar className="h-4 w-4 text-text-muted shrink-0" />
              <Input
                className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary flex-1 min-w-0"
                type="date"
                placeholder="من تاريخ"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
              />
              <span className="text-text-muted shrink-0">-</span>
              <Input
                className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary flex-1 min-w-0"
                type="date"
                placeholder="إلى تاريخ"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
              />
            </div>

            {/* فلتر المبلغ المالي */}
            <div className="flex gap-2 items-center">
              <DollarSign className="h-4 w-4 text-text-muted" />
              <Input
                className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary flex-1"
                type="number"
                placeholder="من مبلغ"
                value={minAmount}
                onChange={(e) => setMinAmount(e.target.value)}
              />
              <span className="text-text-muted">-</span>
              <Input
                className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary flex-1"
                type="number"
                placeholder="إلى مبلغ"
                value={maxAmount}
                onChange={(e) => setMaxAmount(e.target.value)}
              />
            </div>
          </div>
        </div>
      </FilterBar>

      {/* Clients Table */}
      <Card className="rounded-xl border-border bg-surface overflow-hidden">
        <CardHeader className="border-b border-border p-4">
          <CardTitle className="text-lg sm:text-xl">قائمة العملاء (<bdi className="tabular-nums">{fmtNumber(totalMatched)}</bdi>)</CardTitle>
        </CardHeader>
        <CardContent className="p-2 sm:p-4">
          {totalMatched === 0 ? (
            <EmptyState icon={UsersIcon} title="لا يوجد عملاء" description="" />
          ) : (
            <>
              {/* Desktop Table View */}
              <div className="hidden md:block overflow-x-auto w-full">
                <Table className="min-w-[1950px]">
                  <TableHeader className="sticky top-0 z-10 bg-surface [&_th]:text-text-muted [&_th]:text-start [&_tr]:border-border">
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
                    <TableRow className="border-b border-border cursor-pointer hover:bg-surface/50" key={index} onClick={() => goToClientTasks(row)} >
                      <TableCell>
                        <div className="space-y-1">
                          <p className="font-medium">{row.clientName}</p>
                          {row.clientEmail && (
                            <p className="text-xs text-text-muted">{row.clientEmail}</p>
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
                      <TableCell><bdi className="tabular-nums">{formatDate(row.taskDate).replace(/[٠-٩]/g, (digit: string) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))}</bdi></TableCell>
                      <TableCell>
                        {row.payment1Urls.length > 0 ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.payment1Urls, 'صور الدفع الأول'); }}
                          >
                            <ImageIcon className="h-4 w-4 me-1" />
                            عرض (<bdi className="tabular-nums">{fmtNumber(row.payment1Urls.length)}</bdi>)
                          </Button>
                        ) : (
                          <span className="text-text-muted text-sm">لا يوجد</span>
                        )}
                      </TableCell>
                      <TableCell>
                        {row.payment2Urls.length > 0 ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.payment2Urls, 'صور الدفع الثاني'); }}
                          >
                            <ImageIcon className="h-4 w-4 me-1" />
                            عرض (<bdi className="tabular-nums">{fmtNumber(row.payment2Urls.length)}</bdi>)
                          </Button>
                        ) : (
                          <span className="text-text-muted text-sm">لا يوجد</span>
                        )}
                      </TableCell>
                      <TableCell>
                        {row.deliveryUrls.length > 0 ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.deliveryUrls, 'ملفات التسليم'); }}
                          >
                            <FileText className="h-4 w-4 me-1" />
                            عرض (<bdi className="tabular-nums">{fmtNumber(row.deliveryUrls.length)}</bdi>)
                          </Button>
                        ) : (
                          <span className="text-text-muted text-sm">لا يوجد</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {row.services.slice(0, 2).map((service, idx) => (
                            <Badge key={idx} variant="secondary" className="text-xs bg-primary/10 text-primary border-transparent">
                              {service.type}
                            </Badge>
                          ))}
                          {row.services.length > 2 && (
                            <Badge variant="secondary" className="text-xs">
                              +<bdi className="tabular-nums">{fmtNumber(row.services.length - 2)}</bdi>
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge className={cn('border-transparent', getStatusColor(row.status))}>
                          {getStatusText(row.status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-medium">
                        {row.hasPrice ? (
                          <MoneyText amount={row.financialTotal} currency={row.currency} />
                        ) : (
                          <Badge variant="outline" className="text-xs text-warning bg-warning/10 border-warning/20">بدون سعر</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-success font-medium">
                        <MoneyText amount={row.financialPaid} currency={row.currency} />
                      </TableCell>
                      <TableCell className="text-danger font-medium">
                        <MoneyText amount={row.financialRemaining} currency={row.currency} />
                      </TableCell>
                      <TableCell>
                        {row.paymentMethod ? (
                          <Badge variant="outline" className="text-xs">
                            {row.paymentMethod}
                          </Badge>
                        ) : (
                          <span className="text-text-muted text-sm">غير محدد</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              </div>

              {/* Mobile Card View */}
              <div className="md:hidden space-y-3">
                {paginatedRows.map((row, index) => (
                  <Card key={index} className="rounded-xl border border-border bg-surface cursor-pointer hover:shadow" onClick={() => goToClientTasks(row)}>
                    <CardContent className="p-4 space-y-3">
                      {/* اسم العميل */}
                      <div className="flex items-start justify-between">
                        <div>
                          <h3 className="font-bold text-lg">{row.clientName}</h3>
                          {row.clientEmail && (
                            <p className="text-xs text-text-muted">{row.clientEmail}</p>
                          )}
                        </div>
                        <Badge className={cn('border-transparent text-xs', getStatusColor(row.status))}>
                          {getStatusText(row.status)}
                        </Badge>
                      </div>

                      {/* رقم الهاتف */}
                      <div className="flex items-center gap-2 text-sm">
                        <span className="text-text-muted">📱</span>
                        <span>{row.clientPhone}</span>
                      </div>

                      {/* المودريتور والمصمم */}
                      <div className="grid grid-cols-2 gap-2 text-sm">
                        <div>
                          <p className="text-text-muted text-xs">المودريتور</p>
                          <p className="font-medium">{row.moderatorName}</p>
                        </div>
                        <div>
                          <p className="text-text-muted text-xs">المصمم</p>
                          <p className="font-medium">{row.designerName}</p>
                        </div>
                      </div>

                      {/* تاريخ الرفع */}
                      <div className="flex items-center gap-2 text-sm">
                        <Calendar className="h-4 w-4 text-text-muted" />
                        <span><bdi className="tabular-nums">{formatDate(row.taskDate).replace(/[٠-٩]/g, (digit: string) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))}</bdi></span>
                      </div>

                      {/* الخدمات */}
                      {row.services.length > 0 && (
                        <div>
                          <p className="text-xs text-text-muted mb-1">الخدمات:</p>
                          <div className="flex flex-wrap gap-1">
                            {row.services.slice(0, 2).map((service, idx) => (
                              <Badge key={idx} variant="secondary" className="text-xs">
                                {service.type}
                              </Badge>
                            ))}
                            {row.services.length > 2 && (
                              <Badge variant="secondary" className="text-xs">
                                +<bdi className="tabular-nums">{fmtNumber(row.services.length - 2)}</bdi>
                              </Badge>
                            )}
                          </div>
                        </div>
                      )}

                      {/* المبالغ المالية */}
                      <div className="grid grid-cols-3 gap-2 text-sm pt-2 border-t border-border keep-grid">
                        <div>
                          <p className="text-xs text-text-muted">الكلي</p>
                          <p className="font-bold tabular-nums">
                            {row.hasPrice ? <MoneyText amount={row.financialTotal} currency={row.currency} /> : 'بدون سعر'}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-text-muted">المدفوع</p>
                          <p className="font-bold text-success"><MoneyText amount={row.financialPaid} currency={row.currency} /></p>
                        </div>
                        <div>
                          <p className="text-xs text-text-muted">المتبقي</p>
                          <p className="font-bold text-danger"><MoneyText amount={row.financialRemaining} currency={row.currency} /></p>
                        </div>
                      </div>

                      {/* طريقة الدفع */}
                      {row.paymentMethod && (
                        <div className="flex items-center gap-2 text-sm">
                          <Wallet className="h-4 w-4 text-text-muted" />
                          <span className="text-text-muted">طريقة الدفع:</span>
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
                            className="flex-1 min-w-0 text-xs border-border text-text hover:bg-surface/80"
                          >
                            <ImageIcon className="h-3 w-3 me-1" />
                            دفع 1 (<bdi className="tabular-nums">{fmtNumber(row.payment1Urls.length)}</bdi>)
                          </Button>
                        )}
                        {row.payment2Urls.length > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.payment2Urls, 'صور الدفع الثاني'); }}
                            className="flex-1 min-w-0 text-xs border-border text-text hover:bg-surface/80"
                          >
                            <ImageIcon className="h-3 w-3 me-1" />
                            دفع 2 (<bdi className="tabular-nums">{fmtNumber(row.payment2Urls.length)}</bdi>)
                          </Button>
                        )}
                        {row.deliveryUrls.length > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); openImageModal(row.deliveryUrls, 'ملفات التسليم'); }}
                            className="flex-1 min-w-0 text-xs border-border text-text hover:bg-surface/80"
                          >
                            <FileText className="h-3 w-3 me-1" />
                            ملفات (<bdi className="tabular-nums">{fmtNumber(row.deliveryUrls.length)}</bdi>)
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
              <ChevronRight className="h-4 w-4 ms-1" />
              السابق
            </Button>
            <span className="text-sm text-text-muted px-3">
              <bdi className="tabular-nums">{fmtNumber(currentPage)}</bdi> / <bdi className="tabular-nums">{fmtNumber(totalPages)}</bdi>
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
            >
              التالي
              <ChevronLeft className="h-4 w-4 me-1" />
            </Button>
          </div>
        </div>
      )}

      {/* Results count */}
      <p className="text-center text-sm text-text-muted">
        عرض <bdi className="tabular-nums">{fmtNumber(paginatedRows.length)}</bdi> من <bdi className="tabular-nums">{fmtNumber(totalMatched)}</bdi> مهمة
      </p>

      {/* Image Modal */}
      <Dialog open={imageModalOpen} onOpenChange={setImageModalOpen}>
        <DialogContent className="border-border bg-surface text-text max-w-[95vw] sm:max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{modalTitle}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {selectedImages.map((url, index) => (
              <div key={index} className="relative">
                <img
                  src={url}
                  alt={`${modalTitle} ${index + 1}`}
                  className="w-full h-auto rounded-lg border border-border"
                />
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="absolute top-2 end-2 bg-surface/90 hover:bg-surface p-2 rounded-lg shadow-md transition-colors"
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
