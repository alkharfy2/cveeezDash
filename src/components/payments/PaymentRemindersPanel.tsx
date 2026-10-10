'use client';

import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Bell,
  DollarSign,
  AlertTriangle,
  Copy,
  Check,
  RefreshCw,
  MessageSquare,
} from 'lucide-react';
import { useFirestore } from '@/firebase';
import {
  getOverduePayments,
  sendPaymentReminders,
  generatePaymentReminderMessage,
} from '@/lib/payment-reminders';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';

interface PaymentReminderTask {
  taskId: string;
  clientName: string;
  clientPhone: string;
  financialRemaining: number;
  daysOverdue: number;
  priority: 'low' | 'medium' | 'high';
}

export function PaymentRemindersPanel() {
  const firestore = useFirestore();
  const { toast } = useToast();
  const [overduePayments, setOverduePayments] = useState<PaymentReminderTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  useEffect(() => {
    loadOverduePayments();
  }, [firestore]);

  const loadOverduePayments = async () => {
    try {
      setLoading(true);
      const payments = await getOverduePayments(firestore);
      setOverduePayments(payments);
    } catch (error) {
      console.error('Error loading overdue payments:', error);
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'فشل تحميل المدفوعات المتأخرة',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSendReminders = async () => {
    try {
      setSending(true);
      const count = await sendPaymentReminders(firestore);
      toast({
        title: 'تم الإرسال بنجاح ✅',
        description: `تم إرسال ${count} تذكير للمشرفين والإدارة`,
      });
    } catch (error) {
      console.error('Error sending reminders:', error);
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'فشل إرسال التذكيرات',
      });
    } finally {
      setSending(false);
    }
  };

  const handleCopyMessage = async (payment: PaymentReminderTask, index: number) => {
    const message = generatePaymentReminderMessage(
      payment.clientName,
      payment.financialRemaining,
      payment.daysOverdue
    );

    try {
      await navigator.clipboard.writeText(message);
      setCopiedIndex(index);
      toast({
        title: 'تم النسخ ✅',
        description: 'تم نسخ رسالة التذكير',
      });

      setTimeout(() => {
        setCopiedIndex(null);
      }, 2000);
    } catch (error) {
      console.error('Error copying message:', error);
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'فشل نسخ الرسالة',
      });
    }
  };

  const openWhatsApp = (payment: PaymentReminderTask) => {
    const message = generatePaymentReminderMessage(
      payment.clientName,
      payment.financialRemaining,
      payment.daysOverdue
    );

    const phoneNumber = payment.clientPhone.replace(/\D/g, '');
    const whatsappNumber = phoneNumber.startsWith('0')
      ? '2' + phoneNumber
      : phoneNumber;

    const url = `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(message)}`;
    window.open(url, '_blank');
  };

  const getPriorityColor = (priority: 'low' | 'medium' | 'high') => {
    switch (priority) {
      case 'high':
        return 'bg-red-500';
      case 'medium':
        return 'bg-yellow-500';
      case 'low':
        return 'bg-blue-500';
    }
  };

  const getPriorityLabel = (priority: 'low' | 'medium' | 'high') => {
    switch (priority) {
      case 'high':
        return 'عاجل';
      case 'medium':
        return 'متوسط';
      case 'low':
        return 'عادي';
    }
  };

  const totalOverdue = overduePayments.reduce(
    (sum, payment) => sum + payment.financialRemaining,
    0
  );

  const highPriorityCount = overduePayments.filter((p) => p.priority === 'high').length;
  const mediumPriorityCount = overduePayments.filter((p) => p.priority === 'medium').length;

  if (loading) {
    return (
      <Card>
        <CardContent className="p-4 sm:p-6">
          <div className="text-center text-muted-foreground">جاري التحميل...</div>
        </CardContent>
      </Card>
    );
  }

  if (overduePayments.length === 0) {
    return (
      <Card>
        <CardContent className="p-4 sm:p-6">
          <div className="text-center">
            <Check className="h-12 w-12 mx-auto text-green-500 mb-2" />
            <p className="text-lg font-semibold">رائع! لا توجد مدفوعات متأخرة</p>
            <p className="text-sm text-muted-foreground mt-1">
              جميع المدفوعات محدثة
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* Summary Card */}
      <Card>
        <CardHeader>
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-0">
            <CardTitle className="flex items-center gap-2 text-lg sm:text-xl">
              <AlertTriangle className="h-5 w-5 text-orange-500" />
              مدفوعات متأخرة
            </CardTitle>
            <div className="flex gap-2 w-full sm:w-auto">
              <Button
                variant="outline"
                size="sm"
                onClick={loadOverduePayments}
                disabled={loading}
                className="flex-1 sm:flex-none min-h-[40px]"
              >
                <RefreshCw className={cn('h-4 w-4 mr-1', loading && 'animate-spin')} />
                تحديث
              </Button>
              <Button
                size="sm"
                onClick={handleSendReminders}
                disabled={sending}
                className="gap-2 flex-1 sm:flex-none min-h-[40px]"
              >
                <Bell className="h-4 w-4" />
                {sending ? 'جاري الإرسال...' : 'إرسال تذكيرات'}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
            <div className="text-center p-3 sm:p-4 rounded-lg bg-muted">
              <div className="text-xl sm:text-2xl font-bold">{overduePayments.length}</div>
              <div className="text-xs sm:text-sm text-muted-foreground">مهام متأخرة</div>
            </div>
            <div className="text-center p-3 sm:p-4 rounded-lg bg-red-50 dark:bg-red-950">
              <div className="text-xl sm:text-2xl font-bold text-red-600">{highPriorityCount}</div>
              <div className="text-xs sm:text-sm text-red-600">عاجلة (+7 أيام)</div>
            </div>
            <div className="text-center p-3 sm:p-4 rounded-lg bg-yellow-50 dark:bg-yellow-950">
              <div className="text-xl sm:text-2xl font-bold text-yellow-600">{mediumPriorityCount}</div>
              <div className="text-xs sm:text-sm text-yellow-600">متوسطة (+4 أيام)</div>
            </div>
            <div className="text-center p-3 sm:p-4 rounded-lg bg-blue-50 dark:bg-blue-950">
              <div className="text-xl sm:text-2xl font-bold text-blue-600">
                {totalOverdue.toLocaleString('en-US')}
              </div>
              <div className="text-xs sm:text-sm text-blue-600">ج.م متأخر</div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Overdue Payments List */}
      <Card>
        <CardHeader>
          <CardTitle>تفاصيل المدفوعات المتأخرة</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {overduePayments.map((payment, index) => (
            <Card key={payment.taskId} className="border-l-4" style={{
              borderLeftColor: payment.priority === 'high' ? '#ef4444' : payment.priority === 'medium' ? '#eab308' : '#3b82f6'
            }}>
              <CardContent className="p-3 sm:p-4">
                <div className="flex flex-col sm:flex-row items-start justify-between gap-3 sm:gap-4">
                  <div className="flex-1 space-y-1 w-full">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm sm:text-base">{payment.clientName}</span>
                      <Badge
                        variant="outline"
                        className={cn(
                          'gap-1 text-xs',
                          payment.priority === 'high'
                            ? 'border-red-500 text-red-600'
                            : payment.priority === 'medium'
                            ? 'border-yellow-500 text-yellow-600'
                            : 'border-blue-500 text-blue-600'
                        )}
                      >
                        <span className={`w-2 h-2 rounded-full ${getPriorityColor(payment.priority)}`}></span>
                        {getPriorityLabel(payment.priority)}
                      </Badge>
                    </div>
                    <div className="text-xs sm:text-sm text-muted-foreground">
                      رقم المهمة: {payment.taskId}
                    </div>
                    <div className="text-xs sm:text-sm text-muted-foreground">
                      هاتف: {payment.clientPhone}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 sm:gap-4 mt-2">
                      <div className="flex items-center gap-1 text-xs sm:text-sm">
                        <DollarSign className="h-3 w-3 sm:h-4 sm:w-4" />
                        <span className="font-semibold">{payment.financialRemaining.toLocaleString('en-US')} ج.م</span>
                      </div>
                      <div className="text-xs sm:text-sm text-muted-foreground">
                        متأخر {payment.daysOverdue} يوم
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-row sm:flex-col gap-2 w-full sm:w-auto">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openWhatsApp(payment)}
                      className="gap-2 flex-1 sm:flex-none min-h-[40px]"
                    >
                      <MessageSquare className="h-4 w-4" />
                      <span className="hidden sm:inline">WhatsApp</span>
                      <span className="sm:hidden">واتساب</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleCopyMessage(payment, index)}
                      className="gap-2 flex-1 sm:flex-none min-h-[40px]"
                    >
                      {copiedIndex === index ? (
                        <>
                          <Check className="h-4 w-4" />
                          <span className="hidden sm:inline">تم النسخ</span>
                          <span className="sm:hidden">✓</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4" />
                          <span className="hidden sm:inline">نسخ الرسالة</span>
                          <span className="sm:hidden">نسخ</span>
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </CardContent>
      </Card>

      {/* Info Alert */}
      <Alert>
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription>
          💡 نصيحة: استخدم زر "WhatsApp" لإرسال رسالة تذكير مباشرة للعميل، أو "نسخ الرسالة" للصقها في أي مكان.
        </AlertDescription>
      </Alert>
    </div>
  );
}
