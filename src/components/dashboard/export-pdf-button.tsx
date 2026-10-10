'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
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
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FileDown, FileText, Table2, Receipt, Loader2 } from 'lucide-react';
import type { Task } from '@/lib/types';
import { useToast } from '@/hooks/use-toast';

interface ExportPDFButtonProps {
  tasks?: Task[];
  financialData?: {
    totalRevenue: number;
    totalPaid: number;
    totalRemaining: number;
    adminShare?: number;
    moderatorShare?: number;
    designerShare?: number;
    tasksByStatus: Record<string, number>;
  };
  clients?: Array<{
    name: string;
    phone: string;
    email?: string;
    totalTasks: number;
    completedTasks: number;
    totalSpent: number;
    tier?: string;
  }>;
  variant?: 'default' | 'outline' | 'ghost';
  size?: 'default' | 'sm' | 'lg' | 'icon';
  className?: string;
}

export function ExportPDFButton({
  tasks,
  financialData,
  clients,
  variant = 'outline',
  size = 'default',
  className,
}: ExportPDFButtonProps) {
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);
  const [showDateDialog, setShowDateDialog] = useState(false);
  const [dateRange, setDateRange] = useState({ from: '', to: '' });
  const [exportType, setExportType] = useState<'tasks' | 'financial' | 'clients'>('tasks');

  const handleExport = async (type: 'tasks' | 'financial' | 'clients') => {
    setExporting(true);
    try {
      const { generateTasksReportHTML, generateFinancialReportHTML, downloadPDFFromHTML } = await import('@/lib/pdf-export-v2');
      let html = '';
      let filename = '';

      switch (type) {
        case 'tasks':
          if (!tasks || tasks.length === 0) {
            toast({
              title: 'لا توجد بيانات',
              description: 'لا توجد مهام للتصدير',
              variant: 'destructive',
            });
            setExporting(false);
            return;
          }
          html = generateTasksReportHTML(tasks, {
            title: 'تقرير المهام',
            dateRange: dateRange.from && dateRange.to ? dateRange : undefined,
          });
          filename = `tasks-report-${new Date().toISOString().split('T')[0]}`;
          break;

        case 'financial':
          if (!financialData) {
            toast({
              title: 'لا توجد بيانات',
              description: 'لا توجد بيانات مالية للتصدير',
              variant: 'destructive',
            });
            setExporting(false);
            return;
          }
          html = generateFinancialReportHTML(financialData, {
            title: 'التقرير المالي',
            period: dateRange.from && dateRange.to 
              ? `${dateRange.from} - ${dateRange.to}` 
              : undefined,
          });
          filename = `financial-report-${new Date().toISOString().split('T')[0]}`;
          break;

        case 'clients':
          if (!clients || clients.length === 0) {
            toast({
              title: 'لا توجد بيانات',
              description: 'لا يوجد عملاء للتصدير',
              variant: 'destructive',
            });
            setExporting(false);
            return;
          }
          // Generate clients report HTML
          const getTierLabel = (tier?: string) => {
            const labels: Record<string, string> = {
              regular: 'عادي', silver: 'فضي', gold: 'ذهبي', vip: 'مميز', platinum: 'بلاتيني',
            };
            return labels[tier || 'regular'] || 'عادي';
          };
          
          const totalRevenue = clients.reduce((sum, c) => sum + c.totalSpent, 0);
          html = `
            <div dir="rtl" style="font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 20px; background: white; max-width: 900px; margin: 0 auto;">
              <div style="text-align: center; margin-bottom: 30px; border-bottom: 3px solid #10b981; padding-bottom: 20px;">
                <h1 style="color: #10b981; font-size: 32px; margin: 0;">Cveezy</h1>
                <h2 style="color: #333; font-size: 24px; margin: 10px 0;">تقرير العملاء</h2>
                <p style="color: #666;">إجمالي العملاء: ${clients.length} | إجمالي الإيرادات: ${totalRevenue.toLocaleString('en-US')} ج.م</p>
              </div>
              <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
                <thead>
                  <tr style="background: #10b981; color: white;">
                    <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">#</th>
                    <th style="padding: 12px 8px; text-align: right; border: 1px solid #059669;">الاسم</th>
                    <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">الهاتف</th>
                    <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">التصنيف</th>
                    <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">المهام</th>
                    <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">المكتملة</th>
                    <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">الإنفاق</th>
                  </tr>
                </thead>
                <tbody>
                  ${clients.map((c, i) => `
                    <tr style="background: ${i % 2 === 0 ? '#f9fafb' : '#ffffff'};">
                      <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb;">${i + 1}</td>
                      <td style="padding: 10px 8px; text-align: right; border: 1px solid #e5e7eb;">${c.name}</td>
                      <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb; direction: ltr;">${c.phone}</td>
                      <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb;">${getTierLabel(c.tier)}</td>
                      <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb;">${c.totalTasks}</td>
                      <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb;">${c.completedTasks}</td>
                      <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb; color: #059669;">${c.totalSpent.toLocaleString('en-US')}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
              <div style="margin-top: 30px; text-align: center; color: #9ca3af; font-size: 12px;">
                <p>Cveezy - نظام إدارة السير الذاتية</p>
              </div>
            </div>
          `;
          filename = `clients-report-${new Date().toISOString().split('T')[0]}`;
          break;
      }

      if (html) {
        await downloadPDFFromHTML(html, filename, {
          orientation: type === 'tasks' ? 'landscape' : 'portrait',
        });
        
        toast({
          title: 'تم التصدير ✅',
          description: 'تم تحميل التقرير بنجاح',
        });
      }
    } catch (error) {
      console.error('Export error:', error);
      toast({
        title: 'خطأ في التصدير',
        description: 'حدث خطأ أثناء إنشاء التقرير',
        variant: 'destructive',
      });
    } finally {
      setExporting(false);
      setShowDateDialog(false);
    }
  };

  const openDateDialogFor = (type: 'tasks' | 'financial' | 'clients') => {
    setExportType(type);
    setShowDateDialog(true);
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant={variant} size={size} className={className} disabled={exporting}>
            {exporting ? (
              <Loader2 className="h-4 w-4 animate-spin ml-2" />
            ) : (
              <FileDown className="h-4 w-4 ml-2" />
            )}
            تصدير PDF
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {tasks && (
            <>
              <DropdownMenuItem onClick={() => handleExport('tasks')}>
                <FileText className="h-4 w-4 ml-2" />
                تقرير المهام
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => openDateDialogFor('tasks')}>
                <Table2 className="h-4 w-4 ml-2" />
                تقرير المهام (مع تاريخ)
              </DropdownMenuItem>
            </>
          )}
          
          {financialData && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => handleExport('financial')}>
                <Receipt className="h-4 w-4 ml-2" />
                التقرير المالي
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => openDateDialogFor('financial')}>
                <Receipt className="h-4 w-4 ml-2" />
                التقرير المالي (مع فترة)
              </DropdownMenuItem>
            </>
          )}

          {clients && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => handleExport('clients')}>
                <FileText className="h-4 w-4 ml-2" />
                تقرير العملاء
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Date Range Dialog */}
      <Dialog open={showDateDialog} onOpenChange={setShowDateDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>تحديد نطاق التاريخ</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="from">من تاريخ</Label>
              <Input
                id="from"
                type="date"
                value={dateRange.from}
                onChange={(e) => setDateRange({ ...dateRange, from: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="to">إلى تاريخ</Label>
              <Input
                id="to"
                type="date"
                value={dateRange.to}
                onChange={(e) => setDateRange({ ...dateRange, to: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setShowDateDialog(false)}>
              إلغاء
            </Button>
            <Button onClick={() => handleExport(exportType)} disabled={exporting}>
              {exporting ? (
                <Loader2 className="h-4 w-4 animate-spin ml-2" />
              ) : (
                <FileDown className="h-4 w-4 ml-2" />
              )}
              تصدير
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// Single Task Export Button
interface ExportTaskPDFButtonProps {
  task: Task;
  designer?: { name: string };
  moderator?: { name: string };
  variant?: 'default' | 'outline' | 'ghost';
  size?: 'default' | 'sm' | 'lg' | 'icon';
}

export function ExportTaskPDFButton({
  task,
  designer,
  moderator,
  variant = 'outline',
  size = 'sm',
}: ExportTaskPDFButtonProps) {
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    setExporting(true);
    try {
      // Full client dossier (all CV-relevant fields + requested service +
      // embedded attachment images) — ready to feed to an AI to write the CV.
      const { downloadClientDossierPdf } = await import('@/lib/client-dossier-pdf');
      await downloadClientDossierPdf(task, { designer, moderator });

      toast({
        title: 'تم التصدير ✅',
        description: 'تم تحميل ملف بيانات العميل بنجاح',
      });
    } catch (error) {
      console.error('Export error:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء التصدير',
        variant: 'destructive',
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Button
      variant={variant}
      size={size}
      onClick={handleExport}
      disabled={exporting}
      title="تحميل ملف بيانات العميل (PDF) لإنشاء السيرة الذاتية"
    >
      {exporting ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <FileDown className="h-4 w-4" />
      )}
      <span className="mr-1">PDF</span>
    </Button>
  );
}
