'use client';

import React, { useState } from 'react';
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

interface BulkOperationsToolbarProps {
  bulkOps: BulkOperationsHook;
  totalItems: number;
  visibleIds: string[];
  tasks?: Task[];
  designers?: { id: string; name: string }[];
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

  const csvContent = [
    headers.join(','),
    ...rows.map(r => r.join(','))
  ].join('\n');

  const blob = new Blob(['\ufeff' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `tasks-export-${new Date().toISOString().split('T')[0]}.csv`;
  link.click();
  URL.revokeObjectURL(url);
};

export function BulkOperationsToolbar({
  bulkOps,
  totalItems,
  visibleIds,
  tasks = [],
  designers = [],
}: BulkOperationsToolbarProps) {
  const { t } = useLanguage();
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
  const allVisibleSelected = visibleIds.length > 0 && selectedCount === visibleIds.length;

  const handleStatusChange = async () => {
    if (!selectedStatus) return;
    const success = await bulkUpdateStatus(selectedStatus);
    if (success) {
      setSelectedStatus('');
    }
  };

  const handleSelectAllVisible = () => {
    if (visibleIds.length > 0) {
      selectAll(visibleIds);
    }
  };

  const handleArchive = async () => {
    const ok = await bulkArchive();
    if (ok) setShowArchiveConfirm(false);
  };

  const handleDelete = async () => {
    const ok = await bulkDelete();
    if (ok) setShowDeleteConfirm(false);
  };

  const handleAssignDesigner = async () => {
    if (!selectedDesigner) return;
    const designer = designers.find(d => d.id === selectedDesigner);
    if (designer) {
      const ok = await bulkAssignDesigner(designer.id, designer.name);
      if (ok) {
        setShowAssignDialog(false);
        setSelectedDesigner('');
      }
    }
  };

  const handlePriorityChange = async () => {
    if (!selectedPriority) return;
    const success = await bulkUpdatePriority(selectedPriority);
    if (success) {
      setSelectedPriority('');
    }
  };

  const handleExportCSV = () => {
    if (tasks.length > 0) {
      exportTasksToCSV(tasks, selectedIds);
    }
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
            disabled={isProcessing}
            className="min-h-[40px]"
          >
            <X className="h-4 w-4" />
          </Button>

          <div className="flex items-center gap-2 flex-wrap">
            <Badge variant="secondary" className="text-xs sm:text-sm">
              {selectedCount} محدد
            </Badge>

            {!allVisibleSelected && visibleIds.length > 0 && (
              <Button
                variant="link"
                size="sm"
                onClick={handleSelectAllVisible}
                className="h-auto p-0 text-[10px] sm:text-xs"
              >
                تحديد كل النتائج ({visibleIds.length})
              </Button>
            )}

            {selectedCount > 0 && (
              <Button
                variant="link"
                size="sm"
                onClick={deselectAll}
                className="h-auto p-0 text-[10px] sm:text-xs"
                disabled={isProcessing}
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
                disabled={isProcessing}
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
                  disabled={isProcessing}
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
              disabled={isProcessing}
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
                  disabled={isProcessing}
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
                <DropdownMenuItem onClick={handleExportCSV} disabled={tasks.length === 0}>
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
              disabled={isProcessing}
              className="gap-2 min-h-[40px] flex-1 sm:flex-none"
            >
              {isProcessing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">حذف</span>
              <span className="sm:hidden">حذف</span>
            </Button>
          </div>
        )}
      </div>

      {/* Priority change effect */}
      {selectedPriority && (
        <div className="hidden">
          {(() => { handlePriorityChange(); return null; })()}
        </div>
      )}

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
              disabled={isProcessing || !selectedDesigner}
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
            <AlertDialogAction onClick={handleArchive} disabled={isProcessing}>
              {isProcessing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              تأكيد الأرشفة
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>حذف العناصر المحددة؟</AlertDialogTitle>
            <AlertDialogDescription>
              لا يمكن التراجع عن الحذف.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} disabled={isProcessing} className="bg-destructive text-white">
              {isProcessing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              تأكيد الحذف
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
