'use client';

import React, { useMemo } from 'react';
import { useUser, useDoc, useFirestore } from '@/firebase';
import { doc, DocumentReference } from 'firebase/firestore';
import type { User } from '@/lib/types';
import ModeratorDashboard from '@/components/dashboard/moderator-dashboard';
import DesignerDashboard from '@/components/dashboard/designer-dashboard';
import AdminDashboard from '@/components/dashboard/admin-dashboard';
import ClientDashboard from '@/components/dashboard/client-dashboard';
import TeamLeaderDashboard from '@/components/dashboard/team-leader-dashboard';
import { Skeleton } from '@/components/ui/skeleton';

function DashboardSkeleton() {
  return (
    <div className="flex flex-col gap-4 sm:gap-8">
      <div className="flex justify-between items-center">
        <div>
          <Skeleton className="h-9 w-full sm:w-72 mb-2" />
          <Skeleton className="h-5 w-full sm:w-96" />
        </div>
        <Skeleton className="h-10 w-32" />
      </div>
       <section aria-labelledby="financials-title">
        <h2 id="financials-title" className="sr-only">Financials</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
        </div>
      </section>
      <section aria-labelledby="kpis-title">
        <h2 id="kpis-title" className="sr-only">Key Performance Indicators</h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      </section>
      <section className="grid grid-cols-1 gap-4 sm:gap-8 lg:grid-cols-2">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </section>
    </div>
  );
}


export default function DashboardPage() {
  const { user, loading: userLoading } = useUser();
  const firestore = useFirestore();

  const userProfileRef = useMemo(() => {
    if (!firestore || !user) return null;
    return doc(firestore, 'users', user.uid) as DocumentReference<User>;
  }, [firestore, user]);

  const { data: userProfile, loading: profileLoading } = useDoc<User>(userProfileRef);

  if (userLoading || profileLoading || !userProfile) {
    return <DashboardSkeleton />;
  }

  switch (userProfile.role) {
    case 'moderator':
      return <ModeratorDashboard user={userProfile} />;
    case 'admin':
      return <AdminDashboard user={userProfile} />;
    case 'designer':
      return <DesignerDashboard user={userProfile} />;
    case 'client':
      return <ClientDashboard user={userProfile} />;
    case 'team_leader':
    case 'designer_manager':
    case 'moderator_manager':
      return <TeamLeaderDashboard user={userProfile} />;
    default:
      return <div>Unknown role. Please contact support.</div>;
  }
}
