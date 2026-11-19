/**
 * What the parser must return for one job post (brief §5 step 2). Strict on purpose: the
 * model fills only what the post says, and null means "the post doesn't say".
 */
import { z } from 'zod';

/** Pilot tracks. Sub-types are picked later from the supply counter. */
export const SANAD_TRACKS = ['accounting', 'engineering', 'other'] as const;
export type SanadTrack = (typeof SANAD_TRACKS)[number];

const text = (max: number) => z.string().trim().min(1).max(max);

export const SanadRequestedFieldSchema = z.object({
  kind: z.enum(['expected_salary', 'current_salary', 'notice_period', 'code', 'other']),
  /** The post's own wording, e.g. «اكتب الراتب المتوقع» or "mention code ACC-12". */
  label: text(200),
  /** A literal value the post gives (e.g. the code to quote), else null. */
  value: text(100).nullable(),
});

export const SanadJobRequirementsSchema = z.object({
  residency: text(100).nullable(),
  nationality: text(100).nullable(),
  gender: z.enum(['male', 'female']).nullable(),
  /** True when the post asks for completed or exempted military service. */
  militaryServiceRequired: z.boolean(),
  minYears: z.number().int().min(0).max(50).nullable(),
  maxYears: z.number().int().min(0).max(60).nullable(),
  certificates: z.array(text(100)).max(15),
});

export const SanadJobParsedSchema = z.object({
  /** Employer as written; null when the post hides it. */
  employer: text(200).nullable(),
  confidential: z.boolean(),
  role: text(200),
  track: z.enum(SANAD_TRACKS),
  city: text(100).nullable(),
  /** Copied exactly from the post, else null. Checked again in code: it must appear verbatim. */
  applyEmail: text(254).nullable(),
  /** The post's instruction for the email subject line, as written. */
  subjectInstruction: text(300).nullable(),
  requestedFields: z.array(SanadRequestedFieldSchema).max(10),
  requirements: SanadJobRequirementsSchema,
  /** YYYY-MM-DD only when the post states a date. */
  postedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  language: z.enum(['ar', 'en', 'mixed']),
  /** The post asks applicants to pay anything (fees, deposits, paid training). */
  feeRequest: z.boolean(),
  scamSignals: z.array(text(200)).max(10),
});

export type SanadJobParsed = z.infer<typeof SanadJobParsedSchema>;
