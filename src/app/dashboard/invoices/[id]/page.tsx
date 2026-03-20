'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useParams } from 'next/navigation';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ArrowLeft } from 'lucide-react';
import { useUser, useFirestore } from '@/firebase';
import { InvoicePreview } from '@/components/invoices/InvoicePreview';
import { getInvoiceById } from '@/lib/invoice-service';
import type { Invoice } from '@/lib/types';
import { useToast } from '@/hooks/use-toast';

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-96" />
    </div>
  );
}

export default function InvoiceDetailPage() {
  const { user, loading: userLoading } = useUser();
  const firestore = useFirestore();
  const router = useRouter();
  const params = useParams();
  const { toast } = useToast();

  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);

  const invoiceId = params.id as string;

  // جلب الفاتورة
  useEffect(() => {
    if (!firestore || !invoiceId) return;

    const loadInvoice = async () => {
      try {
        setLoading(true);
        const data = await getInvoiceById(firestore, invoiceId);
        setInvoice(data);
      } catch (error) {
        console.error('Error loading invoice:', error);
        toast({
          variant: 'destructive',
          title: 'خطأ',
          description: 'فشل تحميل الفاتورة',
        });
      } finally {
        setLoading(false);
      }
    };

    loadInvoice();
  }, [firestore, invoiceId, toast]);

  const handlePrint = () => {
    window.print();
  };

  const handleDownloadPDF = () => {
    // سيتم تنفيذها لاحقاً باستخدام مكتبة PDF
    toast({
      title: 'قريباً',
      description: 'ميزة تحميل PDF قيد التطوير',
    });
  };

  const handleSendEmail = () => {
    // سيتم تنفيذها لاحقاً
    toast({
      title: 'قريباً',
      description: 'ميزة إرسال البريد الإلكتروني قيد التطوير',
    });
  };

  if (userLoading || loading) {
    return <PageSkeleton />;
  }

  if (!user) {
    router.push('/login');
    return <PageSkeleton />;
  }

  if (!invoice) {
    return (
      <div className="text-center py-12">
        <p className="text-muted-foreground">الفاتورة غير موجودة</p>
        <Button
          variant="outline"
          onClick={() => router.push('/dashboard/invoices')}
          className="mt-4"
        >
          العودة للفواتير
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4 print:hidden">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.push('/dashboard/invoices')}
        >
          <ArrowLeft className="h-4 w-4 mr-2" />
          العودة
        </Button>
        <div className="flex-1">
          <h1 className="text-xl sm:text-2xl font-bold">فاتورة {invoice.invoiceNumber}</h1>
        </div>
      </div>

      {/* عرض الفاتورة */}
      <InvoicePreview
        invoice={invoice}
        onPrint={handlePrint}
        onDownloadPDF={handleDownloadPDF}
        onSendEmail={handleSendEmail}
      />
    </div>
  );
}
