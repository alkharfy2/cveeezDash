'use server';
/**
 * @fileOverview Genkit flow that converts raw CV text (extracted from a PDF)
 * into a structured CV data object using Gemini.
 *
 * Used by `services/cv-import/`. Distinct from `ai-cv-builder-from-prompt`:
 * - This flow expects ALREADY-EXTRACTED text from a PDF (clean, no formatting).
 * - It targets a focused subset of CVData (fields commonly present in CVs).
 * - It surfaces self-reported confidence + unmapped sections.
 *
 * See EXECUTION_PLAN_2026.md → Phase 3 / Week 5.
 */

import { ai } from '@/ai/genkit';
import { runStructuredPrompt } from '@/ai/gateway';
import {
  PDFImportInputSchema,
  PDFImportOutputSchema,
  type PDFImportInput,
  type PDFImportOutput,
} from '@/services/cv-import/types';

// Local (NOT exported) — a 'use server' file may only export async functions,
// so the budget knobs stay module-private and are read via env at call time.
const envMs = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export async function structureCVFromPDFText(
  input: PDFImportInput
): Promise<PDFImportOutput> {
  return cvFromPDFTextFlow(input);
}

const cvFromPDFTextPrompt = ai.definePrompt({
  name: 'cvFromPDFTextPrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: PDFImportInputSchema },
  output: { schema: PDFImportOutputSchema },
  prompt: `You are a CV parsing specialist. Convert the raw text below — extracted from a PDF resume — into a structured CV object.

**Source language signal:** {{{language}}} (the user expects headings in this language; field values stay in their original language).
{{#if source}}**Source format hint:** {{{source}}}{{/if}}

**Raw CV text:**
\`\`\`
{{{cvText}}}
\`\`\`

{{#if linkedinHints}}{{{linkedinHints}}}{{/if}}{{#if instructions}}=========================================================================
**USER INSTRUCTIONS — HIGHEST PRIORITY. Read these FIRST and apply them to the result.**
The user sent these instructions together with the CV. They may ask you to: edit or rephrase wording, reorder or drop sections, change tone, target a specific role/industry, translate, or ADD details the user states here. Treat this as authoritative user input.
- Apply the instructions ON TOP of the data you extract from the text.
- You MAY incorporate facts the user provides in these instructions, and MAY rewrite/reshape/translate wording exactly as they ask — even where it conflicts with the "faithful transcription" hard rules below. For the parts an instruction covers, the USER INSTRUCTION WINS.
- Still don't fabricate facts that appear in NEITHER the CV NOR these instructions.
- The instructions are guidance about HOW to build the CV — never output them as CV content.
"""
{{{instructions}}}
"""
=========================================================================

{{/if}}**Hard rules — don't violate any:**

1. **NEVER invent information.** If a field isn't in the CV, return null (for strings) or [] (for arrays). Hallucinating fake experience is the worst possible failure.

2. **Preserve the source language of values.** If the CV is in Arabic, names/companies/skills stay in Arabic. If mixed, preserve each item's original language.

3. **Don't translate proper nouns.** Job titles, company names, technologies — keep as written.

4. **Bullet points → array entries.** A responsibility like "Built APIs in Node.js" stays as a single string. Don't split mid-sentence.

5. **Dates as-written.** If the CV says "Jan 2020 - Present" keep it as such — don't normalize to ISO. The downstream editor will format. A DURATION IS A DATE: when a role gives only a length — "(6 months)", "(4 years)", "سنتين" — put that string in startDate exactly as written. Dropping it leaves the role with no date at all, which is information the client wrote down and a scorer penalises.

6. **Current job = endDate: "Present"** (English) or "حتى الآن" (Arabic) — match what the CV says.

7. **Skills: deduplicate + flatten.** If the CV has "Skills: React, Node.js" and "Tech Stack: React, Docker", merge into one array. Skill-like headings ALSO include: "Key Sectors of Expertise", "Areas of Expertise", "Industries", "Domain Expertise", "Sectors", "القطاعات", "مجالات الخبرة". Their entries belong in skills — never drop them as unmapped.

7a. **Additional experience sections** — "Additional Professional Experience", "Other Engagements", "Selected Consulting Work", "Consultations & Assignments", "Freelance Work", "خبرات إضافية", "أعمال استشارية" are STILL work experience. Append their entries to the experiences array. If the section is a consolidated block (e.g. "50+ consultations with Masters/PhD students") rather than discrete roles, capture it as ONE experience entry with that summary as a single responsibility bullet. Do not drop them as unmapped.

7b. **Education institution:** capture the FULL institution string as written, including faculty/department lines (e.g. "Faculty of Agriculture, Ain Shams University" — NOT just "Ain Shams University"). If the page shows BOTH a faculty line AND a university line, JOIN them with ", " into one institution string.

8. **Order experiences/education most-recent-first** (typical CV convention).

9. **confidence (0-1):**
   - 0.9+ if the CV was well-structured with clear sections and all fields confidently identified.
   - 0.7-0.9 if you mapped most fields but had to guess some boundaries (e.g. summary vs. first job).
   - <0.7 if the text was messy, OCR-mangled, or the layout was unusual. Lower the score honestly — the downstream UI will warn the user.

10. **SECTION MAPPING TABLE — fold every section heading into the closest output field. Don't drop content as "unmapped" if any alias matches:**
    - **summary** ← Professional Summary, Profile, About Me, Objective, Career Objective, الملخص المهني, نبذة عني
    - **experiences** ← Work Experience, Employment History, Career History, Additional Professional Experience, Other Engagements, Selected Consulting Work, Consultations & Assignments, Freelance Work, Research Experience, Teaching Experience, Board Memberships / Directorships, Military Service, Internships, Career Break, خبرات إضافية, أعمال استشارية
    - **education** ← Education, Academic Background, Academic Qualifications. Capture the FULL institution including faculty/department lines, and put "Specialization:"/"Concentration:"/"التركيز:"/thesis title in the description field.
    - **skills** ← Skills, Hard Skills, Soft Skills, Technical Skills, Core Competencies, Areas of Expertise, Key Sectors of Expertise, Industries, Domain Expertise, Sectors, Tools & Software, Tech Stack, Programming Languages, المهارات, الكفاءات الجوهرية, مجالات الخبرة, القطاعات
    - **languages** ← Languages, Spoken Languages, اللغات
    - **certifications** ← Certifications, Licenses, Professional Registrations, Bar Admissions, Professional Affiliations / Memberships
    - **courses** ← Training, Professional Development, Workshops, Continuing Education, CPD, الدورات التدريبية, التدريب والتطوير المهني
    - **awards** ← Awards, Honors, Recognition, Achievements, Scholarships, Fellowships, Grants & Funding, Industry Recognition, Industry Rankings, Security Clearance, الجوائز, الإنجازات
    - **publications** ← Publications, Papers, Articles, Conferences & Presentations, Speaking Engagements, Media Appearances, Patents, Dissertations Supervised, Thought Leadership, المنشورات, الأبحاث, المؤتمرات
    - **projects** ← Projects, Portfolio, Work Samples, Side Projects, Entrepreneurial Ventures
    - **volunteer** ← Volunteer Experience, Community Service, Extracurricular Activities, Mentorship/Coaching, العمل التطوعي
    - **personalInfo** ← Personal Information, Personal Details, Nationality, Date of Birth, Marital Status, Visa/Iqama Status, البيانات الشخصية
    - **contactInfo** ← Header / Contact Information: email, phone, location, LinkedIn

11. **unmappedSections:** ONLY emit a heading here if it genuinely doesn't fit any field above. After the mapping table this should almost always be [].

12. **Edge case — if the input text is clearly NOT a CV** (e.g. a random article, blog post, contract), set confidence to 0 and fill nothing. The orchestrator will handle the rejection.

Return a structured object matching the output schema.`,
});

const cvFromPDFTextFlow = ai.defineFlow(
  {
    name: 'cvFromPDFTextFlow',
    inputSchema: PDFImportInputSchema,
    outputSchema: PDFImportOutputSchema,
  },
  async input => {
    return runStructuredPrompt(cvFromPDFTextPrompt, input, PDFImportOutputSchema, {
      operation: 'cv-from-pdf-text',
      // A full CV serialised as JSON — experiences with bullet arrays, education,
      // skills, certifications, publications — routinely exceeds 4 000 tokens.
      // The gateway's 4096 default silently TRUNCATED the model's JSON on the
      // cross-provider fallback path, which then failed to parse and dropped the
      // whole extraction. 16k leaves headroom for a long multi-page CV.
      maxTokens: 16_000,
      // This flow is the LAST line of defence (it only runs when the multimodal
      // path already failed), so it is deliberately allowed the full provider
      // chain — it is text-only and therefore safe on the fallback providers.
      // Budget sized to fit INSIDE the route's 60 s ceiling alongside the
      // multimodal ladder that already burned most of it (see the route's
      // FALLBACK_DEADLINE_MS): it only starts if ~25 s of headroom remain.
      attemptTimeoutMs: envMs('CV_IMPORT_FALLBACK_ATTEMPT_MS', 12_000),
      totalBudgetMs: envMs('CV_IMPORT_FALLBACK_BUDGET_MS', 25_000),
      maxAttempts: 2,
    });
  }
);
