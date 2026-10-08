'use client';

import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MessageSquare, ShieldAlert } from 'lucide-react';

const SmsPaymentsContent = dynamic(
  () => import('@/app/dashboard/sms-payments/page'),
  { loading: () => <LoadingSpinner /> }
);

const UnverifiedPaymentsContent = dynamic(
  () => import('@/app/dashboard/unverified-payments/page'),
  { loading: () => <LoadingSpinner /> }
);

function LoadingSpinner() {
  return (
    <div className="flex items-center justify-center py-12">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
    </div>
  );
}

export default function PaymentVerificationPage() {
  const searchParams = useSearchParams();
  const defaultTab = searchParams.get('tab') || 'sms';

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold">التحقق من المدفوعات</h1>
        <p className="text-sm text-muted-foreground">رسائل SMS والعمليات غير الموثقة</p>
      </div>

      <Tabs defaultValue={defaultTab} className="space-y-4">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="sms" className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4" />
            رسائل المدفوعات
          </TabsTrigger>
          <TabsTrigger value="unverified" className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4" />
            عمليات غير موثقة
          </TabsTrigger>
        </TabsList>

        <TabsContent value="sms">
          <SmsPaymentsContent />
        </TabsContent>

        <TabsContent value="unverified">
          <UnverifiedPaymentsContent />
        </TabsContent>
      </Tabs>
    </div>
  );
}
