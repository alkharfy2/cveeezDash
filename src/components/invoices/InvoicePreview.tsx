'use client';

import React, { useRef } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Download, Printer, Mail } from 'lucide-react';
import type { Invoice } from '@/lib/types';
import { toDate } from '@/lib/date-utils';

interface InvoicePreviewProps {
  invoice: Invoice;
  onDownloadPDF?: () => void;
  onPrint?: () => void;
  onSendEmail?: () => void;
}

export function InvoicePreview({
  invoice,
  onDownloadPDF,
  onPrint,
  onSendEmail,
}: InvoicePreviewProps) {
  const invoiceRef = useRef<HTMLDivElement>(null);

  const handlePrint = () => {
    if (onPrint) {
      onPrint();
    } else {
      window.print();
    }
  };

  const getStatusBadge = (status: Invoice['status']) => {
    const badges: Record<Invoice['status'], { label: string; variant: 'secondary' | 'default' | 'destructive'; className?: string }> = {
      draft: { label: 'مسودة', variant: 'secondary' },
      sent: { label: 'مرسلة', variant: 'default' },
      paid: { label: 'مدفوعة', variant: 'default', className: 'bg-green-500' },
      cancelled: { label: 'ملغاة', variant: 'destructive' },
    };

    const badge = badges[status];
    return (
      <Badge variant={badge.variant} className={badge.className}>
        {badge.label}
      </Badge>
    );
  };

  const formatCurrency = (amount: number) => {
    const currencySymbols = {
      EGP: 'ج.م',
      USD: '$',
      SAR: 'ر.س',
    };

    return `${amount.toLocaleString()} ${currencySymbols[invoice.currency]}`;
  };

  const formatDate = (timestamp: any) => {
    if (!timestamp) return '';
    const date = toDate(timestamp);
    return date.toLocaleDateString('ar-EG', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  };

  return (
    <div className="space-y-4">
      {/* أزرار الإجراءات */}
      <div className="flex flex-wrap justify-end gap-2 print:hidden">
        {onSendEmail && (
          <Button variant="outline" size="sm" onClick={onSendEmail} className="min-h-[40px]">
            <Mail className="h-4 w-4 mr-2" />
            <span className="hidden sm:inline">إرسال بالبريد</span>
            <span className="sm:hidden">بريد</span>
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={handlePrint} className="min-h-[40px]">
          <Printer className="h-4 w-4 mr-2" />
          <span className="hidden sm:inline">طباعة</span>
          <span className="sm:hidden">طباعة</span>
        </Button>
        {onDownloadPDF && (
          <Button size="sm" onClick={onDownloadPDF} className="min-h-[40px]">
            <Download className="h-4 w-4 mr-2" />
            <span className="hidden sm:inline">تحميل PDF</span>
            <span className="sm:hidden">PDF</span>
          </Button>
        )}
      </div>

      {/* الفاتورة */}
      <Card ref={invoiceRef} className="max-w-4xl mx-auto">
        <CardContent className="p-4 sm:p-6 md:p-8">
          {/* الهيدر */}
          <div className="flex flex-col sm:flex-row justify-between items-start gap-4 sm:gap-0 mb-6 sm:mb-8">
            <div className="flex-1 w-full sm:w-auto">
              {invoice.companyLogo && (
                <img
                  src={invoice.companyLogo}
                  alt={invoice.companyName}
                  className="h-12 sm:h-16 mb-3 sm:mb-4"
                />
              )}
              <h1 className="text-2xl sm:text-3xl font-bold mb-2">{invoice.companyName}</h1>
              <div className="text-xs sm:text-sm text-muted-foreground space-y-1">
                <p>{invoice.companyAddress}</p>
                <p>هاتف: {invoice.companyPhone}</p>
                <p>بريد إلكتروني: {invoice.companyEmail}</p>
                {invoice.companyTaxId && <p>الرقم الضريبي: {invoice.companyTaxId}</p>}
              </div>
            </div>

            <div className="text-right w-full sm:w-auto">
              <h2 className="text-xl sm:text-2xl font-bold mb-2">فاتورة</h2>
              <div className="text-xs sm:text-sm space-y-1">
                <p className="font-semibold">رقم الفاتورة:</p>
                <p className="text-base sm:text-lg font-mono">{invoice.invoiceNumber}</p>
                <div className="mt-2">{getStatusBadge(invoice.status)}</div>
              </div>
            </div>
          </div>

          <Separator className="my-6" />

          {/* بيانات العميل والتواريخ */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6 md:gap-8 mb-6 sm:mb-8">
            {/* بيانات العميل */}
            <div>
              <h3 className="font-semibold mb-2 text-sm sm:text-base">إلى:</h3>
              <div className="text-xs sm:text-sm space-y-1">
                <p className="font-semibold">{invoice.clientName}</p>
                {invoice.clientAddress && <p>{invoice.clientAddress}</p>}
                <p>هاتف: {invoice.clientPhone}</p>
                {invoice.clientEmail && <p>بريد: {invoice.clientEmail}</p>}
              </div>
            </div>

            {/* التواريخ */}
            <div className="text-right">
              <div className="text-xs sm:text-sm space-y-2">
                <div>
                  <span className="font-semibold">تاريخ الإصدار:</span>
                  <p>{formatDate(invoice.issueDate)}</p>
                </div>
                <div>
                  <span className="font-semibold">تاريخ الاستحقاق:</span>
                  <p>{formatDate(invoice.dueDate)}</p>
                </div>
                {invoice.paidDate && (
                  <div>
                    <span className="font-semibold">تاريخ الدفع:</span>
                    <p>{formatDate(invoice.paidDate)}</p>
                  </div>
                )}
                {invoice.taskRef && (
                  <div>
                    <span className="font-semibold">رقم المهمة:</span>
                    <p className="font-mono">{invoice.taskRef}</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* جدول العناصر */}
          <div className="mb-6 sm:mb-8 overflow-x-auto">
            <table className="w-full text-xs sm:text-sm">
              <thead>
                <tr className="border-b-2 border-border">
                  <th className="text-right py-2 sm:py-3 px-1 sm:px-2 font-semibold">الوصف</th>
                  <th className="text-center py-2 sm:py-3 px-1 sm:px-2 font-semibold w-16 sm:w-20">الكمية</th>
                  <th className="text-right py-2 sm:py-3 px-1 sm:px-2 font-semibold w-20 sm:w-32">السعر</th>
                  <th className="text-right py-2 sm:py-3 px-1 sm:px-2 font-semibold w-24 sm:w-32">الإجمالي</th>
                </tr>
              </thead>
              <tbody>
                {invoice.items.map((item, index) => (
                  <tr key={index} className="border-b border-border">
                    <td className="py-3 sm:py-4 px-1 sm:px-2">
                      <div>
                        <p className="font-medium">{item.description}</p>
                        {item.serviceType && (
                          <p className="text-[10px] sm:text-xs text-muted-foreground mt-1">
                            {item.serviceType}
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="text-center py-3 sm:py-4 px-1 sm:px-2">{item.quantity}</td>
                    <td className="text-right py-3 sm:py-4 px-1 sm:px-2">{formatCurrency(item.unitPrice)}</td>
                    <td className="text-right py-3 sm:py-4 px-1 sm:px-2 font-medium">
                      {formatCurrency(item.total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* الإجماليات */}
          <div className="flex justify-end">
            <div className="w-full sm:w-80 space-y-2 text-xs sm:text-sm">
              <div className="flex justify-between py-2">
                <span>المجموع الفرعي:</span>
                <span className="font-medium">{formatCurrency(invoice.subtotal)}</span>
              </div>

              {invoice.discount > 0 && (
                <div className="flex justify-between py-2 text-green-600">
                  <span>الخصم:</span>
                  <span className="font-medium">-{formatCurrency(invoice.discount)}</span>
                </div>
              )}

              {invoice.taxRate > 0 && (
                <div className="flex justify-between py-2">
                  <span>ضريبة ({invoice.taxRate}%):</span>
                  <span className="font-medium">{formatCurrency(invoice.taxAmount)}</span>
                </div>
              )}

              <Separator />

              <div className="flex justify-between py-3 text-lg font-bold">
                <span>الإجمالي:</span>
                <span>{formatCurrency(invoice.total)}</span>
              </div>

              {invoice.paidAmount > 0 && (
                <>
                  <div className="flex justify-between py-2 text-green-600">
                    <span>المدفوع:</span>
                    <span className="font-medium">{formatCurrency(invoice.paidAmount)}</span>
                  </div>

                  {invoice.remainingAmount > 0 && (
                    <div className="flex justify-between py-2 text-red-600 font-semibold">
                      <span>المتبقي:</span>
                      <span>{formatCurrency(invoice.remainingAmount)}</span>
                    </div>
                  )}
                </>
              )}

              {invoice.paymentMethod && (
                <div className="flex justify-between py-2 text-sm text-muted-foreground">
                  <span>طريقة الدفع:</span>
                  <span>{invoice.paymentMethod}</span>
                </div>
              )}
            </div>
          </div>

          {/* الملاحظات */}
          {invoice.notes && (
            <div className="mt-8 p-4 bg-muted rounded-lg">
              <h4 className="font-semibold mb-2">ملاحظات:</h4>
              <p className="text-sm whitespace-pre-wrap">{invoice.notes}</p>
            </div>
          )}

          {/* الشروط والأحكام */}
          {invoice.terms && (
            <div className="mt-4 pt-4 border-t">
              <h4 className="font-semibold mb-2 text-sm">الشروط والأحكام:</h4>
              <p className="text-xs text-muted-foreground whitespace-pre-wrap">
                {invoice.terms}
              </p>
            </div>
          )}

          {/* الفوتر */}
          <div className="mt-8 pt-4 border-t text-center text-xs text-muted-foreground">
            <p>شكراً لتعاملكم معنا!</p>
            <p className="mt-1">هذه فاتورة إلكترونية ولا تتطلب توقيعاً أو ختماً</p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
