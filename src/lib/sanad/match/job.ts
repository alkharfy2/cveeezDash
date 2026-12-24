import { GOVERNORATE_IDS, hasForeignWorkplace, METRO_IDS } from '../jobs/places';
import { classifierRejects, classifyRole, SANAD_ROLE_IDS, SANAD_ROLES, type SanadSeniority } from '../jobs/roles';
import { roleSpecializations } from '../jobs/specializations';
import { JobRequirementsSchema, SANAD_SKILL_IDS } from '../jobs/vocab';
import type { SanadMatchJob } from './types';

const SENIORITIES: readonly SanadSeniority[] = ['fresh_grad', 'junior_1_3', 'mid_3_5', 'senior_5_plus', 'unspecified'];
function known<T extends string>(ids: readonly T[], value: unknown): T | null {
  return typeof value === 'string' && ids.includes(value as T) ? value as T : null;
}
function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((s): s is string =>
    typeof s === 'string' && s.trim().length > 0 && s.length <= 200) : [];
}

/**
 * The current classifier wins when it recognises the title. A stored role survives only for a missing or unreadable
 * title, never one the classifier vetoes for that role (an IT «Software Architect» is no building architect).
 * Matching, reservation and the allocation ledger all use this one role (review S2#6/#7).
 */
export function effectiveRoleId(data: { title?: unknown; roleId?: unknown }) {
  const stored = known(SANAD_ROLE_IDS, data.roleId);
  if (typeof data.title !== 'string' || !data.title.trim()) return stored;
  return classifyRole(data.title) ?? (stored && !classifierRejects(data.title, stored) ? stored : null);
}
/** Old or malformed stored fields never become optimistic matching facts. */
export function matchJobFromVacancy(
  id: string, data: Record<string, unknown>, employer?: Record<string, unknown> | null,
): SanadMatchJob {
  const roleId = effectiveRoleId(data);
  const title = typeof data.title === 'string' ? data.title : '';
  const requirements = JobRequirementsSchema.safeParse(data.requirements);
  const governorates = GOVERNORATE_IDS.filter(governorate => names(data.governorates).includes(governorate));
  const nameKeys = [...new Set([...names(data.employerNameKeys), ...names(employer?.names)])].sort();
  return {
    vacancyId: id,
    title, specializations: roleSpecializations(title, roleId),
    description: typeof data.description === 'string' ? data.description : '',
    applyUrl: typeof data.applyUrl === 'string' ? data.applyUrl : null,
    applyEmail: typeof data.applyEmail === 'string' ? data.applyEmail : null,
    roleId, track: roleId === null ? null : SANAD_ROLES[roleId].track,
    place: {
      governorate: known(GOVERNORATE_IDS, data.governorate), metro: known(METRO_IDS, data.metro),
      nonEgypt: data.nonEgypt === true,
      // Cached vacancies can predate the workplace check. Both preview and daily ranking use this projection.
      conflict: data.placeConflict === true || hasForeignWorkplace(title, data.description),
      ...(governorates.length ? { governorates } : {}),
    },
    seniority: known(SENIORITIES, data.seniority) ?? 'unspecified',
    earliestMs: typeof data.earliestMs === 'number' && Number.isFinite(data.earliestMs) ? data.earliestMs : null,
    validThroughMs: typeof data.validThroughMs === 'number' && Number.isFinite(data.validThroughMs) ? data.validThroughMs : null,
    eligible: data.eligible === true, eligibleEmail: data.eligibleEmail === true, eligibleKit: data.eligibleKit === true,
    ambiguousIdentity: data.ambiguousIdentity !== false,
    employer: {
      id: typeof data.employerId === 'string' && data.employerId.trim() ? data.employerId : null,
      nameKeys, confidential: nameKeys.length === 0,
    },
    requirements: requirements.success ? requirements.data : null,
    skills: SANAD_SKILL_IDS.filter((skill) => Array.isArray(data.skills) && data.skills.includes(skill)),
  };
}
