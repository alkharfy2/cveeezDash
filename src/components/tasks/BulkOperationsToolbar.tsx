'use client';

import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  CheckSquare,
  X,
  Trash2,
  Archive,
  Loader2,
  RefreshCw,
  UserPlus,
  Download,
  Flag,
  MoreHorizontal,
} from 'lucide-react';
import { BulkOperationsHook } from '@/hooks/use-bulk-operations';
import { useLanguage } from '@/contexts/LanguageContext';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Task } from '@/lib/types';
import { useToast } from '@/hooks/use-toast';

interface BulkOperationsToolbarProps {
  bulkOps: BulkOperationsHook;
  totalItems: number;
  visibleIds: string[];
  tasks?: Task[];
  designers?: { id: string; name: string }[];
  selectAllResults?: () => Promise<string[]>;
  loadExportTasks?: () => Promise<Task[]>;
  onChanged?: () => void;
  disabled?: boolean;
  selectionRevision?: string;
}

// Helper function to export tasks as CSV
const exportTasksToCSV = (tasks: Task[], selectedIds: Set<string>) => {
  const selectedTasks = tasks.filter(t => selectedIds.has(t.id));
  
  const statusLabels: Record<string, string> = {
    new: 'جديد',
    in_progress: 'قيد التنفيذ',
    submitted: 'تم التسليم',
    to_review: 'قيد المراجعة',
    done: 'مكتمل',
    cancelled: 'ملغي',
  };
  
  const headers = ['رقم المهمة', 'العميل', 'الهاتف', 'الحالة', 'الإجمالي', 'المدفوع', 'المتبقي', 'المصمم'];
  const rows = selectedTasks.map(t => [
    t.taskId || t.id,
    t.clientName || '',
    t.clientPhone || '',
    statusLabels[t.status] || t.status,
    t.financialTotal || 0,
    t.financialPaid || 0,
    t.financialRemaining || 0,
    (t as unknown as Record<string, unknown>).designerName as string || '-',
  ]);

  const csvCell = (value: unknown) => {
    const cell = String(value ?? '');
    return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
  };
  const csvContent = [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\n');

  const blob = new Blob(['\ufeff' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `tasks-export-${new Date().toISOString().split('T')[0]}.csv`;
  link.click();
  // Safari cancels the download if the blob URL is revoked in the same tick as click().
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export function BulkOperationsToolbar({
  bulkOps,
  totalItems,
  visibleIds,
  tasks = [],
  designers = [],
  selectAllResults,
  loadExportTasks,
  onChanged,
  disabled = false,
  selectionRevision,
}: BulkOperationsToolbarProps) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const [isReading, setIsReading] = useState(false);
  const [allResultIds, setAllResultIds] = useState<string[] | null>(null);
  const [selectedStatus, setSelectedStatus] = useState<string>('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false);
  const [showAssignDialog, setShowAssignDialog] = useState(false);
  const [selectedDesigner, setSelectedDesigner] = useState('');
  const [selectedPriority, setSelectedPriority] = useState<string>('');

  const {
    selectedIds,
    isSelecting,
    isProcessing,
    selectAll,
    deselectAll,
    toggleSelectMode,
    bulkUpdateStatus,
    bulkDelete,
    bulkArchive,
    bulkAssignDesigner,
    bulkUpdatePriority,
  } = bulkOps;

  const selectedCount = selectedIds.size;
  const resultCount = selectAllResults ? totalItems : visibleIds.length;
  const allVisibleSelected = selectAllResults ? !!allResultIds?.length && allResultIds.length === totalItems
    && allResultIds.length === selectedCount && allResultIds.every(id => selectedIds.has(id))
    : visibleIds.length > 0 && visibleIds.every(id => selectedIds.has(id));
  const isBusy = isProcessing || isReading || disabled;
  useEffect(() => { setAllResultIds(null); }, [selectionRevision]);

  const handleStatusChange = async () => {
    if (isBusy || !selectedStatus) return;
    const success = await bulkUpdateStatus(selectedStatus);
    onChanged?.();
    if (success) {
      setSelectedStatus('');
    }
  };

  const handleSelectAllVisible = async () => {
    if (isBusy) return;
    setIsReading(true);
    try {
      const ids = selectAllResults ? await selectAllResults() : visibleIds;
      setAllResultIds(ids); selectAll(ids);
    }
    catch (error) {
      toast({ variant: 'destructive', title: 'تعذّر تحديد النتائج', description: error instanceof Error ? error.message : 'حاول تاني' });
    } finally { setIsReading(false); }
  };

  const handleArchive = async () => {
    if (isBusy) return;
    const ok = await bulkArchive();
    onChanged?.();
    if (ok) setShowArchiveConfirm(false);
  };

  const handleDelete = async () => {
    if (isBusy) return;
    const ok = await bulkDelete();
    onChanged?.();
    if (ok) setShowDeleteConfirm(false);
  };

  const handleAssignDesigner = async () => {
    if (isBusy || !selectedDesigner) return;
    const designer = designers.find(d => d.id === selectedDesigner);
    if (designer) {
      const ok = await bulkAssignDesigner(designer.id, designer.name);
      onChanged?.();
      if (ok) {
        setShowAssignDialog(false);
        setSelectedDesigner('');
      }
    }
  };

  const handlePriorityChange = async () => {
    if (isBusy || !selectedPriority) return;
    await bulkUpdatePriority(selectedPriority);
    onChanged?.();
    setSelectedPriority('');
  };

  // Run once per selection; doing this during render repeats writes as processing state changes.
  useEffect(() => {
    if (selectedPriority) void handlePriorityChange();
  }, [selectedPriority]);

  const handleExportCSV = async () => {
    if (isBusy) return;
    setIsReading(true);
    try { exportTasksToCSV(loadExportTasks ? await loadExportTasks() : tasks, selectedIds); }
    catch (error) {
      toast({ variant: 'destructive', title: 'فشل التصدير', description: error instanceof Error ? error.message : 'حاول تاني' });
    } finally { setIsReading(false); }
  };

  if (!isSelecting) {
    return (
      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 sm:gap-3 p-3 sm:p-4 bg-muted/50 rounded-lg border">
        <Button
          variant="outline"
          size="sm"
          onClick={toggleSelectMode}
          className="gap-2 min-h-[40px]"
        >
          <CheckSquare className="h-4 w-4" />
          بدء تحديد متعدد
        </Button>
        <p className="text-xs sm:text-sm text-muted-foreground">
          اختر أكثر من عنصر لتنفيذ عمليات جماعية سريعة
        </p>
      </div>
    );
  }

  return (
    <div className="sticky top-0 z-10 bg-background border-b shadow-sm">
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 sm:gap-4 p-3 sm:p-4">
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          <Button
            variant="ghost"
            size="sm"
            onClick={toggleSelectMode}
            disabled={isBusy}
            className="min-h-[40px]"
          >
            <X className="h-4 w-4" />
          </Button>

          <div className="flex items-center gap-2 flex-wrap">
            <Badge variant="secondary" className="text-xs sm:text-sm">
              {selectedCount} محدد
            </Badge>

            {!allVisibleSelected && resultCount > 0 && (
              <Button
                variant="link"
                size="sm"
                onClick={handleSelectAllVisible}
                disabled={isBusy}
                className="h-auto p-0 text-[10px] sm:text-xs"
              >
                تحديد كل النتائج ({resultCount})
              </Button>
            )}

            {selectedCount > 0 && (
              <Button
                variant="link"
                size="sm"
                onClick={deselectAll}
                className="h-auto p-0 text-[10px] sm:text-xs"
                disabled={isBusy}
              >
                إلغاء التحديد
              </Button>
            )}
          </div>
        </div>

        {selectedCount > 0 && (
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="flex items-center gap-2 flex-1 sm:flex-none">
              <Select
                value={selectedStatus}
                onValueChange={setSelectedStatus}
                disabled={isBusy}
              >
                <SelectTrigger className="w-full sm:w-[140px] md:w-[180px] h-9 min-h-[40px] text-xs sm:text-sm">
                  <SelectValue placeholder="تغيير الحالة" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="new">{t('tasks.new')}</SelectItem>
                  <SelectItem value="in_progress">{t('tasks.in_progress')}</SelectItem>
                  <SelectItem value="submitted">{t('tasks.submitted')}</SelectItem>
                  <SelectItem value="to_review">{t('tasks.to_review')}</SelectItem>
                  <SelectItem value="done">{t('tasks.done')}</SelectItem>
                  <SelectItem value="cancelled">{t('tasks.cancelled')}</SelectItem>
                </SelectContent>
              </Select>

              {selectedStatus && (
                <Button
                  size="sm"
                  onClick={handleStatusChange}
                  disabled={isBusy}
                  className="min-h-[40px]"
                >
                  {isProcessing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                </Button>
              )}
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowArchiveConfirm(true)}
              disabled={isBusy}
              className="gap-2 min-h-[40px] flex-1 sm:flex-none"
            >
              {isProcessing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Archive className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">أرشفة</span>
              <span className="sm:hidden">أرشفة</span>
            </Button>

            {/* More Actions Dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  className="gap-2 min-h-[40px]"
                >
                  <MoreHorizontal className="h-4 w-4" />
                  <span className="hidden sm:inline">المزيد</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {designers.length > 0 && (
                  <DropdownMenuItem onClick={() => setShowAssignDialog(true)}>
                    <UserPlus className="h-4 w-4 ml-2" />
                    تعيين مصمم
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => { void handleExportCSV(); }} disabled={isBusy || (!loadExportTasks && tasks.length === 0)}>
                  <Download className="h-4 w-4 ml-2" />
                  تصدير CSV
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setSelectedPriority('high')} className="text-red-600">
                  <Flag className="h-4 w-4 ml-2" />
                  أولوية عالية
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setSelectedPriority('medium')} className="text-yellow-600">
                  <Flag className="h-4 w-4 ml-2" />
                  أولوية متوسطة
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setSelectedPriority('low')} className="text-gray-600">
                  <Flag className="h-4 w-4 ml-2" />
                  أولوية منخفضة
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              variant="destructive"
              size="sm"
              onClick={() => setShowDeleteConfirm(true)}
              disabled={isBusy}
              className="gap-2 min-h-[40px] flex-1 sm:flex-none"
            >
              {isProcessing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">إلغاء</span>
              <span className="sm:hidden">إلغاء</span>
            </Button>
          </div>
        )}
      </div>

      {/* Assign Designer Dialog */}
      <Dialog open={showAssignDialog} onOpenChange={setShowAssignDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>تعيين مصمم</DialogTitle>
            <DialogDescription>
              اختر المصمم لتعيين {selectedCount} مهمة له
            </DialogDescription>
          </DialogHeader>
          <Select value={selectedDesigner} onValueChange={setSelectedDesigner}>
            <SelectTrigger>
              <SelectValue placeholder="اختر مصمم..." />
            </SelectTrigger>
            <SelectContent>
              {designers.map(designer => (
                <SelectItem key={designer.id} value={designer.id}>
                  {designer.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setShowAssignDialog(false)}>
              إلغاء
            </Button>
            <Button 
              onClick={handleAssignDesigner}
              disabled={isBusy || !selectedDesigner}
            >
              {isProcessing ? (
                <Loader2 className="h-4 w-4 animate-spin ml-1" />
              ) : (
                <UserPlus className="h-4 w-4 ml-1" />
              )}
              تعيين
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={showArchiveConfirm} onOpenChange={setShowArchiveConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>أرشفة العناصر المحددة؟</AlertDialogTitle>
            <AlertDialogDescription>
              سيتم إخفاء العناصر المؤرشفة من القوائم الأساسية.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction onClick={handleArchive} disabled={isBusy}>
              {isProcessing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              تأكيد الأرشفة
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>إلغاء المهام المحددة؟</AlertDialogTitle>
            <AlertDialogDescription>
              هتتلغي وتتشال من القايمة والإيراد والعمولة. مفيش حاجة بتتمسح — بياناتها ومين ألغاها محفوظين.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} disabled={isBusy} className="bg-destructive text-white">
              {isProcessing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              تأكيد الإلغاء
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
