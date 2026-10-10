import { closedCycleVersion } from './cycle-store';
import { getAdminDb } from '../../firebase-admin';
import { loadStatementCycle, statementSources } from './scorecard-sources';
import type { Daily } from './processor';
import type { PerformanceSource } from '../performance';

export async function loadPerformanceSources(cycle: string): Promise<PerformanceSource[]> {
  const frozen = await closedCycleVersion(getAdminDb(), cycle);
  if (frozen) return frozen.performanceSources as PerformanceSource[];
  // Reuse the 60s statement cache: one cycleKey-filtered kpi_daily read for the team.
  const shared = await loadStatementCycle(cycle);
  return Promise.all(shared.users.docs.filter(user => (user.data().isActive !== false && !user.data().archivedAt) || shared.dailyByUid.has(user.id)).map(async user => {
    const statement = await statementSources(cycle, user.id, shared);
    return { uid: user.id, name: statement.name, days: (shared.dailyByUid.get(user.id) ?? []).map(d => d.data() as Daily), card: statement.kpi };
  }));
}
