import type { Firestore } from 'firebase-admin/firestore';
import { MAX_AGE_DAYS } from '../jobs/dates';
import { matchJobFromVacancy } from './job';
import type { SanadMatchJob } from './types';
import { jobVisible } from '../jobs/visibility';

/** Bounded public matching projection; the limit retains the most recently seen vacancies. */
export async function loadRecentMatchJobs(
  db: Firestore, nowMs: number, opts?: { limit?: number; includeSynthetic?: boolean },
): Promise<{ jobs: SanadMatchJob[]; read: number }> {
  const snapshot = await db.collection('sanad_vacancies')
    .where('lastSeenMs', '>=', nowMs - MAX_AGE_DAYS * 86_400_000)
    .orderBy('lastSeenMs', 'desc')
    .limit(opts?.limit ?? 1500)
    .select('title', 'description', 'applyEmail', 'applyUrl', 'roleId', 'governorate', 'metro', 'nonEgypt', 'placeConflict', 'seniority',
      'earliestMs', 'validThroughMs', 'eligible', 'eligibleEmail', 'eligibleKit', 'ambiguousIdentity',
      'employerId', 'employerNameKeys', 'requirements', 'skills', 'synthetic')
    .get();
  // Stable traversal fixes which example represents an aggregated reason/question in the staff demo.
  const jobs = snapshot.docs.filter(doc => jobVisible(doc.data(), opts?.includeSynthetic))
    .map((doc) => matchJobFromVacancy(doc.id, doc.data()))
    .sort((a, b) => a.vacancyId < b.vacancyId ? -1 : a.vacancyId > b.vacancyId ? 1 : 0);
  return { jobs, read: snapshot.size };
}
