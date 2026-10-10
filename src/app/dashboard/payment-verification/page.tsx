'use client';

import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/ds';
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
      <div className="border-2 border-primary border-t-transparent animate-spin rounded-full h-8 w-8" />
    </div>
  );
}

export default function PaymentVerificationPage() {
  const searchParams = useSearchParams();
  const defaultTab = searchParams.get('tab') || 'sms';

  return (
    <div className="p-4 md:p-6 space-y-6 text-start text-text min-w-0">
      <PageHeader title="التحقق من المدفوعات" description="رسائل SMS والعمليات غير الموثقة" />

      <Tabs defaultValue={defaultTab} className="space-y-6">
        <TabsList className="grid h-auto w-full grid-cols-2 rounded-xl border border-border bg-surface p-1 shadow-sm">
          <TabsTrigger value="sms" className="flex flex-wrap items-center justify-center gap-2 whitespace-normal data-[state=active]:bg-primary/10 data-[state=active]:text-primary rounded-lg py-2.5 font-bold transition-all">
            <MessageSquare className="h-4 w-4" />
            رسائل المدفوعات
          </TabsTrigger>
          <TabsTrigger value="unverified" className="flex flex-wrap items-center justify-center gap-2 whitespace-normal data-[state=active]:bg-primary/10 data-[state=active]:text-primary rounded-lg py-2.5 font-bold transition-all">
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
