'use client';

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
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Users className="h-6 w-6" />
          المودريتورز
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          المتابعة المباشرة + سجل الحضور والانضباط اليومي. متاح لكل الفريق.
        </p>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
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
