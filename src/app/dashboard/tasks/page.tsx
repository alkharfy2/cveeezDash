'use client';

import { MoneyText } from '@/components/ds';
import { useState, useMemo, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, where, orderBy, getDocs, limit as fbLimit } from 'firebase/firestore';
import { useTaskList, requestTaskList } from '@/hooks/use-task-list';
import {
  Search,
  Calendar,
  CalendarDays,
  Phone,
  Mail,
  Briefcase,
  Grid3x3,
  List,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  X,
  Upload,
  MessageCircle,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { filterActiveUsers } from '@/lib/users';
import type { TaskListFilters, TaskListPage } from '@/lib/task-list';
import { assertListSelectionScope } from '@/lib/task-list';
import type { Task, TaskPriority, PaymentStatus } from '@/lib/types';
import { effectiveDueMs } from '@/lib/sla';
import Link from 'next/link';
import { useBulkOperations } from '@/hooks/use-bulk-operations';
import { BulkOperationsToolbar } from '@/components/tasks/BulkOperationsToolbar';
import { Checkbox } from '@/components/ui/checkbox';
import { FloatingActionButton } from '@/components/ui/floating-action-button';

// Ø¯Ø§Ù„Ø© Ù„Ù„Ø­ØµÙˆÙ„ Ø¹Ù„Ù‰ Ù„ÙˆÙ† الحالة
const STATUS_METADATA: Record<string, { color: string; label: string }> = {
  new: { color: 'bg-info', label: 'جديد' },
  in_progress: { color: 'bg-warning', label: 'قيد التنفيذ' },
  submitted: { color: 'bg-info', label: 'تم التسليم' },
  to_review: { color: 'bg-success', label: 'قيد المراجعة' },
  done: { color: 'bg-success', label: 'مكتمل' },
  cancelled: { color: 'bg-text-muted', label: 'ملغاة' },
  revision: { color: 'bg-danger', label: 'مطلوب تعديل' },
  rejected: { color: 'bg-danger', label: 'مرفوض' },
};

const PRIORITY_METADATA: Record<TaskPriority, { color: string; label: string }> = {
  low: { color: 'bg-surface text-text', label: 'منخفضة' },
  medium: { color: 'bg-warning/10 text-warning', label: 'متوسطة' },
  high: { color: 'bg-danger/10 text-danger', label: 'عاجلة' },
};

const PAYMENT_METADATA: Record<PaymentStatus, { color: string; label: string }> = {
  unpaid: { color: 'bg-danger/10 text-danger', label: 'غير مدفوعة' },
  partial: { color: 'bg-warning/10 text-warning', label: 'مدفوع جزئياً' },
  paid: { color: 'bg-success/10 text-success', label: 'مدفوعة' },
};

const getStatusColor = (status: string) => STATUS_METADATA[status]?.color || 'bg-text-muted';

const getStatusText = (status: string) => STATUS_METADATA[status]?.label || status;

const formatDate = (date: any) => {
  if (!date) return 'غير محدد';
  const d = date.toDate ? date.toDate() : new Date(date);
  return d.toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

const getDateValue = (date: any) => {
  if (!date) return 0;
  const d = date.toDate ? date.toDate() : new Date(date);
  return d.getTime();
};

// The list filtered/sorted/displayed the RAW stored dueDate while the detail page uses
// effectiveDueMs (LinkedIn = 10-day SLA derived from taskDate; the stored value on older
// tasks is capped at the 72h dropdown). Same deadline everywhere now.
const dueMsOf = (task: Task) =>
  effectiveDueMs({ dueDate: task.dueDate, taskDate: task.taskDate, services: task.services }) ?? 0;

export default function MyTasksPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();
  const searchParams = useSearchParams();

  // الحالة
  const [searchQuery, setSearchQuery] = useState('');
  const [jobTitleFilter, setJobTitleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<string[]>([]);
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority[]>([]);
  const [paymentFilter, setPaymentFilter] = useState<PaymentStatus[]>([]);
  const [unlinkedOnly, setUnlinkedOnly] = useState(false);
  const [designerFilter, setDesignerFilter] = useState<string>('all');
  const [moderatorFilter, setModeratorFilter] = useState<string>('all');
  const [feedbackFilter, setFeedbackFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [sortBy, setSortBy] = useState<'created_desc' | 'due_asc' | 'due_desc' | 'priority' | 'remaining_desc'>('created_desc');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 12;

  useEffect(() => {
    const clientIdParam = searchParams?.get('clientId')?.trim().slice(0, 200);
    const clientPhoneParam = searchParams?.get('clientPhone')?.trim().slice(0, 50);
    const clientEmailParam = searchParams?.get('clientEmail')?.trim().slice(0, 200);
    const clientNameParam = searchParams?.get('clientName')?.trim().slice(0, 200);
    const q = clientIdParam || clientPhoneParam || clientEmailParam || clientNameParam;
    if (q) {
      setSearchQuery(q);
      setCurrentPage(1);
    }
    // تنبيه لوحة التحكم: عرض المهام المدفوعة غير المربوطة برسالة دفع فقط
    if (searchParams?.get('unlinked') === '1') {
      setUnlinkedOnly(true);
      setCurrentPage(1);
    }
    // الصفحة الرئيسية بتعدّ الشهر بس — نفس النافذة هنا عشان الرقم اللي اتضغط عليه هو اللي يظهر
    const createdFromParam = searchParams?.get('createdFrom');
    if (createdFromParam && /^\d{4}-\d{2}-\d{2}$/.test(createdFromParam)) {
      setCreatedFrom(createdFromParam);
      setCurrentPage(1);
    }
  }, [searchParams]);

  // Bulk Operations
  const bulkOps = useBulkOperations('tasks');
  const [readingSelection, setReadingSelection] = useState(false);

  // ØªØ­Ù…ÙŠÙ„ Ø§Ù„Ù…Ù‡Ø§Ù… Ø­Ø³Ø¨ Ø§Ù„Ø¯ÙˆØ±
  const taskFilters: TaskListFilters = useMemo(() => ({
    searchQuery, jobTitleFilter, statusFilter, priorityFilter, paymentFilter, unlinkedOnly,
    designerFilter, moderatorFilter, feedbackFilter, sortBy,
    dateFromMs: dateFrom ? new Date(dateFrom).setHours(0, 0, 0, 0) : undefined,
    dateToMs: dateTo ? new Date(dateTo).setHours(23, 59, 59, 999) : undefined,
    createdFromMs: createdFrom ? new Date(createdFrom).setHours(0, 0, 0, 0) : undefined,
    createdToMs: createdTo ? new Date(createdTo).setHours(23, 59, 59, 999) : undefined,
  }), [searchQuery, jobTitleFilter, statusFilter, priorityFilter, paymentFilter, unlinkedOnly,
    designerFilter, moderatorFilter, feedbackFilter, sortBy, dateFrom, dateTo, createdFrom, createdTo]);
  const { data: list, loading, error: listError, refreshing, refresh, isCurrent } = useTaskList<TaskListPage>(
    'tasks', taskFilters, user?.uid && user.role ? user.uid + ':' + user.role : null, currentPage, itemsPerPage,
  );
  const users = list?.users || [];
  const designers = filterActiveUsers(users.filter(u => u.role === 'designer'));
  const moderators = filterActiveUsers(users.filter(u => u.role === 'moderator'));
  const canFilterAssignments = user?.role === 'admin' || user?.role === 'team_leader' || user?.role === 'moderator' || user?.role === 'designer_manager' || user?.role === 'moderator_manager';
  const paginatedTasks = list?.items || [];
  const totalMatched = list?.totalMatched || 0;
  const totalPages = list?.totalPages || 1;
  const stats: Record<string, number> = list?.stats || { total: 0 };
  const financialTotals = list?.financialTotals || { total: 0, remaining: 0 };
  const filteredSummary = list?.filteredSummary || { clients: 0, new: 0, in_progress: 0, done: 0 };
  const selectionKey = JSON.stringify({ uid: user?.uid, role: user?.role, filters: taskFilters });
  const selectionScope = useRef({ key: selectionKey, version: 0 });
  if (selectionScope.current.key !== selectionKey) {
    selectionScope.current = { key: selectionKey, version: selectionScope.current.version + 1 };
  }
  const selectionBlocked = !isCurrent || refreshing || readingSelection || bulkOps.isProcessing;
  // Keep selections across pages, but never carry them into another filter/account scope.
  useEffect(() => { bulkOps.deselectAll(); }, [selectionKey, bulkOps.deselectAll]);

  useEffect(() => { setCurrentPage(1); }, [taskFilters]);
  useEffect(() => {
    if (isCurrent && list && list.page !== currentPage) setCurrentPage(list.page);
  }, [list, currentPage, isCurrent]);

  const selectAllResults = async () => {
    if (!isCurrent) throw new Error('استنى تحديث القائمة');
    const startedScope = String(selectionScope.current.version);
    setReadingSelection(true);
    try {
      const result = await requestTaskList<{ ids: string[] }>({ view: 'tasks', filters: taskFilters, mode: 'ids' });
      assertListSelectionScope(startedScope, String(selectionScope.current.version));
      return result.ids;
    } finally { setReadingSelection(false); }
  };
  const loadExportTasks = async () => {
    if (!isCurrent) throw new Error('استنى تحديث القائمة');
    const startedScope = String(selectionScope.current.version);
    setReadingSelection(true);
    try {
      const result = await requestTaskList<{ items: Task[] }>({
        view: 'tasks', filters: taskFilters, mode: 'selected', selectedIds: [...bulkOps.selectedIds],
      });
      assertListSelectionScope(startedScope, String(selectionScope.current.version));
      return result.items;
    } finally { setReadingSelection(false); }
  };

  const filtersActive = useMemo(
    () =>
      Boolean(
        searchQuery.trim() ||
          statusFilter.length > 0 ||
          priorityFilter.length > 0 ||
          paymentFilter.length > 0 ||
          unlinkedOnly ||
          designerFilter !== 'all' ||
          moderatorFilter !== 'all' ||
          feedbackFilter !== 'all' ||
          jobTitleFilter.trim() ||
          dateFrom ||
          dateTo ||
          createdFrom ||
          createdTo
      ),
    [searchQuery, statusFilter, priorityFilter, paymentFilter, unlinkedOnly, designerFilter, moderatorFilter, feedbackFilter, jobTitleFilter, dateFrom, dateTo, createdFrom, createdTo]
  );

  if (loading || !user) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-full" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-24 text-start text-text">
      {/* Header */}
      <div>
        <h1 className="text-2xl sm:text-3xl font-headline font-bold">المهام</h1>
        <p className="text-sm sm:text-base text-muted-foreground">إدارة ومتابعة جميع المهام مع فلاتر وفرز أسرع.</p>
      </div>

      <div className="flex items-center gap-3">
        <Button variant="outline" size="sm" onClick={() => { void refresh(); }} disabled={refreshing}>
          {refreshing ? 'جاري التحديث…' : 'تحديث القائمة'}
        </Button>
        {listError && <p role="alert" className="text-sm text-danger">{listError}</p>}
      </div>

      {/* تنبيه: عرض المهام غير المربوطة برسالة دفع فقط */}
      {unlinkedOnly && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2">
          <span className="text-sm text-danger">
            ⚠️ عرض المهام بمبلغ مدفوع غير مربوطة برسالة دفع فقط
          </span>
          <button
            onClick={() => setUnlinkedOnly(false)}
            className="text-xs text-danger underline hover:text-danger whitespace-nowrap"
          >
            عرض كل المهام
          </button>
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        <Card>
          <CardContent className="pt-4 sm:pt-6">
            <div className="text-center">
              <p className="text-2xl sm:text-3xl font-bold">{stats.total}</p>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1">إجمالي المهام</p>
            </div>
          </CardContent>
        </Card>

        {['new', 'in_progress', 'submitted', 'to_review', 'done', 'cancelled'].map((status) => (
          <Card key={status}>
            <CardContent className="pt-4 sm:pt-6">
              <div className="text-center">
                <p
                  className={cn(
                    'text-2xl sm:text-3xl font-bold',
                    status === 'done' && 'text-green-600',
                    status === 'cancelled' && 'text-gray-500',
                    status === 'in_progress' && 'text-yellow-600'
                  )}
                >
                  {stats[status] || 0}
                </p>
                <p className="text-xs sm:text-sm text-muted-foreground mt-1">{getStatusText(status)}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Bulk Operations Toolbar */}
      {bulkOps.isSelecting && (
        <BulkOperationsToolbar 
          bulkOps={bulkOps} 
          totalItems={totalMatched}
          visibleIds={paginatedTasks.map((t) => t.id)}
          tasks={paginatedTasks}
          selectAllResults={selectAllResults}
          loadExportTasks={loadExportTasks}
          disabled={selectionBlocked}
          selectionRevision={String(list?.generatedAt || '')}
          onChanged={() => { void refresh(); }}
          designers={designers.map(d => ({ id: d.id, name: d.name }))}
        />
      )}

      {filtersActive && (
        <Card className="border-border bg-surface text-text">
          <CardHeader className="pb-2">
            <CardTitle className="text-lg">ملخص التصفية الحالية</CardTitle>
            <p className="text-sm text-text-muted">الأرقام التالية تعكس النتائج وفق التصفية المختارة.</p>
          </CardHeader>
          <CardContent className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="p-3 sm:p-4 rounded-lg border bg-muted/50">
              <p className="text-sm text-muted-foreground">إجمالي العملاء وفق التصفية</p>
              <p className="text-2xl font-bold mt-1">{filteredSummary.clients}</p>
            </div>
            <div className="p-3 sm:p-4 rounded-lg border bg-muted/50">
              <p className="text-sm text-muted-foreground">جديد وفق التصفية</p>
              <p className="text-2xl font-bold mt-1">{filteredSummary.new}</p>
            </div>
            <div className="p-3 sm:p-4 rounded-lg border bg-muted/50">
              <p className="text-sm text-muted-foreground">قيد التنفيذ وفق التصفية</p>
              <p className="text-2xl font-bold mt-1">{filteredSummary.in_progress}</p>
            </div>
            <div className="p-3 sm:p-4 rounded-lg border bg-muted/50">
              <p className="text-sm text-muted-foreground">مكتمل وفق التصفية</p>
              <p className="text-2xl font-bold mt-1">{filteredSummary.done}</p>
            </div>
            <div className="p-3 sm:p-4 rounded-lg border bg-muted/50">
              <p className="text-sm text-muted-foreground">إجمالي الإيرادات (وفق التصفية)</p>
              <p className="text-2xl font-bold mt-1"><MoneyText amount={Math.round(financialTotals.total)} /></p>
            </div>
            <div className="p-3 sm:p-4 rounded-lg border bg-muted/50">
              <p className="text-sm text-muted-foreground">المتبقي (وفق التصفية)</p>
              <p className="text-2xl font-bold mt-1"><MoneyText amount={Math.round(financialTotals.remaining)} /></p>
            </div>
          </CardContent>
        </Card>
      )}

      <Card className="border-border bg-surface text-text">
        <CardContent className="pt-4 sm:pt-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-3 sm:p-4 rounded-lg border bg-muted/50">
              <p className="text-sm text-muted-foreground">إجمالي المبالغ (وفق التصفية)</p>
              <p className="text-2xl font-bold mt-1"><MoneyText amount={Math.round(financialTotals.total)} /></p>
            </div>
            <div className="p-3 sm:p-4 rounded-lg border bg-muted/50">
              <p className="text-sm text-muted-foreground">المتبقي (وفق التصفية)</p>
              <p className="text-2xl font-bold mt-1"><MoneyText amount={Math.round(financialTotals.remaining)} /></p>
            </div>
          </div>
        </CardContent>
      </Card>
      {/* Filters */}
      <Card>
        <CardContent className="pt-4 sm:pt-6 space-y-3 sm:space-y-4">
          {/* Search inputs */}
          <div className="grid grid-cols-1 gap-3">
            <div className="relative">
              <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted" />
              <Input
                placeholder="ابحث بالاسم، الهاتف..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="bg-surface border-border text-text ps-10 h-10 sm:h-11 text-base"
              />
            </div>

            <div className="relative">
              <Briefcase className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted" />
              <Input
                placeholder="بحث بالمسمى الوظيفي"
                value={jobTitleFilter}
                onChange={(e) => { setJobTitleFilter(e.target.value); setCurrentPage(1); }}
                className="bg-surface border-border text-text ps-10 h-10 sm:h-11 text-base"
              />
            </div>
          </div>

          {/* Toggle Chip Filters */}
          <div className="space-y-3">
            {/* حالة المهمة */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-text-muted ms-1">الحالة:</span>
              {Object.entries(STATUS_METADATA).map(([value, meta]) => {
                const active = statusFilter.includes(value);
                return (
                  <button
                    key={value}
                    onClick={() => {
                      setStatusFilter(prev => active ? prev.filter(v => v !== value) : [...prev, value]);
                      setCurrentPage(1);
                    }}
                    className={cn(
                      'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-150 border select-none',
                      active
                        ? `${meta.color} text-primary-foreground border-transparent shadow-sm`
                        : 'bg-surface text-text-muted border-border hover:bg-surface/80 hover:text-text'
                    )}
                  >
                    {!active && <span className={cn('w-1.5 h-1.5 rounded-full', meta.color)} />}
                    {meta.label}
                    {active && <span className="text-primary-foreground/80 text-[10px]">✕</span>}
                  </button>
                );
              })}
              {statusFilter.length > 0 && (
                <button onClick={() => { setStatusFilter([]); setCurrentPage(1); }} className="text-[10px] text-text-muted hover:text-primary underline me-1">مسح الكل</button>
              )}
            </div>

            {/* الأولوية + حالة الدفع + الترتيب */}
            <div className="flex flex-wrap items-center gap-4">
              {/* الأولوية */}
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-text-muted ms-1">الأولوية:</span>
                {(Object.entries(PRIORITY_METADATA) as [TaskPriority, { color: string; label: string }][]).map(([value, meta]) => {
                  const active = priorityFilter.includes(value);
                  const activeColors: Record<string, string> = {
                    high: 'bg-danger/15 text-danger border-danger/40 font-semibold',
                    medium: 'bg-warning/15 text-warning border-warning/40 font-semibold',
                    low: 'bg-surface-muted text-text border-border font-semibold',
                  };
                  const dotColors: Record<string, string> = {
                    high: 'bg-danger',
                    medium: 'bg-warning',
                    low: 'bg-text-muted',
                  };
                  return (
                    <button
                      key={value}
                      onClick={() => {
                        setPriorityFilter(prev => active ? prev.filter(v => v !== value) : [...prev, value]);
                        setCurrentPage(1);
                      }}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-150 border select-none',
                        active
                          ? `${activeColors[value]} shadow-sm`
                          : 'bg-surface text-text-muted border-border hover:bg-surface/80 hover:text-text'
                      )}
                    >
                      {!active && <span className={cn('w-1.5 h-1.5 rounded-full', dotColors[value])} />}
                      {meta.label}
                      {active && <span className="opacity-80 text-[10px]">✕</span>}
                    </button>
                  );
                })}
              </div>

              <div className="hidden sm:block w-px h-5 bg-border" />

              {/* حالة الدفع */}
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-text-muted ms-1">الدفع:</span>
                {(Object.entries(PAYMENT_METADATA) as [PaymentStatus, { color: string; label: string }][]).map(([value, meta]) => {
                  const active = paymentFilter.includes(value);
                  const activeColors: Record<string, string> = {
                    unpaid: 'bg-danger/15 text-danger border-danger/40 font-semibold',
                    partial: 'bg-warning/15 text-warning border-warning/40 font-semibold',
                    paid: 'bg-success/15 text-success border-success/40 font-semibold',
                  };
                  const dotColors: Record<string, string> = {
                    unpaid: 'bg-danger',
                    partial: 'bg-warning',
                    paid: 'bg-success',
                  };
                  return (
                    <button
                      key={value}
                      onClick={() => {
                        setPaymentFilter(prev => active ? prev.filter(v => v !== value) : [...prev, value]);
                        setCurrentPage(1);
                      }}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-150 border select-none',
                        active
                          ? `${activeColors[value]} shadow-sm`
                          : 'bg-surface text-text-muted border-border hover:bg-surface/80 hover:text-text'
                      )}
                    >
                      {!active && <span className={cn('w-1.5 h-1.5 rounded-full', dotColors[value])} />}
                      {meta.label}
                      {active && <span className="opacity-80 text-[10px]">✕</span>}
                    </button>
                  );
                })}
              </div>

              <div className="hidden sm:block w-px h-5 bg-border" />

              {/* ترتيب */}
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-text-muted ms-1">الترتيب:</span>
                <Select value={sortBy} onValueChange={(v) => setSortBy(v as any)}>
                  <SelectTrigger className="bg-surface border-border text-text h-8 text-xs border-dashed w-auto gap-1 px-3 rounded-full">
                    <SelectValue placeholder="ترتيب النتائج" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="created_desc">الأحدث أولاً</SelectItem>
                    <SelectItem value="due_asc">الأقرب استحقاقاً</SelectItem>
                    <SelectItem value="due_desc">الأبعد استحقاقاً</SelectItem>
                    <SelectItem value="priority">الأولوية (عالي → منخفض)</SelectItem>
                    <SelectItem value="remaining_desc">المتبقي المالي</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          {/* View mode buttons */}
          <div className="flex flex-wrap gap-2 sm:gap-3 justify-between items-center">
            <div className="flex gap-2">
              <Button
                variant={viewMode === 'grid' ? 'default' : 'outline'}
                size="icon"
                onClick={() => setViewMode('grid')}
                className="h-10 w-10 sm:h-11 sm:w-11"
              >
                <Grid3x3 className="h-4 w-4 sm:h-5 sm:w-5" />
              </Button>
              <Button
                variant={viewMode === 'table' ? 'default' : 'outline'}
                size="icon"
                onClick={() => setViewMode('table')}
                className="h-10 w-10 sm:h-11 sm:w-11"
              >
                <List className="h-4 w-4 sm:h-5 sm:w-5" />
              </Button>
            </div>

            {!bulkOps.isSelecting && (
              <Button
                variant="outline"
                onClick={bulkOps.toggleSelectMode}
                disabled={selectionBlocked}
                className="whitespace-nowrap h-10 sm:h-11 text-sm sm:text-base px-3 sm:px-4"
              >
                تحديد متعدد
              </Button>
            )}
          </div>

          {/* Date filters */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {/* Due Date Range */}
            <div className="rounded-xl border border-border/60 bg-surface/20 p-3">
              <div className="flex items-center justify-between mb-2.5">
                <div className="flex items-center gap-1.5">
                  <CalendarDays className="h-3.5 w-3.5 text-info" />
                  <span className="text-xs font-medium text-text-muted">تاريخ الاستحقاق</span>
                </div>
                {(dateFrom || dateTo) && (
                  <button
                    onClick={() => { setDateFrom(''); setDateTo(''); setCurrentPage(1); }}
                    className="text-[10px] text-text-muted hover:text-danger transition-colors flex items-center gap-0.5"
                  >
                    <X className="h-3 w-3" />
                    مسح
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <div className="flex-1 relative min-w-0">
                  <Input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => { setDateFrom(e.target.value); setCurrentPage(1); }}
                    className="h-9 text-sm bg-surface/60 border-border/40 rounded-lg pe-2 ps-2 text-text w-full"
                    placeholder="من"
                  />
                </div>
                <ArrowLeft className="h-3.5 w-3.5 text-text-muted/50 shrink-0" />
                <div className="flex-1 relative min-w-0">
                  <Input
                    type="date"
                    value={dateTo}
                    onChange={(e) => { setDateTo(e.target.value); setCurrentPage(1); }}
                    className="h-9 text-sm bg-surface/60 border-border/40 rounded-lg pe-2 ps-2 text-text w-full"
                    placeholder="إلى"
                  />
                </div>
              </div>
            </div>

            {/* Created Date Range */}
            <div className="rounded-xl border border-border/60 bg-surface/20 p-3">
              <div className="flex items-center justify-between mb-2.5">
                <div className="flex items-center gap-1.5">
                  <Upload className="h-3.5 w-3.5 text-primary" />
                  <span className="text-xs font-medium text-text-muted">تاريخ الرفع</span>
                </div>
                {(createdFrom || createdTo) && (
                  <button
                    onClick={() => { setCreatedFrom(''); setCreatedTo(''); setCurrentPage(1); }}
                    className="text-[10px] text-text-muted hover:text-danger transition-colors flex items-center gap-0.5"
                  >
                    <X className="h-3 w-3" />
                    مسح
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <div className="flex-1 relative min-w-0">
                  <Input
                    type="date"
                    value={createdFrom}
                    onChange={(e) => { setCreatedFrom(e.target.value); setCurrentPage(1); }}
                    className="h-9 text-sm bg-surface/60 border-border/40 rounded-lg pe-2 ps-2 text-text w-full"
                    placeholder="من"
                  />
                </div>
                <ArrowLeft className="h-3.5 w-3.5 text-text-muted/50 shrink-0" />
                <div className="flex-1 relative min-w-0">
                  <Input
                    type="date"
                    value={createdTo}
                    onChange={(e) => { setCreatedTo(e.target.value); setCurrentPage(1); }}
                    className="h-9 text-sm bg-surface/60 border-border/40 rounded-lg pe-2 ps-2 text-text w-full"
                    placeholder="إلى"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Designer & Moderator filters */}
          {canFilterAssignments && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select value={designerFilter} onValueChange={(v) => { setDesignerFilter(v); setCurrentPage(1); }}>
                <SelectTrigger className="bg-surface border-border text-text h-10 sm:h-11 text-sm sm:text-base">
                  <SelectValue placeholder="المصمم" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">كل المصممين</SelectItem>
                  {designers.map((designer) => (
                    <SelectItem key={designer.uid} value={designer.uid}>
                      {designer.name || designer.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={moderatorFilter} onValueChange={(v) => { setModeratorFilter(v); setCurrentPage(1); }}>
                <SelectTrigger className="bg-surface border-border text-text h-10 sm:h-11 text-sm sm:text-base">
                  <SelectValue placeholder="المراجع" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">كل المراجعين</SelectItem>
                  {moderators.map((moderator) => (
                    <SelectItem key={moderator.uid} value={moderator.uid}>
                      {moderator.name || moderator.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Feedback Filter */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 sm:gap-3">
            <Select value={feedbackFilter} onValueChange={(v) => { setFeedbackFilter(v); setCurrentPage(1); }}>
              <SelectTrigger className="bg-surface border-border text-text h-10 sm:h-11 text-sm sm:text-base">
                <SelectValue placeholder="تقييم الخدمة" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل التقييمات</SelectItem>
                <SelectItem value="excellent">⭐ ممتاز</SelectItem>
                <SelectItem value="good">👍 جيد</SelectItem>
                <SelectItem value="poor">👎 ضعيف</SelectItem>
                <SelectItem value="none">بدون تقييم</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* المهام */}
      {paginatedTasks.length === 0 ? (
        <Card className="border-border bg-surface text-text">
          <CardContent className="py-8 sm:py-12 text-center text-text-muted">
            <p className="text-sm sm:text-base">لا توجد مهام</p>
          </CardContent>
        </Card>
      ) : viewMode === 'grid' ? (
        // Grid View
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {paginatedTasks.map((task) => (
            <div key={task.id} className="relative">
              {bulkOps.isSelecting && (
                <div className="absolute top-3 left-3 z-10">
                  <Checkbox
                    checked={bulkOps.selectedIds.has(task.id)}
                    disabled={selectionBlocked}
                    onCheckedChange={() => { if (!selectionBlocked) bulkOps.toggleSelect(task.id); }}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              )}
              <Link href={bulkOps.isSelecting ? '#' : `/dashboard/tasks/${task.id}`}>
                <Card
                  className={cn(
                    'bg-surface border-border text-text bg-surface border-border text-text group rounded-2xl border border-border bg-surface text-text shadow-sm transition-all hover:shadow-md hover:border-border/80 flex flex-col justify-between cursor-pointer h-full active:scale-[0.98] touch-manipulation',
                    bulkOps.isSelecting && bulkOps.selectedIds.has(task.id) && 'ring-2 ring-primary'
                  )}
                  onClick={(e) => {
                    if (bulkOps.isSelecting) {
                      e.preventDefault();
                      if (!selectionBlocked) bulkOps.toggleSelect(task.id);
                    }
                  }}
                >
                  <CardHeader className="p-3 sm:p-4 pb-2 sm:pb-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className={cn('flex-1 min-w-0', bulkOps.isSelecting && 'me-8')}>
                        <CardTitle className="text-base sm:text-lg truncate">{task.clientName}</CardTitle>
                        <p className="text-xs sm:text-sm text-text-muted mt-1">
                          #{task.taskId?.slice(-8)}
                        </p>
                      </div>
                      <Badge className={cn('text-xs shrink-0', getStatusColor(task.status))}>
                        {getStatusText(task.status)}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap gap-1 sm:gap-2 mt-2">
                      {task.priority && (
                        <Badge variant="secondary" className={cn('text-xs', PRIORITY_METADATA[task.priority]?.color)}>
                          {PRIORITY_METADATA[task.priority]?.label}
                        </Badge>
                      )}
                      <Badge
                        variant="secondary"
                        className={cn('text-xs', PAYMENT_METADATA[(task.paymentStatus || 'unpaid') as PaymentStatus]?.color)}
                      >
                        {PAYMENT_METADATA[(task.paymentStatus || 'unpaid') as PaymentStatus]?.label}
                      </Badge>
                      {/* علامة المهمة غير المربوطة برسالة SMS */}
                      {task.hasUnlinkedPayment && (
                        <Badge variant="destructive" className="bg-danger/10 text-danger border-danger/30 text-xs animate-pulse">
                          ⚠️ غير مربوطة
                        </Badge>
                      )}
                    </div>
                  </CardHeader>
                <CardContent className="p-3 sm:p-4 pt-0 space-y-2 sm:space-y-3">
                  <div className="flex items-center gap-2 text-xs sm:text-sm">
                    <Phone className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-text-muted shrink-0" />
                    <span className="truncate">{task.clientPhone}</span>
                  </div>

                  {task.clientEmail && (
                    <div className="flex items-center gap-2 text-xs sm:text-sm">
                      <Mail className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-text-muted shrink-0" />
                      <span className="truncate">{task.clientEmail}</span>
                    </div>
                  )}

                  {task.clientJobTitle && (
                    <div className="flex items-center gap-2 text-xs sm:text-sm">
                      <Briefcase className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-text-muted shrink-0" />
                      <span className="truncate">{task.clientJobTitle}</span>
                    </div>
                  )}

                  <div className="flex items-center gap-2 text-xs sm:text-sm">
                    <Calendar className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-text-muted shrink-0" />
                    <span>تاريخ الاستحقاق: {formatDate(dueMsOf(task) || null)}</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs sm:text-sm">
                    <Calendar className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-text-muted shrink-0" />
                    <span>تاريخ الرفع: {formatDate(task.createdAt)}</span>
                  </div>
                  <div className="flex items-center justify-between text-xs sm:text-sm">
                    <span className="text-text-muted">المبلغ الكامل</span>
                    <span className="font-semibold">{task.financialTotal} {task.financialCurrency}</span>
                  </div>
                  <div className="flex items-center justify-between text-xs sm:text-sm">
                          <span className="text-text-muted">المبلغ المتبقي</span>
                    <span className="font-semibold">{task.financialRemaining ?? 0} {task.financialCurrency}</span>
                  </div>

                  {task.services && task.services.length > 0 && (
                    <div className="pt-2 border-t">
                      <p className="text-xs text-text-muted mb-1.5 sm:mb-2">الخدمات:</p>
                      <div className="flex flex-wrap gap-1">
                        {task.services.slice(0, 2).map((service, idx) => (
                          <Badge key={idx} variant="secondary" className="text-xs">
                            {service.type}
                          </Badge>
                        ))}
                        {task.services.length > 2 && (
                          <Badge variant="secondary" className="text-xs">
                            +{task.services.length - 2}
                          </Badge>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Client Feedback Rating */}
                  <div className="pt-2 border-t flex items-center justify-between">
                    <span className="text-xs text-text-muted">تقييم العميل:</span>
                    <div className="flex items-center gap-1">
                      <span className="text-sm">
                        {task.clientFeedback?.rating
                          ? (task.clientFeedback.rating >= 5 ? '⭐ ممتاز' : task.clientFeedback.rating >= 3 ? '👍 جيد' : '👎 ضعيف')
                          : '— لم يتم التقييم'}
                      </span>
                    </div>
                  </div>

                  {/* WhatsApp Conversation Button */}
                  <div className="pt-2 border-t">
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full text-xs gap-1.5 text-success border-success/30 hover:bg-success/10"
                      onClick={async (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        const phone = task.clientPhone || task.clientWhatsapp;
                        if (!phone) return;
                        const raw = phone.replace(/[^\d]/g, '');
                        const vars = new Set<string>();
                        vars.add(raw);
                        vars.add(`+${raw}`);
                        if (raw.startsWith('0')) vars.add(raw.substring(1));
                        const stripped = raw.startsWith('0') ? raw.substring(1) : raw;
                        if (!stripped.startsWith('20')) { vars.add(`20${stripped}`); vars.add(`+20${stripped}`); }
                        if (raw.length > 10) { const local = raw.slice(-10); vars.add(local); vars.add(`0${local}`); }
                        const variations = Array.from(vars).slice(0, 10);
                        const db = firestore;
                        if (!db) return;
                        const convRef = collection(db, 'whatsapp_conversations');
                        const snap = await getDocs(query(convRef, where('clientPhone', 'in', variations), fbLimit(1)));
                        if (!snap.empty) {
                          router.push(`/dashboard/whatsapp?conversation=${snap.docs[0].id}`);
                        }
                      }}
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      محادثة واتساب
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </Link>
          </div>
          ))}
        </div>
      ) : (
        // Table View
        <Card className="border-border bg-surface text-text">
          <CardContent className="p-0">
            {/* Desktop Table View */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-start">
                <thead className="border-b border-border bg-surface/50">
                  <tr>
                    {bulkOps.isSelecting && (
                      <th className="px-4 py-3 w-12">
                        <Checkbox
                          checked={paginatedTasks.length > 0 && paginatedTasks.every(task => bulkOps.selectedIds.has(task.id))}
                          disabled={selectionBlocked}
                          onCheckedChange={(checked) => {
                            if (selectionBlocked) return;
                            if (checked) {
                              bulkOps.selectAll([...bulkOps.selectedIds, ...paginatedTasks.map((t) => t.id)]);
                            } else {
                              const pageIds = new Set(paginatedTasks.map(t => t.id));
                              bulkOps.selectAll([...bulkOps.selectedIds].filter(id => !pageIds.has(id)));
                            }
                          }}
                        />
                      </th>
                    )}
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">العميل</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">التليفون</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">الخدمات</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">تاريخ الاستحقاق</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">الحالة</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">المبلغ / الدفع</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedTasks.map((task) => (
                    <tr
                      key={task.id}
                      onClick={() => {
                        if (bulkOps.isSelecting) {
                          if (!selectionBlocked) bulkOps.toggleSelect(task.id);
                        } else {
                          router.push(`/dashboard/tasks/${task.id}`);
                        }
                      }}
                      className={cn(
                        'border-b border-border hover:bg-primary/5 cursor-pointer transition-colors',
                        bulkOps.isSelecting && bulkOps.selectedIds.has(task.id) && 'bg-primary/10'
                      )}
                    >
                      {bulkOps.isSelecting && (
                        <td className="px-4 py-3">
                          <Checkbox
                            checked={bulkOps.selectedIds.has(task.id)}
                            disabled={selectionBlocked}
                            onCheckedChange={() => { if (!selectionBlocked) bulkOps.toggleSelect(task.id); }}
                            onClick={(e) => e.stopPropagation()}
                          />
                        </td>
                      )}
                      <td className="px-4 py-3">
                        <div>
                          <p className="font-medium">{task.clientName}</p>
                          <p className="text-sm text-text-muted">
                            #{task.taskId?.slice(-8)}
                          </p>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-sm">{task.clientPhone}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {task.services?.slice(0, 1).map((service, idx) => (
                            <Badge key={idx} variant="secondary" className="text-xs">
                              {service.type}
                            </Badge>
                          ))}
                          {task.services && task.services.length > 1 && (
                            <Badge variant="secondary" className="text-xs">
                              +{task.services.length - 1}
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-sm">{formatDate(dueMsOf(task) || null)}</td>
                      <td className="px-4 py-3">
                        <Badge className={cn('text-primary-foreground', getStatusColor(task.status))}>
                          {getStatusText(task.status)}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-sm font-medium">
                        <div className="flex flex-col gap-1">
                          <span>
                            {task.financialTotal} {task.financialCurrency}
                          </span>
                          <Badge
                            variant="secondary"
                            className={PAYMENT_METADATA[(task.paymentStatus || 'unpaid') as PaymentStatus]?.color}
                          >
                            {PAYMENT_METADATA[(task.paymentStatus || 'unpaid') as PaymentStatus]?.label}
                          </Badge>
                          {/* علامة المهمة غير المربوطة */}
                          {task.hasUnlinkedPayment && (
                            <Badge variant="destructive" className="bg-danger/10 text-danger border-danger/30 text-xs">
                              ⚠️ غير مربوطة
                            </Badge>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card View */}
            <div className="md:hidden divide-y">
              {paginatedTasks.map((task) => (
                <div
                  key={task.id}
                  onClick={() => {
                    if (bulkOps.isSelecting) {
                      if (!selectionBlocked) bulkOps.toggleSelect(task.id);
                    } else {
                      router.push(`/dashboard/tasks/${task.id}`);
                    }
                  }}
                  className={cn(
                    'p-3 sm:p-4 hover:bg-surface/50 cursor-pointer transition-colors active:bg-surface/70 touch-manipulation',
                    bulkOps.isSelecting && bulkOps.selectedIds.has(task.id) && 'bg-surface'
                  )}
                >
                  <div className="flex items-start gap-2 sm:gap-3">
                    {bulkOps.isSelecting && (
                      <Checkbox
                        checked={bulkOps.selectedIds.has(task.id)}
                        disabled={selectionBlocked}
                        onCheckedChange={() => { if (!selectionBlocked) bulkOps.toggleSelect(task.id); }}
                        onClick={(e) => e.stopPropagation()}
                        className="mt-1 h-5 w-5"
                      />
                    )}
                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <h3 className="font-semibold text-sm sm:text-base truncate">{task.clientName}</h3>
                          <p className="text-xs sm:text-sm text-text-muted">#{task.taskId?.slice(-8)}</p>
                        </div>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <Badge className={cn('text-primary-foreground text-[10px] sm:text-xs', getStatusColor(task.status))}>
                            {getStatusText(task.status)}
                          </Badge>
                          {task.priority && (
                            <Badge variant="secondary" className={cn('text-[10px] sm:text-xs', PRIORITY_METADATA[task.priority]?.color)}>
                              {PRIORITY_METADATA[task.priority]?.label}
                            </Badge>
                          )}
                          <Badge
                            variant="secondary"
                            className={cn('text-[10px] sm:text-xs', PAYMENT_METADATA[(task.paymentStatus || 'unpaid') as PaymentStatus]?.color)}
                          >
                            {PAYMENT_METADATA[(task.paymentStatus || 'unpaid') as PaymentStatus]?.label}
                          </Badge>
                          {/* علامة المهمة غير المربوطة */}
                          {task.hasUnlinkedPayment && (
                            <Badge variant="destructive" className="bg-danger/10 text-danger border-danger/30 text-[10px] sm:text-xs animate-pulse">
                              ⚠️ غير مربوطة
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 text-xs sm:text-sm text-text-muted">
                        <Phone className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" />
                        <span className="truncate">{task.clientPhone}</span>
                      </div>

                      <div className="flex flex-wrap gap-1">
                        {task.services?.slice(0, 2).map((service, idx) => (
                          <Badge key={idx} variant="secondary" className="text-[10px] sm:text-xs">
                            {service.type}
                          </Badge>
                        ))}
                        {task.services && task.services.length > 2 && (
                          <Badge variant="secondary" className="text-[10px] sm:text-xs">
                            +{task.services.length - 2}
                          </Badge>
                        )}
                      </div>

                      <div className="space-y-1.5 pt-2 border-t">
                        <div className="flex items-center gap-2 text-xs sm:text-sm text-text-muted">
                          <Calendar className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" />
                          <span>الاستحقاق: {formatDate(dueMsOf(task) || null)}</span>
                        </div>
                        <div className="flex items-center gap-2 text-xs sm:text-sm text-text-muted">
                          <Calendar className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" />
                          <span>الرفع: {formatDate(task.createdAt)}</span>
                        </div>
                        <div className="flex items-center justify-between text-xs sm:text-sm">
                          <span className="text-text-muted">المبلغ الكامل</span>
                          <span className="font-semibold">{task.financialTotal} {task.financialCurrency}</span>
                        </div>
                        <div className="flex items-center justify-between text-xs sm:text-sm">
                          <span className="text-text-muted">المتبقي</span>
                          <span className="font-semibold">{task.financialRemaining ?? 0} {task.financialCurrency}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex flex-col sm:flex-row items-center justify-center gap-2 pb-4">
          {/* Mobile: Simple prev/next with page number */}
          <div className="md:hidden flex items-center gap-1.5 sm:gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="h-9 px-2.5 sm:px-3 text-xs sm:text-sm"
            >
              <ChevronRight className="h-3.5 w-3.5 sm:h-4 sm:w-4 ms-0.5 sm:ms-1" />
              السابق
            </Button>
            <span className="text-xs sm:text-sm text-text-muted px-2 sm:px-3 min-w-[60px] text-center">
              {currentPage} / {totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
              className="h-9 px-2.5 sm:px-3 text-xs sm:text-sm"
            >
              التالي
              <ChevronLeft className="h-3.5 w-3.5 sm:h-4 sm:w-4 me-0.5 sm:me-1" />
            </Button>
          </div>

          {/* Desktop: Full pagination */}
          <div className="hidden md:flex items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>

            <div className="flex items-center gap-1">
              {Array.from({ length: Math.min(totalPages, 7) }, (_, i) => {
                let page;
                if (totalPages <= 7) {
                  page = i + 1;
                } else if (currentPage <= 4) {
                  page = i + 1;
                } else if (currentPage >= totalPages - 3) {
                  page = totalPages - 6 + i;
                } else {
                  page = currentPage - 3 + i;
                }
                return (
                  <Button
                    key={page}
                    variant={currentPage === page ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => setCurrentPage(page)}
                    className="w-10"
                  >
                    {page}
                  </Button>
                );
              })}
            </div>

            <Button
              variant="outline"
              size="icon"
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {/* Results count */}
      <p className="text-center text-sm text-text-muted">
        عرض {paginatedTasks.length} من {totalMatched} مهمة
      </p>

      {/* Floating Action Button (mobile) */}
      {(user?.role === 'admin' || user?.role === 'moderator' || user?.role === 'team_leader' || user?.role === 'designer_manager' || user?.role === 'moderator_manager') && (
        <FloatingActionButton
          href="/dashboard/create-task"
          label="إنشاء مهمة جديدة"
        />
      )}
    </div>
  );
}










