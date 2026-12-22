/** Copy-only master contract. All content references are clause ids, never generated prose. */
export type ClauseLang = 'ar' | 'en';
export const UNAPPLIED_EDITS = ['experiences_more', 'courses_more', 'education_details', 'phone_missing', 'skills_layout', 'photo', 'other'] as const;
export type UnappliedEdit = (typeof UNAPPLIED_EDITS)[number];
export interface DutyChoice { id: string; title: string; company: string | null }
export const CLAUSE_KINDS = [
  'name', 'headline', 'summary', 'email', 'phone', 'location', 'link',
  'exp_title', 'exp_company', 'exp_location', 'exp_dates', 'exp_bullet',
  'edu_degree', 'edu_field', 'edu_institution', 'edu_dates', 'edu_note',
  'cert_name', 'cert_issuer', 'cert_date', 'course_name', 'course_provider', 'course_date',
  'activity_name', 'activity_organization', 'activity_date',
  'skill', 'language_name', 'language_level', 'project_name', 'project_desc',
] as const;
export type ClauseKind = (typeof CLAUSE_KINDS)[number];
export interface Clause {
  /** c1, c2, …; stable across corrections, unique within a version. */
  id: string; kind: ClauseKind; lang: ClauseLang;
  /** Collapsed whitespace; caps are enforced by code, with truncation flagged for review. */
  text: string;
  /** null means no text evidence or an approved draft. Legacy drafts used false. */
  verbatim: boolean | null;
  /** sanad_polished (#108): Sanad's professional rewrite of a headline, summary or bullet, checked
   * line by line against the clauses it cites; the customer approves it with the PDF. */
  origin: 'extracted' | 'customer_edit' | 'customer_approved' | 'sanad_polished';
  /** Master-only dependencies and original wording for a checked rewrite. */
  basis?: { cites: string[]; evidence: BasisClause[]; restore: BasisClause[]; years?: number | null };
}
export type BasisClause = Omit<Clause, 'basis'>;
/** Flat copies for stored evidence and for boundaries outside the master. */
export function withoutBasis({ basis: _basis, ...clause }: Clause): BasisClause {
  return clause;
}
/** YYYY-MM; month 00 represents a year with no stated month. */
export type YearMonth = `${number}-${string}`;
export interface MasterSections {
  name: string | null; headline: string | null; summary: string[];
  contact: { email: string | null; phone: string | null; location: string | null; links: string[] };
  experiences: { id: string; title: string; company: string | null; location: string | null; dates: string | null;
    start: YearMonth | null; end: YearMonth | 'present' | null; bullets: string[] }[];
  education: { id: string; degree: string | null; field: string | null; institution: string | null; dates: string | null;
    end: YearMonth | null; notes: string[] }[];
  certifications: { id: string; name: string; issuer: string | null; date: string | null }[];
  courses: { id: string; name: string; provider: string | null; date: string | null }[];
  activities: { id: string; name: string; organization: string | null; date: string | null }[];
  skills: string[]; languages: { id: string; name: string; level: string | null }[];
  projects: { id: string; name: string; description: string | null }[];
}
export interface MasterCv {
  schemaVersion: 1; version: number;
  /** sha256 of canonical JSON {clauses, sections}, omitting empty activities for legacy compatibility;
   * excludes version and review metadata. */
  hash: string; lang: 'ar' | 'en' | 'mixed'; clauses: Clause[]; sections: MasterSections;
  source: { kinds: ('pdf' | 'image' | 'text' | 'voice_transcript')[]; textLayer: boolean; promptVersion: string; truncated?: boolean; droppedKinds?: ClauseKind[] };
  reviewRequired: boolean;
  reviewReasons: ('not_verbatim' | 'no_text_layer' | 'voice_source' | 'truncated_intake')[];
}
export type MasterOutcome = { ok: true; master: MasterCv; changes?: string } | { ok: false;
  error: 'ambiguous_target' | 'precheck' | 'not_cv' | 'unreadable' | 'invalid_output' | 'unavailable' | 'budget_exhausted' | 'no_provider' };
export function clauseCap(kind: ClauseKind): number {
  return kind === 'name' ? 120 : kind === 'summary' || kind === 'exp_bullet' ? 400 : kind === 'skill' ? 80 : 200;
}
