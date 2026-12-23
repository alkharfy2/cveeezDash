'use client';

import React, { useEffect, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useUser, useDoc, useFirestore } from '@/firebase';
import { doc, DocumentReference } from 'firebase/firestore';
import type { User } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useLanguage } from '@/contexts/LanguageContext';
import { isFirestoreCacheLost, reloadForLostCache } from '@/firebase/firestore/cache-lost';
import { TodayDashboard } from '@/components/dashboard/today-dashboard';
import { DailyCheckinWidget } from '@/components/dashboard/daily-checkin-widget';
import { canOpen } from '@/lib/access/routes';
import { isAttendanceTracked } from '@/lib/attendance/employee-config';

// Lazy-load role-specific dashboards — user only downloads their own role's bundle
const ModeratorDashboard = dynamic(() => import('@/components/dashboard/moderator-dashboard'), { ssr: false });
const DesignerDashboard = dynamic(() => import('@/components/dashboard/designer-dashboard'), { ssr: false });
const AdminDashboard = dynamic(() => import('@/components/dashboard/admin-dashboard'), { ssr: false });
const ClientDashboard = dynamic(() => import('@/components/dashboard/client-dashboard'), { ssr: false });
const TeamLeaderDashboard = dynamic(() => import('@/components/dashboard/team-leader-dashboard'), { ssr: false });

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
  const { t } = useLanguage();

  // Keyed on the uid, not the user object: the profile snapshot replaces that object right after
  // the cached one, which re-subscribed this doc, flashed the skeleton and remounted every
  // dashboard below (their listeners and the Today fetch) on each visit.
  const uid = user?.uid;
  const userProfileRef = useMemo(() => {
    if (!firestore || !uid) return null;
    return doc(firestore, 'users', uid) as DocumentReference<User>;
  }, [firestore, uid]);

  const { data: userProfile, loading: profileLoading, error: profileError } = useDoc<User>(userProfileRef);

  const cacheLost = !userProfile && isFirestoreCacheLost(profileError);
  useEffect(() => {
    if (cacheLost) reloadForLostCache();
  }, [cacheLost]);

  // A failed profile read never recovers by itself: say so instead of an endless skeleton.
  if (!userLoading && !profileLoading && !userProfile && profileError) {
    return (
      <div role="alert" className="flex min-h-[50vh] flex-col items-center justify-center gap-4 text-center">
        <p className="text-lg">{t('error.generic')}</p>
        <Button onClick={() => window.location.reload()}>{t('common.retry')}</Button>
      </div>
    );
  }

  if (userLoading || profileLoading || !userProfile) {
    return <DashboardSkeleton />;
  }

  // Daily check-in widget for tracked staff (same rule as the sweep). It sits FIRST: below the Today
  // dashboard it was a long scroll away, so moderators found check-in once and never the check-out.
  const attendanceTracked = isAttendanceTracked(userProfile);

  // «لوحة التحكم» taken away in «الصلاحيات»: check-in/out only (the route guard sends untracked staff
  // to their first tab instead).
  if (!canOpen(userProfile, 'dashboard.view')) {
    return attendanceTracked ? <DailyCheckinWidget user={userProfile} /> : null;
  }

  const dash = (() => {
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
  })();

  return (
    <div className="flex flex-col gap-4 sm:gap-8">
      {attendanceTracked && <DailyCheckinWidget user={userProfile} />}
      {['admin', 'moderator', 'team_leader', 'moderator_manager'].includes(userProfile.role) && <><TodayDashboard uid={user!.uid} /><div className="border-t-2 border-border pt-6"><h2 className="text-xl font-bold">لوحة التحكم القديمة</h2></div></>}
      {dash}
    </div>
  );
}
