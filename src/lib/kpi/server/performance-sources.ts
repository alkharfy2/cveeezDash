import { closedCycleVersion } from './cycle-store';
import { getAdminDb } from '../../firebase-admin';
import { loadStatementCycle, statementSources, closedStatementRows } from './scorecard-sources';
import type { Daily } from './processor';
import { teamPerformance, type PerformanceSource, type SaleAmount, type TeamMember } from '../performance';
import type { DocumentData } from 'firebase-admin/firestore';

/** Period totals need only when/how much/whether it counts — not customers or ids. */
const saleAmounts = (lines: unknown): SaleAmount[] | undefined => Array.isArray(lines)
  ? lines.map((l: DocumentData) => ({ date: Number(l.date), amount: Number(l.amount) || 0, counted: l.counted === true }))
  : undefined;

export async function loadPerformanceSources(cycle: string): Promise<PerformanceSource[]> {
  const frozen = await closedCycleVersion(getAdminDb(), cycle);
  if (frozen) return frozenPerformanceSources(cycle, frozen);
  // Reuse the 60s statement cache: one cycleKey-filtered kpi_daily read for the team.
  const shared = await loadStatementCycle(cycle);
  return Promise.all(shared.users.docs.filter(user => (user.data().isActive !== false && !user.data().archivedAt) || shared.dailyByUid.has(user.id)).map(async user => {
    const statement = await statementSources(cycle, user.id, shared);
    return { uid: user.id, name: statement.name, days: (shared.dailyByUid.get(user.id) ?? []).map(d => d.data() as Daily), card: statement.kpi, sales: saleAmounts(statement.sales) };
  }));
}

async function frozenPerformanceSources(cycle: string, frozen: DocumentData): Promise<PerformanceSource[]> {
  const rows = await closedStatementRows(getAdminDb(), cycle, frozen);
  return (frozen.performanceSources as PerformanceSource[]).map(source => {
    const row = rows.find(s => s.uid === source.uid);
    return { ...source, card: row?.kpi ?? source.card, sales: saleAmounts(row?.sales) ?? source.sales };
  });
}
export async function loadFrozenPerformanceTeam(cycle: string): Promise<TeamMember[] | null> {
  const frozen = await closedCycleVersion(getAdminDb(), cycle);
  if (!frozen) return null;
  if (!frozen.statements.some((s: DocumentData) => s.payrollInput)) return frozen.team as TeamMember[];
  return teamPerformance(cycle, await frozenPerformanceSources(cycle, frozen));
}
