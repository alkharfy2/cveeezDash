import type { Firestore } from 'firebase-admin/firestore';
import { MAX_AGE_DAYS } from '../jobs/dates';
import { DEMO_MATCH_PROFILES, DEMO_PROFILE_LABEL_AR } from './fixtures';
import { matchJobFromVacancy } from './job';
import { loadMatchPolicy, type MatchPolicy } from './policy';
import { matchJob, rankJobsForProfile } from './rank';
import { exclusionReasonAr, matchReasonsAr, questionAr } from './reasons';
import type { RequirementsResult, SanadMatchJob } from './types';

export interface MatchPreviewItem {
  vacancyId: string;
  title: string;
  roleId: SanadMatchJob['roleId'];
  governorate: SanadMatchJob['place']['governorate'];
  metro: SanadMatchJob['place']['metro'];
  score: number;
  verdict: RequirementsResult['verdict'];
  fresh: boolean;
  channel: 'email' | 'kit' | null;
  reasons: string[];
  questions: string[];
  approval: RequirementsResult['approval'];
}

export interface MatchPreviewReport {
  generatedAtMs: number;
  policy: MatchPolicy;
  vacanciesRead: number;
  profiles: {
    profileId: string;
    label: string;
    inRole: number;
    previewCount: number;
    allocationCount: number;
    top: MatchPreviewItem[];
    excluded: { code: string; count: number; reason: string }[];
    unknowns: { key: string; count: number; question: string | null }[];
  }[];
}

const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/** Read-only staff demo: one bounded vacancy query, no employer/customer reads or writes. */
export async function buildMatchPreview(
  db: Firestore, nowMs: number, opts?: { limit?: number },
): Promise<MatchPreviewReport> {
  const policy = await loadMatchPolicy(db);
  const snapshot = await db.collection('sanad_vacancies')
    .where('lastSeenMs', '>=', nowMs - MAX_AGE_DAYS * 86_400_000)
    .limit(opts?.limit ?? 1500)
    .select('title', 'roleId', 'governorate', 'metro', 'nonEgypt', 'placeConflict', 'seniority',
      'earliestMs', 'eligible', 'eligibleEmail', 'eligibleKit', 'ambiguousIdentity',
      'employerId', 'employerNameKeys', 'requirements', 'skills')
    .get();
  // Stable traversal also fixes which example text represents an aggregated reason/question.
  const jobs = snapshot.docs.map((d) => matchJobFromVacancy(d.id, d.data()))
    .sort((a, b) => compareText(a.vacancyId, b.vacancyId));
  const ctx = { nowMs, policy };
  return {
    generatedAtMs: nowMs, policy, vacanciesRead: snapshot.size,
    profiles: DEMO_MATCH_PROFILES.map((profile) => {
      const inRole = jobs.map((job) => matchJob(profile, job, ctx))
        .filter((r) => r.requirements.checks.some((c) => c.id === 'role' && c.status === 'pass'));
      const preview = rankJobsForProfile(profile, jobs, { ...ctx, mode: 'preview' });
      const allocationCount = rankJobsForProfile(profile, jobs, { ...ctx, mode: 'allocation' }).length;
      const excluded = new Map<string, { code: string; count: number; reason: string }>();
      const unknowns = new Map<string, { key: string; count: number; question: string | null }>();
      const addUnknown = (key: string, question: string | null): void => {
        const entry = unknowns.get(key) ?? { key, count: 0, question };
        entry.count++;
        unknowns.set(key, entry);
      };
      for (const r of inRole) {
        if (r.requirements.verdict === 'fail') {
          const first = r.requirements.checks.find((c) => c.status === 'fail')!;
          const entry = excluded.get(first.code) ?? {
            code: first.code, count: 0, reason: exclusionReasonAr(first, r.job) ?? 'الشروط مش مناسبة',
          };
          entry.count++;
          excluded.set(first.code, entry);
        } else {
          for (const q of r.requirements.questions) addUnknown(q.key, questionAr(q));
          if (r.requirements.jobDataMissing) addUnknown('job_data', null);
        }
      }
      return {
        profileId: profile.id, label: DEMO_PROFILE_LABEL_AR[profile.id], inRole: inRole.length,
        previewCount: preview.length, allocationCount,
        top: preview.slice(0, 5).map((r): MatchPreviewItem => ({
          vacancyId: r.vacancyId, title: r.job.title, roleId: r.job.roleId,
          governorate: r.job.place.governorate, metro: r.job.place.metro,
          score: r.score!.score, verdict: r.requirements.verdict, fresh: r.freshness.fresh,
          channel: r.job.eligibleEmail ? 'email' : r.job.eligibleKit ? 'kit' : null,
          reasons: matchReasonsAr(r, profile), questions: r.requirements.questions.map(questionAr),
          approval: r.requirements.approval,
        })),
        excluded: [...excluded.values()].sort((a, b) => b.count - a.count || compareText(a.code, b.code)).slice(0, 6),
        unknowns: [...unknowns.values()].sort((a, b) => b.count - a.count || compareText(a.key, b.key)).slice(0, 6),
      };
    }),
  };
}
