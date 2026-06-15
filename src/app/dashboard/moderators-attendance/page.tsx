'use client';

// Consolidated into the unified Moderators hub (/dashboard/moderators-live).
// Kept as a redirect so old links/bookmarks land on the attendance tab.
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function ModeratorsAttendanceRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/dashboard/moderators-live?view=attendance');
  }, [router]);
  return (
    <div className="flex items-center justify-center py-20 text-sm text-muted-foreground">
      جارٍ التحويل إلى صفحة المودريتورز…
    </div>
  );
}
