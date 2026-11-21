import { seniorityFromYears, type SanadSeniority } from '../jobs/roles';
import type { MatchScore, RequirementsResult, SanadMatchJob, SanadMatchProfile } from './types';

const BANDS: readonly SanadSeniority[] = ['fresh_grad', 'junior_1_3', 'mid_3_5', 'senior_5_plus'];

export function scoreMatch(profile: SanadMatchProfile, job: SanadMatchJob, h1: RequirementsResult): MatchScore | null {
  if (h1.verdict === 'fail') return null;
  const components: MatchScore['components'] = [];
  const add = (id: MatchScore['components'][number]['id'], points: number, max: number,
    code: string, detail?: Record<string, unknown>): void => {
    components.push({ id, points, max, code, ...(detail ? { detail } : {}) });
  };
  const index = job.roleId === null ? -1 : profile.roleIds.indexOf(job.roleId);
  add('role', [35, 28, 22, 18][index] ?? 0, 35, index === 0 ? 'role_primary' : 'role_secondary');

  const years = profile.years;
  const req = job.requirements;
  if (years === null) add('experience', 15, 30, 'years_unknown');
  else if (req !== null && !req.conflicts.includes('experience') && (req.minYears !== null || req.maxYears !== null)) {
    if (req.minYears !== null && years < req.minYears) add('experience', 15, 30, 'near_min');
    else if (req.maxYears !== null && years > req.maxYears) add('experience', 18, 30, 'above_range');
    else add('experience', 30, 30, 'in_range');
  } else if (job.seniority === 'unspecified') add('experience', 20, 30, 'band_unspecified');
  else {
    const distance = Math.abs(BANDS.indexOf(seniorityFromYears(years)) - BANDS.indexOf(job.seniority));
    add('experience', distance === 0 ? 26 : distance === 1 ? 16 : 6, 30,
      distance === 0 ? 'band_match' : distance === 1 ? 'band_adjacent' : 'band_far');
  }

  const location = h1.checks.find((check) => check.id === 'location');
  const locationCode = location?.status === 'pass' ? location.code : 'location_unknown';
  add('location', locationCode === 'same_governorate' ? 15 : locationCode === 'same_metro' ? 11 : 0, 15, locationCode);

  const listed = new Set<string>([...job.skills, ...(job.requirements?.preferredCertificates ?? [])]);
  const held = new Set<string>([...profile.skills, ...profile.certificates]);
  if (listed.size === 0) add('skills', 12, 20, 'skills_not_listed');
  else {
    const covered = [...listed].filter((id) => held.has(id)).length;
    const needed = Math.min(listed.size, 4);
    add('skills', Math.round(20 * Math.min(covered, needed) / needed), 20, 'skills_matched', { covered, listed: listed.size });
  }
  return { score: components.reduce((total, c) => total + c.points, 0), components };
}
