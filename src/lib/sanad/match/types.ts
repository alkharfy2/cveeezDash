import { z } from 'zod';
import { GOVERNORATE_IDS, METRO_IDS, type Governorate, type Metro } from '../jobs/places';
import { SANAD_ROLE_IDS, SANAD_ROLES, type SanadRoleId, type SanadSeniority, type SanadTrack } from '../jobs/roles';
import { SANAD_CERTIFICATE_IDS, SANAD_SKILL_IDS, type JobRequirements, type SanadSkillId } from '../jobs/vocab';
import type { Freshness } from '../jobs/dates';
import { SANAD_TRACK_IDS } from '../tracks';

export type MilitaryStatus = 'completed' | 'exempted' | 'temporary_exemption' | 'postponed' | 'not_applicable';
const unique = <T>(items: T[]): boolean => new Set(items).size === items.length;

/** Only confirmed customer facts enter matching; null explicitly means unknown. */
export const SanadMatchProfileSchema = z.object({
  id: z.string().min(1).max(128).refine((s) => !s.includes('|'), 'id cannot contain |'),
  track: z.enum(SANAD_TRACK_IDS),
  roleIds: z.array(z.enum(SANAD_ROLE_IDS)).min(1).max(4).refine(unique, 'roles must be unique'),
  years: z.number().finite().min(0).max(50).nullable(),
  city: z.object({ governorate: z.enum(GOVERNORATE_IDS).nullable(), metro: z.enum(METRO_IDS).nullable() }),
  restrictToGovernorate: z.boolean(),
  gender: z.enum(['male', 'female']).nullable(),
  militaryStatus: z.enum(['completed', 'exempted', 'temporary_exemption', 'postponed', 'not_applicable']).nullable(),
  nationality: z.string().regex(/^[A-Z]{2}$/).nullable(),
  certificates: z.array(z.enum(SANAD_CERTIFICATE_IDS)).refine(unique, 'certificates must be unique'),
  certificatesComplete: z.boolean(),
  skills: z.array(z.enum(SANAD_SKILL_IDS)).refine(unique, 'skills must be unique'),
  currentEmployer: z.string().max(120).nullable(),
  excludedEmployers: z.array(z.string().max(120)).max(20),
  /** S2#15: current employers Sanad protects on its own (profile, master CV), apart from the customer's 20. */
  protectedEmployers: z.array(z.string().max(120)).max(40).optional(),
  /** They said «من غير إنجليزي»: a title that asks for it is never theirs. Absent = not said. */
  avoidEnglish: z.boolean().optional(),
  answers: z.record(z.boolean()).refine((a) => Object.keys(a).length <= 50, 'at most 50 answers'),
}).refine((p) => p.roleIds.every((id) => SANAD_ROLES[id].track === p.track), {
  path: ['roleIds'], message: 'every role must belong to the profile track',
});
export type SanadMatchProfile = z.infer<typeof SanadMatchProfileSchema>;

export function parseMatchProfile(data: unknown): SanadMatchProfile | null {
  const parsed = SanadMatchProfileSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export interface SanadMatchJob {
  vacancyId: string;
  title: string;
  description?: string;
  applyUrl?: string | null;
  applyEmail?: string | null;
  roleId: SanadRoleId | null;
  track: SanadTrack | null;
  place: { governorate: Governorate | null; metro: Metro | null; nonEgypt: boolean; conflict: boolean; governorates?: Governorate[] };
  seniority: SanadSeniority;
  earliestMs: number | null;
  /** Earliest stated application deadline of the vacancy's live members (S2#11). */
  validThroughMs?: number | null;
  eligible: boolean;
  eligibleEmail: boolean;
  eligibleKit: boolean;
  ambiguousIdentity: boolean;
  employer: { id: string | null; nameKeys: string[]; confidential: boolean };
  requirements: JobRequirements | null;
  skills: SanadSkillId[];
  specializations: SanadSkillId[];
}

export interface Question { key: string; kind: 'profile' | 'job'; text?: string }
export interface RequirementCheck {
  id: string;
  status: 'pass' | 'fail' | 'unknown';
  code: string;
  question?: Question;
  detail?: Record<string, unknown>;
}
export interface RequirementsResult {
  verdict: 'pass' | 'fail' | 'unknown';
  checks: RequirementCheck[];
  questions: Question[];
  approval: 'confidential_employer'[];
  jobDataMissing: boolean;
}
export interface MatchScore {
  score: number;
  components: {
    id: 'role' | 'experience' | 'location' | 'skills';
    points: number;
    max: number;
    code: string;
    detail?: Record<string, unknown>;
  }[];
}
export interface MatchResult {
  profileId: string;
  vacancyId: string;
  job: SanadMatchJob;
  requirements: RequirementsResult;
  score: MatchScore | null;
  freshness: Freshness;
  tieBreak: string;
}
