'use client';

import { PageHeader } from '@/components/ds';
import { useState } from 'react';
import { useUser } from '@/firebase';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Users, Activity, CalendarCheck } from 'lucide-react';
import { LiveBoard } from './live-board';
import { AttendancePanel } from './attendance-panel';

const OVERRIDE_ROLES = ['admin', 'moderator_manager', 'team_leader'];

export default function ModeratorsHubPage() {
  const { user } = useUser();
  // Read the initial tab from the URL once (client-only — avoids a useSearchParams
  // Suspense boundary). The redirect from /moderators-attendance lands here.
  const [tab, setTab] = useState(() => (
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('view') === 'attendance'
      ? 'attendance' : 'live'
  ));

  const role = (user as { role?: string } | null)?.role || '';
  const canOverride = OVERRIDE_ROLES.includes(role);

  return (
    <div className="space-y-4">
      <PageHeader title={<span className="flex items-center gap-2">
          <Users className="h-6 w-6" />
          المودريتورز
        </span>} description={<>
          المتابعة المباشرة + سجل الحضور والانضباط اليومي. متاح لكل الفريق.
        </>} />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="rounded-full bg-muted p-1">
          <TabsTrigger value="live" className="gap-1.5"><Activity className="h-4 w-4" /> مباشر</TabsTrigger>
          <TabsTrigger value="attendance" className="gap-1.5"><CalendarCheck className="h-4 w-4" /> الحضور والانضباط</TabsTrigger>
        </TabsList>
        <TabsContent value="live" className="mt-4">
          <LiveBoard />
        </TabsContent>
        <TabsContent value="attendance" className="mt-4">
          <AttendancePanel canOverride={canOverride} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
