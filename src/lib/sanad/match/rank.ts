import { createHash } from 'node:crypto';
import { DEFAULT_EG_HOLIDAYS, judgeFreshness } from '../jobs/dates';
import type { MatchPolicy } from './policy';
import { evaluateRequirements, type MatchContext } from './requirements';
import { scoreMatch } from './score';
import type { MatchResult, SanadMatchJob, SanadMatchProfile } from './types';

export function matchJob(profile: SanadMatchProfile, job: SanadMatchJob, ctx: MatchContext): MatchResult {
  const requirements = evaluateRequirements(profile, job, ctx);
  return {
    profileId: profile.id, vacancyId: job.vacancyId, job, requirements,
    score: scoreMatch(profile, job, requirements),
    freshness: judgeFreshness(job.earliestMs, ctx.nowMs, ctx.holidays ?? new Set(DEFAULT_EG_HOLIDAYS), job.validThroughMs),
    tieBreak: createHash('sha256').update(`${job.vacancyId}|${profile.id}`).digest('hex'),
  };
}

export function previewEligible(r: MatchResult, policy: MatchPolicy): boolean {
  return ['job_open', 'role', 'location'].every((id) => r.requirements.checks.some((c) => c.id === id && c.status === 'pass'))
    && r.requirements.verdict !== 'fail' && r.score !== null && r.score.score >= policy.minScore;
}
/** Applications must meet both stated experience bounds; tolerances are for the free market preview. */
export function allocationEligible(r: MatchResult, policy: MatchPolicy): boolean {
  return r.requirements.verdict === 'pass' && !r.requirements.jobDataMissing && !r.job.ambiguousIdentity
    && !r.requirements.checks.some((c) => c.id === 'experience' && ['experience_near_min', 'experience_above_range'].includes(c.code))
    && r.score !== null && r.score.score >= policy.minScore;
}

const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
function assertUnique(ids: readonly string[], kind: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw new Error(`duplicate ${kind}: ${id}`);
    seen.add(id);
  }
}

export function rankJobsForProfile(
  profile: SanadMatchProfile, jobs: readonly SanadMatchJob[], ctx: MatchContext & { mode: 'preview' | 'allocation' },
): MatchResult[] {
  assertUnique(jobs.map((job) => job.vacancyId), 'vacancyId');
  const eligible = ctx.mode === 'preview' ? previewEligible : allocationEligible;
  return jobs.map((job) => matchJob(profile, job, ctx)).filter((r) => eligible(r, ctx.policy)).sort((a, b) => {
    if (ctx.mode === 'preview' && a.requirements.verdict !== b.requirements.verdict) {
      return a.requirements.verdict === 'pass' ? -1 : 1;
    }
    return Number(b.freshness.fresh) - Number(a.freshness.fresh)
      || b.score!.score - a.score!.score
      || (a.job.earliestMs === b.job.earliestMs ? 0 : a.job.earliestMs === null ? 1
        : b.job.earliestMs === null ? -1 : b.job.earliestMs - a.job.earliestMs)
      || compareText(a.tieBreak, b.tieBreak) || compareText(a.vacancyId, b.vacancyId);
  });
}

export function rankProfilesForJob(
  job: SanadMatchJob, profiles: readonly SanadMatchProfile[], ctx: MatchContext,
): MatchResult[] {
  assertUnique(profiles.map((profile) => profile.id), 'profile id');
  return profiles.map((profile) => matchJob(profile, job, ctx)).filter((r) => allocationEligible(r, ctx.policy))
    .sort((a, b) => b.score!.score - a.score!.score || compareText(a.tieBreak, b.tieBreak) || compareText(a.profileId, b.profileId));
}
