'use client';

import { RefundPanel } from '@/components/payroll/refund-panel';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { DollarSign, CheckCircle2, Loader2, Eye } from 'lucide-react';
import { FileUpload } from '@/components/ui/file-upload';

interface FinancialTabProps {
  task: any;
  canAddSecondPayment: boolean;
  updating: boolean;
  secondPaymentAmount: number;
  setSecondPaymentAmount: (v: number) => void;
  secondPaymentMethod: string;
  setSecondPaymentMethod: (v: string) => void;
  payment2Urls: string[];
  setPayment2Urls: (v: string[]) => void;
  handlePayment2Upload: (files: File[]) => Promise<string[]>;
  handleAddSecondPayment: () => void;
  handlePreviewFile: (files: string[], index: number) => void;
}

export function FinancialTab({
  task, canAddSecondPayment, updating,
  secondPaymentAmount, setSecondPaymentAmount,
  secondPaymentMethod, setSecondPaymentMethod,
  payment2Urls, setPayment2Urls,
  handlePayment2Upload, handleAddSecondPayment, handlePreviewFile,
}: FinancialTabProps) {
  return (
    <div className="space-y-6">
      <RefundPanel targetId={task.id} targetType="task" verified={task.paymentVerified === true || task.paymentVerificationStatus === 'approved' ? Number(task.financialPaid) || 0 : 0} />
      <Card className="border-border bg-surface text-text">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <DollarSign className="h-5 w-5" />
            البيانات المالية
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 sm:gap-4">
            <Card className="border-border bg-surface text-text">
              <CardContent className="pt-4 sm:pt-6">
                <p className="text-sm text-text-muted mb-1">المبلغ الإجمالي</p>
                <p className="text-2xl font-bold">{task.financialTotal} {task.financialCurrency}</p>
              </CardContent>
            </Card>
            <Card className="border-border bg-surface text-text">
              <CardContent className="pt-6">
                <p className="text-sm text-text-muted mb-1">المبلغ المدفوع</p>
                <p className="text-2xl font-bold text-success">{task.financialPaid} {task.financialCurrency}</p>
              </CardContent>
            </Card>
            <Card className="border-border bg-surface text-text">
              <CardContent className="pt-6">
                <p className="text-sm text-text-muted mb-1">المتبقي</p>
                <p className="text-2xl font-bold text-warning">{task.financialRemaining} {task.financialCurrency}</p>
              </CardContent>
            </Card>
          </div>

          {task.paymentMethod && (
            <div className="flex items-center justify-between p-4 bg-surface rounded-lg">
              <span className="text-text-muted">طريقة الدفع:</span>
              <span className="font-medium">{task.paymentMethod}</span>
            </div>
          )}

          {task.whatsappSource && (
            <div className="flex items-center justify-between p-4 bg-surface rounded-lg">
              <span className="text-text-muted">مصدر واتساب:</span>
              <span className="font-medium">{task.whatsappSource}</span>
            </div>
          )}
        </CardContent>
      </Card>

      {canAddSecondPayment && task.financialRemaining > 0 && (
        <Card className="border-border bg-surface text-text border border-success/30">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-success">
              <DollarSign className="h-5 w-5" />
              إضافة الدفعة الثانية
            </CardTitle>
            <p className="text-sm text-text-muted">
              المبلغ المتبقي: {task.financialRemaining} {task.financialCurrency}
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">مبلغ الدفعة الثانية *</label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min="0"
                  max={task.financialRemaining}
                  value={secondPaymentAmount || ''}
                  onChange={(e) => setSecondPaymentAmount(Number(e.target.value))}
                  placeholder="أدخل المبلغ"
                  className="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-success"
                />
                <Button variant="outline" onClick={() => setSecondPaymentAmount(task.financialRemaining)} className="border-success/30 text-success hover:bg-success/10">
                  المتبقي بالكامل
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">طريقة الدفع (اختياري)</label>
              <input
                type="text"
                value={secondPaymentMethod}
                onChange={(e) => setSecondPaymentMethod(e.target.value)}
                placeholder={task.paymentMethod || "مثال: instapay, فودافون كاش"}
                className="w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-success"
              />
              <p className="text-xs text-text-muted">
                إذا لم تُدخل، سيتم استخدام طريقة الدفع الأولى: {task.paymentMethod || 'غير محدد'}
              </p>
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">إيصال الدفع *</label>
              <FileUpload label="" description="ارفع صورة إيصال الدفعة الثانية" value={payment2Urls} onChange={setPayment2Urls} onUpload={handlePayment2Upload} multiple accept="image/*,.pdf" />
            </div>
            <Button onClick={handleAddSecondPayment} disabled={updating || secondPaymentAmount <= 0 || payment2Urls.length === 0} className="w-full bg-success/10 hover:bg-success/10 text-success">
              {updating ? (
                <><Loader2 className="h-4 w-4 animate-spin me-2" />جاري الحفظ...</>
              ) : (
                <><DollarSign className="h-4 w-4 me-2" />إضافة الدفعة الثانية ({secondPaymentAmount} {task.financialCurrency})</>
              )}
            </Button>
          </CardContent>
        </Card>
      )}

      {task.paymentMethod2 && (
        <Card className="border-border bg-surface text-text border-success/30">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-success">
              <CheckCircle2 className="h-5 w-5" />
              تم إضافة الدفعة الثانية
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between p-3 bg-success/10 rounded-lg">
              <span className="text-sm text-text-muted">طريقة الدفع:</span>
              <span className="font-medium">{task.paymentMethod2}</span>
            </div>
            {task.payment2Urls && task.payment2Urls.length > 0 && (
              <div>
                <p className="text-sm font-medium mb-2">إيصالات الدفع:</p>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                  {task.payment2Urls.map((url: string, index: number) => (
                    <button key={index} onClick={() => handlePreviewFile(task.payment2Urls, index)} className="p-3 sm:p-4 border border-success/30 rounded-lg hover:bg-success/10 transition-colors text-center">
                      <Eye className="h-5 w-5 sm:h-6 sm:w-6 mx-auto mb-2 text-success" />
                      <p className="text-xs truncate">إيصال {index + 1}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
