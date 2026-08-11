/**
 * Profile — the canonical bilingual user record in cveeez 2.0.
 *
 * One Profile per user. Multiple Documents (CV/Portfolio instances) reference the same
 * Profile by profileId. This is the "single source of truth" — editing the Profile
 * propagates to every Document the user has.
 *
 * Why every text field is BilingualText: see schema/bilingual.ts header.
 */

import { z } from 'zod';
import { BilingualTextSchema, blankBilingual } from './bilingual';

// ============================================
// Contact / Identity
// ============================================

export const ContactSchema = z.object({
  email: z.string().default(''),       // not z.email() to allow draft state
  phone: z.string().default(''),
  location: BilingualTextSchema.default(blankBilingual),
  linkedin: z.string().default(''),
  website: z.string().default(''),
  github: z.string().default(''),
  // Dedicated portfolio link (e.g. yourname.cveeez.net). Kept separate from
  // `website` so the Portfolio Link block and the QR block have a canonical,
  // semantically-correct source instead of overloading the website field.
  portfolio: z.string().default(''),
});
export type Contact = z.infer<typeof ContactSchema>;

// ============================================
// GCC-Specific Personal Info (First-Class)
//
// These fields exist for the Saudi/Gulf market where employers require them by
// regulation. Other Arabic CV builders treat these as optional add-ons; cveeez
// elevates them so a "Saudi Formal" preset can render them properly.
// ============================================

export const VisaStatusSchema = z.enum(['citizen', 'resident', 'visit', 'work-visa', 'none']);
export type VisaStatus = z.infer<typeof VisaStatusSchema>;

export const MaritalStatusSchema = z.enum(['single', 'married', 'none']);
export type MaritalStatus = z.infer<typeof MaritalStatusSchema>;

export const SaudizationCategorySchema = z.enum(['saudi', 'gulf', 'expat', 'none']);
export type SaudizationCategory = z.infer<typeof SaudizationCategorySchema>;

export const GCCInfoSchema = z.object({
  nationality: BilingualTextSchema.default(blankBilingual),
  visaStatus: VisaStatusSchema.default('none'),
  hijriDateOfBirth: z.string().default(''),     // e.g. "1410-05-12"
  gregorianDateOfBirth: z.string().default(''), // e.g. "1990-01-08"
  maritalStatus: MaritalStatusSchema.default('none'),
  saudizationCategory: SaudizationCategorySchema.default('none'),
});
export type GCCInfo = z.infer<typeof GCCInfoSchema>;

// ============================================
// Section items
// ============================================

export const SkillLevelSchema = z.enum(['beginner', 'intermediate', 'advanced', 'expert', 'none']);
export type SkillLevel = z.infer<typeof SkillLevelSchema>;

export const ExperienceItemSchema = z.object({
  id: z.string(),
  jobTitle: BilingualTextSchema,
  company: BilingualTextSchema,
  location: BilingualTextSchema.default(blankBilingual),
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  isCurrent: z.boolean().default(false),
  responsibilities: z.array(BilingualTextSchema).default([]),
});
export type ExperienceItem = z.infer<typeof ExperienceItemSchema>;

export const EducationItemSchema = z.object({
  id: z.string(),
  degree: BilingualTextSchema,
  institution: BilingualTextSchema,
  fieldOfStudy: BilingualTextSchema.default(blankBilingual),
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  gpa: z.string().default(''),
  description: BilingualTextSchema.default(blankBilingual),
});
export type EducationItem = z.infer<typeof EducationItemSchema>;

export const SkillItemSchema = z.object({
  id: z.string(),
  name: BilingualTextSchema,
  level: SkillLevelSchema.default('none'),
});
export type SkillItem = z.infer<typeof SkillItemSchema>;

export const LanguageItemSchema = z.object({
  id: z.string(),
  name: BilingualTextSchema,
  proficiency: BilingualTextSchema.default(blankBilingual),
});
export type LanguageItem = z.infer<typeof LanguageItemSchema>;

export const CertificationItemSchema = z.object({
  id: z.string(),
  name: BilingualTextSchema,
  issuer: BilingualTextSchema,
  date: z.string().default(''),
  url: z.string().default(''),
});
export type CertificationItem = z.infer<typeof CertificationItemSchema>;

export const ProjectItemSchema = z.object({
  id: z.string(),
  name: BilingualTextSchema,
  description: BilingualTextSchema.default(blankBilingual),
  technologies: z.array(z.string()).default([]),
  url: z.string().default(''),
  date: z.string().default(''),
});
export type ProjectItem = z.infer<typeof ProjectItemSchema>;

export const AwardItemSchema = z.object({
  id: z.string(),
  name: BilingualTextSchema,
  issuer: BilingualTextSchema.default(blankBilingual),
  date: z.string().default(''),
  description: BilingualTextSchema.default(blankBilingual),
});
export type AwardItem = z.infer<typeof AwardItemSchema>;

export const VolunteerItemSchema = z.object({
  id: z.string(),
  role: BilingualTextSchema,
  organization: BilingualTextSchema,
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  description: BilingualTextSchema.default(blankBilingual),
});
export type VolunteerItem = z.infer<typeof VolunteerItemSchema>;

export const ReferenceItemSchema = z.object({
  id: z.string(),
  name: BilingualTextSchema,
  title: BilingualTextSchema,
  company: BilingualTextSchema.default(blankBilingual),
  email: z.string().default(''),
  phone: z.string().default(''),
});
export type ReferenceItem = z.infer<typeof ReferenceItemSchema>;

export const StrengthItemSchema = z.object({
  // Enhancv-style: a top strength backed by a metric.
  id: z.string(),
  title: BilingualTextSchema,
  description: BilingualTextSchema.default(blankBilingual),
  metric: z.string().default(''),  // e.g. "+30%", "5 years", "20 clients"
});
export type StrengthItem = z.infer<typeof StrengthItemSchema>;

// Phase 21 — custom block item types.

export const PublicationItemSchema = z.object({
  id: z.string(),
  title: BilingualTextSchema,
  venue: BilingualTextSchema.default(blankBilingual),     // journal, conference, publisher
  date: z.string().default(''),                            // free-form ("2024", "Jan 2025")
  url: z.string().default(''),
  coAuthors: z.string().default(''),                       // comma-separated
});
export type PublicationItem = z.infer<typeof PublicationItemSchema>;

export const CourseItemSchema = z.object({
  id: z.string(),
  name: BilingualTextSchema,
  provider: BilingualTextSchema.default(blankBilingual),   // Coursera, MIT OCW, Udemy, etc.
  date: z.string().default(''),
  url: z.string().default(''),
});
export type CourseItem = z.infer<typeof CourseItemSchema>;

export const SocialLinkItemSchema = z.object({
  id: z.string(),
  label: BilingualTextSchema,                              // "Twitter", "Behance", "Medium", "X (Twitter)"
  url: z.string().default(''),
  handle: z.string().default(''),                          // optional display handle (e.g. "@khalid_dev")
});
export type SocialLinkItem = z.infer<typeof SocialLinkItemSchema>;

// ============================================
// Profile (the canonical record)
// ============================================

export const ProfileSchema = z.object({
  id: z.string(),
  userId: z.string(),

  fullName: BilingualTextSchema,
  jobTitle: BilingualTextSchema,
  summary: BilingualTextSchema.default(blankBilingual),
  photoUrl: z.string().default(''),

  contact: ContactSchema.default(() => ContactSchema.parse({})),
  gcc: GCCInfoSchema.default(() => GCCInfoSchema.parse({})),

  experiences: z.array(ExperienceItemSchema).default([]),
  education: z.array(EducationItemSchema).default([]),
  skills: z.array(SkillItemSchema).default([]),
  languages: z.array(LanguageItemSchema).default([]),
  certifications: z.array(CertificationItemSchema).default([]),
  projects: z.array(ProjectItemSchema).default([]),
  awards: z.array(AwardItemSchema).default([]),
  volunteer: z.array(VolunteerItemSchema).default([]),
  references: z.array(ReferenceItemSchema).default([]),
  strengths: z.array(StrengthItemSchema).default([]),
  interests: z.array(BilingualTextSchema).default([]),

  // Phase 21 — custom block sections (optional, default [])
  publications: z.array(PublicationItemSchema).default([]),
  courses: z.array(CourseItemSchema).default([]),
  socialLinks: z.array(SocialLinkItemSchema).default([]),

  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Profile = z.infer<typeof ProfileSchema>;
