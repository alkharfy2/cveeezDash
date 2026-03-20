'use client';

import {
  SidebarProvider,
  SidebarInset,
} from "@/components/ui/sidebar";
import DashboardHeader from "@/components/dashboard/header";
import { DashboardSidebar } from "@/components/dashboard/sidebar";
import { BottomNavigation } from "@/components/dashboard/bottom-navigation";
import { useUser } from "@/firebase";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { QuickCreateProvider } from "@/contexts/QuickCreateContext";

function DashboardContent({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, loading } = useUser();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user) {
      router.push('/login');
    }
  }, [user, loading, router]);

  if (loading || !user) {
    return (
        <div className="flex items-center justify-center min-h-screen">
            <div className="text-2xl">Loading...</div>
        </div>
    )
  }

  return (
    <SidebarProvider>
      <QuickCreateProvider>
        <DashboardSidebar />
        <SidebarInset className="overflow-x-hidden max-w-full">
          <DashboardHeader />
          <main className="p-3 sm:p-4 md:p-6 lg:p-8 pb-28 md:pb-8 min-w-0 max-w-full overflow-x-hidden">
            <ErrorBoundary>
              {children}
            </ErrorBoundary>
          </main>
          <BottomNavigation />
        </SidebarInset>
      </QuickCreateProvider>
    </SidebarProvider>
  );
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <DashboardContent>{children}</DashboardContent>;
}
