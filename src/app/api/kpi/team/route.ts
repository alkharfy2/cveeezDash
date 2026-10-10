import { requireCapability } from '@/lib/api-auth';
import { createPerformanceHandler } from '@/lib/kpi/server/performance-api';
import { loadPerformanceSources, loadFrozenPerformanceTeam } from '@/lib/kpi/server/performance-sources';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createPerformanceHandler({ authorize: requireCapability, load: loadPerformanceSources, frozen: loadFrozenPerformanceTeam }, 'team');
