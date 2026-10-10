import { getAdminDb } from '@/lib/firebase-admin';
import { closedCycleVersion } from '@/lib/kpi/server/cycle-store';
import type { TeamMember } from '@/lib/kpi/performance';
import { requireCapability } from '@/lib/api-auth';
import { createPerformanceHandler } from '@/lib/kpi/server/performance-api';
import { loadPerformanceSources } from '@/lib/kpi/server/performance-sources';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createPerformanceHandler({ authorize: requireCapability, load: loadPerformanceSources, frozen: async cycle => (await closedCycleVersion(getAdminDb(), cycle))?.team as TeamMember[] ?? null }, 'team');
