import { judgeFreshness } from '../jobs/dates';
import type { MatchPolicy } from '../match/policy';
import { samePost } from '../match/post-identity';
import { rankProfilesForJob } from '../match/rank';
import type { MatchResult, SanadMatchJob, SanadMatchProfile } from '../match/types';
import type { AllocScope } from './types';

export type EmployerRole = `${string}|${string}`;
export interface AllocationProfile {
  convId: string; scope: AllocScope; profile: SanadMatchProfile; emailAllowed: boolean;
  dayRemaining: number; blockedEmployerRoles: Set<EmployerRole>;
}
export interface AllocationJob {
  job: SanadMatchJob; canonicalEmployerId: string;
  email: { sourcePostingId: string; inbox: string } | null;
  kit: { sourcePostingId: string } | null; needsApproval: boolean;
  slotsLeft: Record<AllocScope, number>; heldBy: Record<AllocScope, string[]>;
  /** Snapshot-local cache: matching is done once, before the bounded ledger joins. */
  rankedProfiles?: MatchResult[];
}
export interface AllocationPlanInput {
  profiles: AllocationProfile[]; jobs: AllocationJob[];
  backstopLeft: Record<AllocScope, Record<EmployerRole, number>>;
  policy: MatchPolicy; nowMs: number; holidays?: ReadonlySet<string>;
  onRefusal?: (convId: string, reason: string) => void;
}
export interface PlannedAssignment {
  convId: string; scope: AllocScope; vacancyId: string; channel: 'email' | 'kit'; sourcePostingId: string;
  score: number; tieBreak: string; policyVersion: string; rank: number; needsApproval: boolean;
  employerId: string; roleId: string;
}
const textOrder = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function planAllocationBatch(input: AllocationPlanInput): { assignments: PlannedAssignment[]; candidatePairs: number } {
  const profiles = new Map(input.profiles.map(p => [p.convId, p]));
  const pairs: { assignment: Omit<PlannedAssignment, 'rank'>; fresh: boolean; earliestMs: number | null }[] = [];
  for (const job of input.jobs) {
    const freshness = judgeFreshness(job.job.earliestMs, input.nowMs, input.holidays, job.job.validThroughMs);
    if (freshness.expired || !job.job.roleId) continue;
    for (const scope of ['live', 'test'] as const) {
      const ranked = job.rankedProfiles
        ? job.rankedProfiles.filter(r => profiles.get(r.profileId)?.scope === scope)
        : rankProfilesForJob(job.job, input.profiles.filter(p => p.scope === scope).map(p => p.profile), input);
      for (const match of ranked) {
        const p = profiles.get(match.profileId);
        const key: EmployerRole = `${job.canonicalEmployerId}|${job.job.roleId}`;
        if (!p) continue;
        if (job.heldBy[scope].includes(p.convId)) { input.onRefusal?.(p.convId, 'already_held'); continue; }
        if (p.blockedEmployerRoles.has(key)) { input.onRefusal?.(p.convId, 'employer_reapply'); continue; }
        const channel = job.email && p.emailAllowed ? 'email' : job.kit ? 'kit' : null;
        if (!channel) { input.onRefusal?.(p.convId, 'no_channel'); continue; }
        pairs.push({ fresh: freshness.fresh, earliestMs: job.job.earliestMs, assignment: {
          convId: p.convId, scope, vacancyId: job.job.vacancyId, channel,
          sourcePostingId: (channel === 'email' ? job.email! : job.kit!).sourcePostingId,
          score: match.score!.score, tieBreak: match.tieBreak, policyVersion: input.policy.version,
          needsApproval: job.needsApproval, employerId: job.canonicalEmployerId, roleId: job.job.roleId,
        } });
      }
    }
  }
  pairs.sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.assignment.score - a.assignment.score
    || (a.earliestMs === b.earliestMs ? 0 : a.earliestMs === null ? 1 : b.earliestMs === null ? -1 : b.earliestMs - a.earliestMs)
    || textOrder(a.assignment.tieBreak, b.assignment.tieBreak)
    || textOrder(a.assignment.vacancyId, b.assignment.vacancyId) || textOrder(a.assignment.convId, b.assignment.convId));
  const slots = new Map(input.jobs.map(j => [j.job.vacancyId, { ...j.slotsLeft }]));
  const backstop = { live: { ...input.backstopLeft.live }, test: { ...input.backstopLeft.test } };
  const remaining = new Map(input.profiles.map(p => [p.convId, p.dayRemaining]));
  const given = new Map<string, Set<EmployerRole>>();
  // The same advertisement under another id (a second channel, posted again tomorrow) is not a new job for a paying customer.
  const byId = new Map(input.jobs.map(j => [j.job.vacancyId, j.job]));
  const seen = new Map(input.profiles.map(p => [p.convId, input.jobs.filter(j => j.heldBy[p.scope].includes(p.convId)).map(j => j.job)]));
  const assignments: PlannedAssignment[] = [];
  for (const { assignment: a } of pairs) {
    const key: EmployerRole = `${a.employerId}|${a.roleId}`, slot = slots.get(a.vacancyId)!;
    const refused = !(slot[a.scope] > 0) ? 'vacancy_cap' : !(backstop[a.scope][key] > 0) ? 'employer_cap'
      : !(remaining.get(a.convId)! > 0) ? 'customer_day_cap' : given.get(a.convId)?.has(key) ? 'duplicate_employer'
      : seen.get(a.convId)!.some(job => samePost(job, byId.get(a.vacancyId)!, true)) ? 'same_post' : null;
    if (refused) { input.onRefusal?.(a.convId, refused); continue; }
    slot[a.scope]--; backstop[a.scope][key]--; remaining.set(a.convId, remaining.get(a.convId)! - 1);
    if (!given.has(a.convId)) given.set(a.convId, new Set());
    given.get(a.convId)!.add(key); seen.get(a.convId)!.push(byId.get(a.vacancyId)!);
    assignments.push({ ...a, rank: assignments.length + 1 });
  }
  return { assignments, candidatePairs: pairs.length };
}
export function planAllocations(input: AllocationPlanInput): PlannedAssignment[] {
  return planAllocationBatch(input).assignments;
}
