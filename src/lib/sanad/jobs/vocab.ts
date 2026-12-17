/**
 * Shared matching vocabulary (PLAN.md v1.4 Phase H-core): canonical skill and certificate ids, and the
 * shape of a job's hard requirements as Sanad stores it on postings and vacancies.
 *
 * Both sides speak these ids: the job side (code extraction at intake, `requirements-extract.ts`) and
 * the customer side (CV facts → profile, Phase F). Matching (`../match/`) compares ids, never free text.
 * Adding an id is safe; renaming or removing one orphans stored data — bump REQUIREMENTS_EXTRACT_VERSION.
 */
import { z } from 'zod';
import { GOVERNORATE_IDS, METRO_IDS } from './places';

/** Skills extracted from free text by extractSkills. */
export const SANAD_TEXT_SKILL_IDS = [
  // Accounting & finance: software, standards, domains
  'odoo', 'sap', 'oracle', 'ms_dynamics', 'quickbooks', 'excel', 'power_bi',
  'ifrs', 'eas', 'tax', 'vat', 'e_invoicing', 'payroll', 'inventory',
  // Engineering software
  'autocad', 'revit', 'etabs', 'sap2000', 'csi_safe', 'staad', 'tekla', 'civil3d',
  'primavera', 'ms_project', 'sketchup', '3ds_max', 'lumion', 'navisworks', 'bim',
  'carrier_hap', 'dialux', 'solidworks',
  // Engineering domains
  'hvac', 'fire_fighting', 'plc',
] as const;

export const SANAD_SKILL_IDS = [
  ...SANAD_TEXT_SKILL_IDS,
  // Working languages and programming stacks are matched from the job title only.
  'lang_english', 'lang_german', 'lang_french', 'lang_italian', 'lang_spanish', 'lang_turkish',
  'lang_russian', 'lang_portuguese', 'lang_dutch', 'lang_japanese', 'lang_chinese',
  'java', 'python', 'php', 'dotnet', 'nodejs', 'react', 'angular', 'vue', 'flutter', 'kotlin', 'swift', 'golang', 'ruby',
] as const;
export type SanadSkillId = (typeof SANAD_SKILL_IDS)[number];

/** Things a candidate holds or not. A licence and a car count here too: posts demand them the same way. */
export const SANAD_CERTIFICATE_IDS = [
  'cma', 'cpa', 'acca', 'cia', 'cfa', 'dipifr',
  'pmp', 'leed', 'eng_syndicate',
  'driving_license', 'own_car',
] as const;
export type SanadCertificateId = (typeof SANAD_CERTIFICATE_IDS)[number];

export const REQUIREMENT_FIELDS = ['gender', 'military', 'nationality', 'experience', 'certificates', 'residency'] as const;
export type RequirementField = (typeof REQUIREMENT_FIELDS)[number];

/** Bump when extraction rules change, so stored requirements can be told apart. */
export const REQUIREMENTS_EXTRACT_VERSION = 'req-v4';

/** Satisfied by ANY one id ("CMA or CPA"). Every group in a job must be satisfied. */
export const CertificateGroupSchema = z.object({
  anyOf: z.array(z.enum(SANAD_CERTIFICATE_IDS)).min(1).max(6),
});
export type CertificateGroup = z.infer<typeof CertificateGroupSchema>;

/** A requirement stated in words the code can't map to an id: asked to the customer verbatim. */
export const OtherRequirementSchema = z.object({
  field: z.enum(['nationality', 'certificate', 'residency', 'other']),
  text: z.string().trim().min(1).max(120),
});
export type OtherRequirement = z.infer<typeof OtherRequirementSchema>;

export const ResidencyRequirementSchema = z
  .object({
    governorate: z.enum(GOVERNORATE_IDS).nullable(),
    metro: z.enum(METRO_IDS).nullable(),
    /** The post's own wording, for the reason shown to staff and the customer. */
    text: z.string().trim().min(1).max(120),
  })
  .refine((r) => r.governorate !== null || r.metro !== null, 'a residency requirement names a place');

/**
 * A job's HARD requirements: what a candidate must meet (brief §5 step 2). "Preferred" wording is not a
 * requirement. `null` / empty means the post states nothing — never "unknown".
 */
export const JobRequirementsSchema = z.object({
  version: z.string().min(1).max(40),
  source: z.enum(['code', 'llm', 'merged']),
  gender: z.enum(['male', 'female']).nullable(),
  /** Completed or exempted military service is required (applies to male candidates). */
  militaryRequired: z.boolean(),
  /** ISO 3166-1 alpha-2 codes the post accepts; null = no nationality requirement. */
  nationalities: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(10).nullable(),
  minYears: z.number().min(0).max(40).nullable(),
  maxYears: z.number().min(0).max(50).nullable(),
  certificates: z.array(CertificateGroupSchema).max(10),
  /** «يفضل CMA», "CPA is a plus": a score signal only, never a requirement. */
  preferredCertificates: z.array(z.enum(SANAD_CERTIFICATE_IDS)).max(11),
  residency: ResidencyRequirementSchema.nullable(),
  other: z.array(OtherRequirementSchema).max(10),
  /** Fields with contradicting statements (in one post, or across a vacancy's postings). */
  conflicts: z.array(z.enum(REQUIREMENT_FIELDS)).max(REQUIREMENT_FIELDS.length),
});
export type JobRequirements = z.infer<typeof JobRequirementsSchema>;
