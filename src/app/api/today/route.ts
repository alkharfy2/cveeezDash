import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { createTodayHandler } from '@/lib/kpi/server/today-api';
import { loadToday, todayLiveSources } from '@/lib/kpi/server/today-sources';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createTodayHandler({
  authorize: requireCapability,
  load: (viewer, now) => loadToday(getAdminDb(), viewer, now, { live: todayLiveSources(getAdminDb()) }),
});
