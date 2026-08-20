/**
 * PDF Import — shared types and Zod schemas.
 *
 * Defines the SUBSET of CVData fields the AI can reliably extract from a
 * typical CV PDF. The result is meant to be merged into the user's editor
 * state (not replace it wholesale), so every field is optional.
 *
 * Why a subset instead of full CVData?
 * - Full CVData has 25+ section types — most don't appear in average CVs.
 * - Asking Gemini for "everything" leads to hallucination ("the user must
 *   have certifications") when fields are absent.
 * - A focused schema = cleaner extraction + faster generation + lower cost.
 *
 * Extra fields (volunteer, awards, memberships, etc.) can still be added
 * manually in the editor.
 *
 * See EXECUTION_PLAN_2026.md → Phase 3 / Week 5.
 */

import { z } from 'genkit';

// ── Input ────────────────────────────────────────────────────
export const PDFImportInputSchema = z.object({
  /** Plain text extracted from the user's CV PDF (no formatting). */
  cvText: z.string().min(20).describe('Plain text content of the CV. At least 20 characters.'),
  /** Output language for headings/labels. Field values stay in their source language. */
  language: z.enum(['en', 'ar']).describe('Output language (en/ar).'),
  /**
   * Source format hint. When detected as 'linkedin', the prompt activates
   * LinkedIn-specific heuristics (consistent section layout, role formatting,
   * "Skills · Top" markers, etc.) for cleaner extraction.
   */
  source: z.enum(['linkedin', 'generic']).optional().describe('Source format hint. Defaults to generic.'),
  /**
   * Pre-formatted hints block to inject into the prompt for source-specific
   * tips. The orchestrator fills this when source === 'linkedin'.
   * Genkit's Handlebars doesn't have an `eq` helper, so we precompute here.
   */
  linkedinHints: z.string().optional().describe('Source-specific tips injected into the prompt. Filled by orchestrator.'),
  /**
   * Optional free-text instructions the user types alongside the file. The model
   * applies them ON TOP of faithful extraction — they may ask to edit, rephrase,
   * reorder, translate, target a role/tone, or add details the user states here.
   * Length-capped server-side before reaching the prompt.
   */
  instructions: z.string().optional().describe('User instructions to apply when structuring the CV (edits, additions, target role, tone).'),
});
export type PDFImportInput = z.infer<typeof PDFImportInputSchema>;

// ── Substructures ─────────────────────────────────────────────
/**
 * NULLABILITY POLICY (fixed 2026-07-20).
 *
 * Every sub-field below is `.nullable()`. The prompt's #1 hard rule is "NEVER
 * invent information" — but a REQUIRED sub-field puts the model in a bind when
 * a real CV entry is missing that one datum (a freelance role with no company,
 * a bootcamp with no formal degree, a language listed with no proficiency).
 * Its only two escapes were to FABRICATE a value or to DROP the whole entry.
 * Both were observed in production; dropping is what users reported as "the
 * import doesn't extract properly".
 *
 * Making the sub-fields nullable lets a partial entry survive intact. The
 * mapper (`map-pdf-to-profile`) is responsible for discarding entries that are
 * *entirely* empty, so nothing blank reaches the editor.
 *
 * They are `.nullable().default(null)`, not merely `.nullable()`, because those
 * are different things in Zod: `.nullable()` still REQUIRES the key to be
 * present. On the cross-provider JSON fallback path a model routinely OMITS a
 * key instead of nulling it, and a bare `.nullable()` turned that into a schema
 * validation failure that discarded the entire extraction. Defaulting to null
 * means an omitted key costs one field, not the whole CV.
 */
const ContactInfoSchema = z.object({
  email: z.string().nullable().default(null).describe('Email address, or null if not present.'),
  phone: z.string().nullable().default(null).describe('Phone number with country code if available, or null.'),
  location: z.string().nullable().default(null).describe('City, country, or null.'),
  linkedin: z.string().nullable().default(null).describe('LinkedIn URL or username, or null.'),
  // The prompt explicitly asks for "personal website, GitHub" in the contact
  // block; without these fields the model had nowhere to put them.
  website: z.string().nullable().default(null).describe('Personal website / portfolio URL, or null.'),
  github: z.string().nullable().default(null).describe('GitHub profile URL or username, or null.'),
});

const PersonalInfoSchema = z.object({
  nationality: z.string().nullable().default(null).describe('Nationality as written ("سعودي", "مصري", "Saudi", ...).'),
  dateOfBirth: z.string().nullable().default(null).describe('Date of birth as written (e.g. "22/07/1975", "1992-09-12", or "1413-03-15" if Hijri). Capture exactly what is on the page.'),
  dateOfBirthCalendar: z.enum(['gregorian', 'hijri', 'unknown']).default('unknown').describe('Which calendar dateOfBirth is in. Use "hijri" only if the page explicitly labels it so.'),
  maritalStatus: z.string().nullable().default(null).describe('Marital status as written ("متزوج", "أعزب", "Single", ...).'),
  residence: z.string().nullable().default(null).describe('Place of residence ("الرياض"). Distinct from contactInfo.location, which is the contact line city.'),
  // The prompt asks for "Visa/Iqama Status (record as residence + visaStatus)"
  // — this is the missing landing field.
  visaStatus: z.string().nullable().default(null).describe('Visa / Iqama / work-permit status as written ("إقامة قابلة للنقل", "Transferable Iqama", "Work Visa"), or null.'),
});

const ExperienceSchema = z.object({
  jobTitle: z.string().nullable().default(null).describe('Job title as written, or null if the entry has none.'),
  company: z.string().nullable().default(null).describe('Employer name, or null (e.g. self-employed / freelance blocks).'),
  location: z.string().nullable().default(null).describe('City/country of the role, or null.'),
  // A DURATION counts as a date here. Plenty of real CVs date a role only as
  // "(6 months)" or "(4 years)" — Egyptian and Gulf CVs constantly do — and
  // with nowhere to put that, the model dropped it. The role then printed with
  // no date at all, silently losing information the client had written down.
  startDate: z.string().nullable().default(null).describe('Start date as written in CV (e.g. "Jan 2020", "2018"). If the CV gives only a DURATION for the role ("6 months", "4 years"), put that here exactly as written. Null only if the CV says nothing about when.'),
  endDate: z.string().nullable().default(null).describe('End date or "Present" if current, or null.'),
  responsibilities: z.array(z.string()).default([]).describe('Each bullet point as a separate string. Preserve verbs (Built, Led, Designed). [] if the entry is a bare title/date line.'),
});

const EducationSchema = z.object({
  degree: z.string().nullable().default(null).describe('Degree name (Bachelor, Master, etc.), or null for non-degree programs.'),
  institution: z.string().nullable().default(null).describe('Full institution string including faculty/department, or null.'),
  field: z.string().nullable().default(null).describe('Field of study, or null.'),
  startDate: z.string().nullable().default(null).describe('Start year if mentioned, or null.'),
  endDate: z.string().nullable().default(null).describe('Graduation year or "Expected YYYY", or null.'),
  gpa: z.string().nullable().default(null).describe('GPA / grade / honours classification as written ("3.8/4.0", "امتياز مع مرتبة الشرف"), or null.'),
  description: z.string().nullable().default(null).describe('Academic focus / concentration / honors / specialization listing as a free-form sentence — e.g. "التركيز: القيادة، التنمية الدولية، الإدارة المالية في القطاع العام". Null if absent.'),
});

const ProjectSchema = z.object({
  name: z.string().nullable().default(null).describe('Project name, or null.'),
  description: z.string().nullable().default(null).describe('Project description, or null.'),
  technologies: z.array(z.string()).default([]).describe('Technologies used (each as a separate string). [] if none listed.'),
  url: z.string().nullable().default(null).describe('Project / demo / repository URL, or null.'),
  date: z.string().nullable().default(null).describe('Date or period as written, or null.'),
});

const CertificationSchema = z.object({
  name: z.string().nullable().default(null).describe('Certification name, or null.'),
  issuer: z.string().nullable().default(null).describe('Issuing organization, or null.'),
  date: z.string().nullable().default(null).describe('Date obtained, or null.'),
  url: z.string().nullable().default(null).describe('Credential / verification URL, or null.'),
});

const LanguageSchema = z.object({
  name: z.string().nullable().default(null).describe('Language name (English, Arabic, ...), or null.'),
  proficiency: z.string().nullable().default(null).describe('Proficiency (Native, Fluent, B2, ...), or null when the CV lists the language bare.'),
});

const AwardSchema = z.object({
  name: z.string().nullable().default(null).describe('Award / honor / recognition title, or null.'),
  issuer: z.string().nullable().default(null).describe('Who granted it, or null.'),
  date: z.string().nullable().default(null).describe('Date/year as written, or null.'),
  description: z.string().nullable().default(null).describe('One-line context for the award, or null.'),
});

const CourseSchema = z.object({
  name: z.string().nullable().default(null).describe('Training course / workshop name, or null.'),
  provider: z.string().nullable().default(null).describe('Provider/organization, or null.'),
  date: z.string().nullable().default(null).describe('Date/year as written, or null.'),
  url: z.string().nullable().default(null).describe('Course / certificate URL, or null.'),
});

const VolunteerSchema = z.object({
  role: z.string().nullable().default(null).describe('Volunteer role/title, or null.'),
  organization: z.string().nullable().default(null).describe('Organization name, or null.'),
  startDate: z.string().nullable().default(null).describe('Start date as written, or null.'),
  endDate: z.string().nullable().default(null).describe('End date as written, or null.'),
  description: z.string().nullable().default(null).describe('What the volunteering involved, or null.'),
});

const PublicationSchema = z.object({
  title: z.string().nullable().default(null).describe('Publication / paper / conference title, or null.'),
  venue: z.string().nullable().default(null).describe('Journal, conference, or publisher; or null.'),
  date: z.string().nullable().default(null).describe('Date/year as written, or null.'),
  url: z.string().nullable().default(null).describe('DOI or link, or null.'),
  coAuthors: z.string().nullable().default(null).describe('Co-authors as written on the page, or null.'),
});

const ReferenceSchema = z.object({
  name: z.string().nullable().default(null).describe('Reference person full name, or null.'),
  title: z.string().nullable().default(null).describe('Their job title, or null.'),
  company: z.string().nullable().default(null).describe('Their company/organization, or null.'),
  email: z.string().nullable().default(null).describe('Contact email, or null.'),
  phone: z.string().nullable().default(null).describe('Contact phone, or null.'),
});

// ── Output ───────────────────────────────────────────────────
export const PDFImportOutputSchema = z.object({
  fullName: z.string().nullable().default(null).describe('Full name of the candidate, or null if not found.'),
  jobTitle: z.string().nullable().default(null).describe('Current/target job title, or null.'),
  // NO length cap: this schema previously said "max 4 sentences", which made the
  // model TRUNCATE a faithfully-transcribed summary — silently losing content
  // the user wrote. Import is transcription, not summarisation; the editor's
  // dedicated "shorten/rewrite summary" AI tool is where trimming belongs.
  summary: z.string().nullable().default(null).describe('Professional summary / objective, transcribed in FULL exactly as written on the page — do not shorten, condense or re-summarise it. Null if absent.'),
  contactInfo: ContactInfoSchema.default({
    email: null, phone: null, location: null, linkedin: null, website: null, github: null,
  }),
  experiences: z.array(ExperienceSchema).default([]).describe('Work experience entries. Ordered most recent first.'),
  education: z.array(EducationSchema).default([]).describe('Education entries. Most recent first.'),
  skills: z.array(z.string()).default([]).describe('Technical and soft skills as a flat list of short phrases.'),
  projects: z.array(ProjectSchema).default([]).describe('Projects mentioned in the CV (often missing — empty array is fine).'),
  certifications: z.array(CertificationSchema).default([]).describe('Certifications and licenses (often missing — empty array is fine).'),
  languages: z.array(LanguageSchema).default([]).describe('Spoken languages with proficiency.'),
  // Added so detailed CVs (Awards/Training/Conferences/Volunteering) aren't
  // dropped as "unmapped". Optional with .default([]) → the older text flow
  // that doesn't populate them stays backward-compatible.
  awards: z.array(AwardSchema).default([]).describe('Awards, honors, recognitions. [] if none.'),
  courses: z.array(CourseSchema).default([]).describe('Training courses / workshops (not formal certifications). [] if none.'),
  volunteer: z.array(VolunteerSchema).default([]).describe('Volunteer / community work. [] if none.'),
  publications: z.array(PublicationSchema).default([]).describe('Publications, papers, conference talks. [] if none.'),
  references: z.array(ReferenceSchema).default([]).describe('Reference contacts. [] if absent or "available upon request".'),
  interests: z.array(z.string()).default([]).describe('Hobbies / interests as short phrases. [] if none.'),
  personalInfo: PersonalInfoSchema.default({ nationality: null, dateOfBirth: null, dateOfBirthCalendar: 'unknown', maritalStatus: null, residence: null, visaStatus: null }).describe('Personal info section (common in GCC CVs): nationality, DOB, marital status, residence, visa/Iqama status.'),
  /** AI's own confidence (0-1) that the extraction captured the CV faithfully.
   *  Defaulted rather than required: an omitted confidence used to fail Zod and
   *  throw away an otherwise-perfect extraction. */
  confidence: z.number().min(0).max(1).default(0.5).describe('Self-reported confidence between 0 and 1.'),
  /** Sections the AI noticed in the CV but couldn\'t map to the schema. */
  unmappedSections: z.array(z.string()).default([]).describe('Section headings that didn\'t fit the schema (e.g. "Hobbies", "References"). Empty array if everything mapped.'),
});
export type PDFImportOutput = z.infer<typeof PDFImportOutputSchema>;

// ── Errors ───────────────────────────────────────────────────
export type PDFImportErrorCode =
  | 'NO_TEXT'           // PDF had no extractable text (scanned image-only)
  | 'TOO_SHORT'         // Text is too short to be a CV
  | 'NOT_A_CV'          // Text exists but doesn't look like a CV
  | 'AI_FAILED'         // Gemini call failed (after retries + fallback)
  | 'INVALID_OUTPUT'    // Gemini returned structure that failed schema validation
  | 'EXTRACTION_EMPTY'  // Model ran but produced no usable CV content
  | 'TOO_LARGE';        // Uploaded file exceeds the size cap

export interface PDFImportError {
  code: PDFImportErrorCode;
  message: string;
  messageAr: string;
}

export const PDF_IMPORT_ERRORS: Record<PDFImportErrorCode, Omit<PDFImportError, 'code'>> = {
  NO_TEXT: {
    message: 'PDF appears to contain only images. Use a text-based PDF or fill the wizard manually.',
    messageAr: 'الملف يحتوي على صور فقط. جرب رفع PDF نصي أو املأ البيانات يدوياً.',
  },
  TOO_SHORT: {
    message: 'Extracted text is too short to be a CV.',
    messageAr: 'النص المستخرج قصير جداً ولا يبدو كسيرة ذاتية.',
  },
  NOT_A_CV: {
    message: 'The uploaded file doesn\'t look like a CV.',
    messageAr: 'الملف لا يبدو كسيرة ذاتية.',
  },
  AI_FAILED: {
    message: 'AI service is temporarily unavailable. Please try again in a moment.',
    messageAr: 'الخدمة مشغولة حالياً. جرب بعد لحظة.',
  },
  INVALID_OUTPUT: {
    message: 'Couldn\'t structure the CV automatically. Try the wizard instead.',
    messageAr: 'تعذر تنظيم البيانات تلقائياً. جرب المعالج بدلاً من ذلك.',
  },
  EXTRACTION_EMPTY: {
    message: 'We read the file but couldn\'t pull any CV details out of it. Try a clearer or higher-resolution file — your AI credit was not used.',
    messageAr: 'قرأنا الملف لكن ما قدرناش نطلع منه أي بيانات سيرة ذاتية. جرب ملف أوضح أو بجودة أعلى — رصيد الـ AI بتاعك ما اتخصمش.',
  },
  TOO_LARGE: {
    message: 'File is too large. Please upload a file under 15 MB.',
    messageAr: 'الملف كبير جداً. ارفع ملف أقل من 15 ميغابايت.',
  },
};
