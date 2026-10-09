import { loadStatementCycle, statementSources } from './scorecard-sources';
import type { Daily } from './processor';
import type { PerformanceSource } from '../performance';

export async function loadPerformanceSources(cycle: string): Promise<PerformanceSource[]> {
  // Reuse the 60s statement cache: one cycleKey-filtered kpi_daily read for the team.
  const shared = await loadStatementCycle(cycle);
  return Promise.all(shared.users.docs.map(async user => {
    const statement = await statementSources(cycle, user.id, shared);
    return { uid: user.id, name: statement.name, days: (shared.dailyByUid.get(user.id) ?? []).map(d => d.data() as Daily), card: statement.kpi };
  }));
}
