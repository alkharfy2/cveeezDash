'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { MessageSquare, Loader2, AlertCircle, Check, Sparkles } from 'lucide-react';
import { PAYMENT_METHODS } from '@/lib/constants';
import type { SmsPayment } from '@/lib/types';
import { formatSmsPaymentForDropdown, MatchResult } from '@/lib/sms-matching-service';

interface FinancialCardProps {
  financialTotal: string;
  setFinancialTotal: (v: string) => void;
  financialPaid: string;
  setFinancialPaid: (v: string) => void;
  financialRemaining: number;
  paymentMethod: string;
  setPaymentMethod: (v: string) => void;
  smsPaymentsLoading: boolean;
  loadAvailableSmsPayments: () => void;
  autoMatchedPayment: MatchResult | null;
  selectedSmsPaymentId: string;
  setSelectedSmsPaymentId: (v: string) => void;
  selectedSmsPaymentId2: string;
  setSelectedSmsPaymentId2: (v: string) => void;
  getFilteredSmsPayments: (excludeId?: string) => SmsPayment[];
  availableSmsPayments: SmsPayment[];
  isMatchingPayment: boolean;
}

export function FinancialCard({
  financialTotal,
  setFinancialTotal,
  financialPaid,
  setFinancialPaid,
  financialRemaining,
  paymentMethod,
  setPaymentMethod,
  smsPaymentsLoading,
  loadAvailableSmsPayments,
  autoMatchedPayment,
  selectedSmsPaymentId,
  setSelectedSmsPaymentId,
  selectedSmsPaymentId2,
  setSelectedSmsPaymentId2,
  getFilteredSmsPayments,
  availableSmsPayments,
  isMatchingPayment,
}: FinancialCardProps) {
  return (
    <Card className="border-2 border-slate-200 dark:border-slate-800 shadow-xl rounded-2xl overflow-hidden">
      <CardHeader className="bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-950/30 dark:to-orange-950/30 border-b-2 border-amber-200 dark:border-amber-900">
        <CardTitle className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-3">
          <div className="p-2 bg-gradient-to-br from-amber-500 to-amber-600 rounded-xl shadow-lg">
            <span className="text-white text-lg">4️⃣</span>
          </div>
          الجزء المالي
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 sm:gap-4">
          <div>
            <Label htmlFor="financialTotal">المبلغ الإجمالي *</Label>
            <Input
              id="financialTotal"
              type="number"
              value={financialTotal}
              onChange={(e) => setFinancialTotal(e.target.value)}
              placeholder="0"
              required
            />
          </div>
          <div>
            <Label htmlFor="financialPaid">المبلغ المدفوع *</Label>
            <Input
              id="financialPaid"
              type="number"
              value={financialPaid}
              onChange={(e) => setFinancialPaid(e.target.value)}
              placeholder="0"
              required
            />
          </div>
          <div>
            <Label htmlFor="financialRemaining">المتبقي</Label>
            <Input
              id="financialRemaining"
              type="number"
              value={financialRemaining}
              readOnly
              className="bg-muted"
            />
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
          <div>
            <Label htmlFor="paymentMethod">طريقة الدفع</Label>
            <Select value={paymentMethod} onValueChange={setPaymentMethod}>
              <SelectTrigger>
                <SelectValue placeholder="اختر طريقة..." />
              </SelectTrigger>
              <SelectContent>
                {PAYMENT_METHODS.map((method) => (
                  <SelectItem key={method} value={method}>
                    {method}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>العملة</Label>
            <Input value="EGP" readOnly className="bg-muted" />
          </div>
        </div>

        {/* قسم ربط رسائل الدفع SMS */}
        <div className="border-t-2 border-amber-200 dark:border-amber-800 pt-4 mt-4">
          <div className="flex items-center gap-2 mb-4">
            <MessageSquare className="h-5 w-5 text-emerald-600" />
            <Label className="text-lg font-semibold">ربط رسالة الدفع SMS</Label>
            {smsPaymentsLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={loadAvailableSmsPayments}
              className="mr-auto"
            >
              تحديث القائمة
            </Button>
          </div>

          {/* اقتراح المطابقة التلقائية */}
          {autoMatchedPayment && (
            <Alert className="mb-4 bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800">
              <Sparkles className="h-4 w-4 text-emerald-600" />
              <AlertDescription className="text-emerald-800 dark:text-emerald-200">
                <div className="flex flex-col gap-2">
                  <span className="font-medium">✨ اقتراح مطابقة تلقائية (ثقة {autoMatchedPayment.confidence}%)</span>
                  <span className="text-sm">
                    {autoMatchedPayment.payment.extractedAmount} جنيه - {autoMatchedPayment.payment.senderName || 'اسم غير محدد'}
                  </span>
                  <span className="text-xs text-muted-foreground">{autoMatchedPayment.matchDetails}</span>
                  {selectedSmsPaymentId !== autoMatchedPayment.payment.id && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="w-fit mt-1"
                      onClick={() => setSelectedSmsPaymentId(autoMatchedPayment.payment.id)}
                    >
                      <Check className="h-4 w-4 mr-1" />
                      اختيار هذه الرسالة
                    </Button>
                  )}
                </div>
              </AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* رسالة الدفع للدفعة الأولى */}
            <div>
              <Label htmlFor="smsPayment1">رسالة SMS للدفعة الأولى</Label>
              <Select 
                value={selectedSmsPaymentId || '_none'} 
                onValueChange={(val) => setSelectedSmsPaymentId(val === '_none' ? '' : val)}
              >
                <SelectTrigger className={selectedSmsPaymentId ? 'border-emerald-500' : ''}>
                  <SelectValue placeholder={smsPaymentsLoading ? 'جاري التحميل...' : 'اختر رسالة الدفع...'} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">-- بدون ربط --</SelectItem>
                  {getFilteredSmsPayments(selectedSmsPaymentId).map((payment) => (
                    <SelectItem key={payment.id} value={payment.id}>
                      <div className="flex flex-col">
                        <span>{formatSmsPaymentForDropdown(payment)}</span>
                        {payment.senderName && (
                          <span className="text-xs text-muted-foreground">الاسم: {payment.senderName}</span>
                        )}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedSmsPaymentId && (
                <p className="text-xs text-emerald-600 mt-1 flex items-center gap-1">
                  <Check className="h-3 w-3" /> تم اختيار رسالة الدفع
                </p>
              )}
              {/* تحذير عدم تطابق المبلغ */}
              {selectedSmsPaymentId && financialPaid && (() => {
                const selectedPayment = availableSmsPayments.find(p => p.id === selectedSmsPaymentId);
                const paidAmount = parseFloat(financialPaid);
                if (selectedPayment?.extractedAmount && Math.abs(selectedPayment.extractedAmount - paidAmount) > 5) {
                  return (
                    <p className="text-xs text-red-600 mt-1 flex items-center gap-1 bg-red-50 dark:bg-red-950/30 p-2 rounded">
                      <AlertCircle className="h-3 w-3" /> 
                      ⚠️ المبلغ لا يتطابق! SMS: {selectedPayment.extractedAmount} جنيه ≠ المدفوع: {paidAmount} جنيه
                    </p>
                  );
                }
                return null;
              })()}
            </div>

            {/* رسالة الدفع للدفعة الثانية */}
            <div>
              <Label htmlFor="smsPayment2">رسالة SMS للدفعة الثانية (اختياري)</Label>
              <Select 
                value={selectedSmsPaymentId2 || '_none'} 
                onValueChange={(val) => setSelectedSmsPaymentId2(val === '_none' ? '' : val)}
              >
                <SelectTrigger className={selectedSmsPaymentId2 ? 'border-emerald-500' : ''}>
                  <SelectValue placeholder="اختر رسالة الدفع..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">-- بدون ربط --</SelectItem>
                  {getFilteredSmsPayments(selectedSmsPaymentId2).map((payment) => (
                    <SelectItem key={payment.id} value={payment.id}>
                      <div className="flex flex-col">
                        <span>{formatSmsPaymentForDropdown(payment)}</span>
                        {payment.senderName && (
                          <span className="text-xs text-muted-foreground">الاسم: {payment.senderName}</span>
                        )}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {/* تحذير عدم تطابق المبلغ للدفعة الثانية — أو تأكيد إنها هتتسجّل كدفعة */}
              {selectedSmsPaymentId2 && financialTotal && financialPaid && (() => {
                const selectedPayment = availableSmsPayments.find(p => p.id === selectedSmsPaymentId2);
                const remainingAmount = parseFloat(financialTotal) - parseFloat(financialPaid);
                if (selectedPayment?.extractedAmount && remainingAmount > 0 && Math.abs(selectedPayment.extractedAmount - remainingAmount) > 5) {
                  return (
                    <p className="text-xs text-red-600 mt-1 flex items-center gap-1 bg-red-50 dark:bg-red-950/30 p-2 rounded">
                      <AlertCircle className="h-3 w-3" />
                      ⚠️ المبلغ لا يتطابق! SMS: {selectedPayment.extractedAmount} جنيه ≠ المتبقي: {remainingAmount} جنيه
                    </p>
                  );
                }
                if (selectedPayment?.extractedAmount && remainingAmount > 0) {
                  const paidAfter = Math.min(parseFloat(financialTotal), parseFloat(financialPaid) + selectedPayment.extractedAmount);
                  return (
                    <p className="text-xs text-emerald-600 mt-1 flex items-center gap-1">
                      <Check className="h-3 w-3" />
                      هتتسجّل كدفعة ثانية — إجمالي المدفوع {paidAfter} جنيه والمتبقي {parseFloat(financialTotal) - paidAfter} جنيه
                    </p>
                  );
                }
                return null;
              })()}
            </div>
          </div>

          {availableSmsPayments.length === 0 && !smsPaymentsLoading && (
            <p className="text-sm text-muted-foreground mt-2">
              لا توجد رسائل دفع متاحة في آخر 48 ساعة
            </p>
          )}

          {isMatchingPayment && (
            <p className="text-sm text-blue-600 mt-2 flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              جاري البحث عن رسالة مطابقة...
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
