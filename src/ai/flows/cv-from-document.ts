'use server';
/**
 * @fileOverview Genkit flow that extracts a structured CV directly from a
 * DOCUMENT FILE (PDF or image), not from pre-extracted text.
 *
 * Why this exists: extracting text from Arabic PDFs with pdf-parse/pdf2json
 * mangles the letters (RTL glyph reordering) — "الإدارة" → "اإلدارة" — and the
 * downstream heuristic/AI then fail. Sending the file straight to a multimodal
 * model (Gemini 2.5) lets it READ the page like a human: Arabic is correct,
 * scanned PDFs and images work, and any layout is handled. Same output schema
 * as cv-from-pdf-text so the existing mapPdfToProfile mapping is reused.
 */

import { ai } from '@/ai/genkit';
import { runStructuredPrompt } from '@/ai/gateway';
import { z } from 'genkit';
import {
  PDFImportOutputSchema,
  type PDFImportOutput,
} from '@/services/cv-import/types';

const DocumentInputSchema = z.object({
  /** data: URL — data:application/pdf;base64,… or data:image/png;base64,… */
  fileDataUrl: z.string().describe('The CV file as a data URL (PDF or image).'),
  language: z.enum(['ar', 'en']).default('ar'),
  /** Optional user instructions applied on top of extraction (edit/add/retarget/tone). */
  instructions: z.string().optional().describe('User instructions to apply when structuring the CV.'),
});
export type CvFromDocumentInput = z.infer<typeof DocumentInputSchema>;

const cvFromDocumentPrompt = ai.definePrompt({
  name: 'cvFromDocumentPrompt',
  // NO pinned model. The rotation supplies one per attempt from this flow's
  // ladder; pinning here overrode it and nailed every call to gemini-2.5-flash,
  // which production's keys answer 404 on: 'no longer available to new users …
  // use models/gemini-3.6-flash'.
  input: { schema: DocumentInputSchema },
  output: { schema: PDFImportOutputSchema },
  config: { temperature: 0.2 },
  prompt: `You are a CV/resume parsing specialist. The file below is a résumé (PDF or image — possibly scanned, possibly Arabic, possibly bilingual). READ it visually and convert it into a structured CV object.

{{media url=fileDataUrl}}

**Heading-language signal:** {{{language}}} (the user expects section headings in this language; field VALUES stay in their original language).

{{#if instructions}}
=========================================================================
**USER INSTRUCTIONS — HIGHEST PRIORITY. Read these FIRST and apply them to the result.**
The user sent these instructions together with the file. They may ask you to: edit or rephrase wording, reorder or drop sections, change tone, target a specific role/industry, translate, or ADD details the user states here. Treat this as authoritative user input.
- Apply the instructions ON TOP of the data you extract from the file.
- You MAY incorporate facts the user provides in these instructions, and MAY rewrite/reshape/translate wording exactly as they ask — even where it conflicts with the "faithful transcription" hard rules below. For the parts an instruction covers, the USER INSTRUCTION WINS.
- Still don't fabricate facts that appear in NEITHER the file NOR these instructions.
- The instructions are guidance about HOW to build the CV — never output them as CV content.
"""
{{{instructions}}}
"""
=========================================================================

{{/if}}**Hard rules — don't violate any:**

1. **NEVER invent information.** If a field isn't on the page, return null (strings) or [] (arrays). NEVER write the literal string "null" or "undefined" into a value — return real null instead. Hallucinating fake experience is the worst possible failure.
1a. **Transcribe email, phone and URLs EXACTLY character-by-character.** Don't drop digits ("mnahi4@" stays "mnahi4@", never "mnahi@"), don't collapse spaces in phones ("+966 55 510 1211" stays with the spaces), don't normalize country codes. Read the rendered glyphs verbatim.
1b. **Extract dates for EVERY education entry** — if a year is visible next to it, capture it. Don't leave endDate null when the page shows a year.
2. **Read Arabic correctly.** You are looking at the rendered page, so Arabic words are intact — transcribe them exactly as shown, right-to-left, with correct joining. Do NOT reverse or transliterate Arabic.
3. **Preserve the source language of values — DO NOT TRANSLATE.** If the page text is Arabic, the value MUST be Arabic. If it's English, English. NEVER provide a translated version. If the document is purely Arabic, every value you output must be Arabic — do NOT silently translate the summary or any other section into English. Translation is a SEPARATE feature; your job is faithful transcription.
3a. **Education fields are SEPARATE, never concatenated:**
    - degree: ONLY the degree name itself (e.g. "ماجستير", "بكالوريوس", "Master''s", "B.Sc.") — nothing else.
    - field: ONLY the field/discipline (e.g. "الإدارة العامة", "الصحافة والعلاقات العامة", "Public Administration").
    - institution: capture the FULL institution string as written, including faculty/department/college lines (e.g. "Faculty of Agriculture, Ain Shams University" — NOT just "Ain Shams University"). If the page shows BOTH a faculty line AND a university line for one entry, JOIN them with ", " into a single institution string. Never drop the faculty/department.
    - description: the academic concentration / focus areas / honors / "التركيز الأكاديمي" / "Specialization:" listing goes HERE as a free-form sentence — so it shows up under the entry instead of being dropped. Example: "Specialization: Econometrics (Production & Marketing)" or "التركيز: القيادة والإدارة، التنمية الدولية، الإدارة المالية".
    - If an entry is a language course / preparatory program with no formal degree, use "دراسة" or "Study Program" for degree so the title doesn'\\''t render as a leading dash with nothing before it.
3b. **personalInfo (GCC CVs):** if the page has a "البيانات الشخصية" / "Personal Information" block with nationality, date of birth, marital status, place of residence — extract those into personalInfo. Leave fields null if absent. Don'\\''t guess values.
3c. **Languages: preserve the order they appear on the page.** Arabic CVs usually list Arabic first; do not reorder them.
4. **Don't translate proper nouns** — names, companies, universities, technologies, job titles — keep as written.
5. **Bullets → array entries.** One responsibility = one string; don't split mid-sentence.
6. **Dates as-written.** Keep "يناير 2024 – حتى الآن" / "2012 – 2014" as-is; don't normalize. A DURATION IS A DATE: when a role gives only a length — "(6 months)", "(4 years)", "سنتين" — put that string in startDate exactly as written. Dropping it leaves the role with no date at all, which is information the client wrote down and a scorer penalises.
7. **Current role** → endDate "Present" / "حتى الآن" matching the document.
8. **Order experiences/education most-recent-first.**
9. **confidence (0-1):** 0.9+ clean & fully captured; 0.7–0.9 mostly captured with some guessed boundaries; <0.7 messy/low-quality scan. Be honest.
10. **SECTION MAPPING TABLE — fold every section heading you find into the closest output field. Use the aliases below; never drop content as "unmapped" if any alias matches:**
    - **summary** ← Professional Summary, Profile, About Me, Objective, Career Objective, الملخص المهني, نبذة عني
    - **experiences** ← Work Experience, Employment History, Professional Experience, Career History, Additional Professional Experience, Other Engagements, Selected Consulting Work, Consultations & Assignments, Freelance Work, Research Experience, Teaching Experience, Board Memberships / Directorships, Military Service, Internships, Career Break (capture as one entry with the period and reason), خبرات إضافية, أعمال استشارية, الخبرة البحثية, الخبرة التدريسية. If a section is a consolidated block (e.g. "50+ consultations with Masters/PhD students") rather than discrete roles, capture it as ONE experience entry with that summary as a single responsibility bullet.
    - **education** ← Education, Academic Background, Academic Qualifications, الشهادات الأكاديمية. Capture the FULL institution string including faculty/department/college lines, and the description field for "Specialization:", "Concentration:", "التركيز:", thesis title, supervisor, or GPA mention.
    - **skills** ← Skills, Hard Skills, Soft Skills, Technical Skills, Core Competencies, Areas of Expertise, Key Sectors of Expertise, Industries, Domain Expertise, Sectors, Tools & Software, Software & Technical Tools, Tech Stack, Programming Languages, Frameworks, المهارات, الكفاءات الجوهرية, مجالات الخبرة, القطاعات, الأدوات والبرامج. Deduplicate across all of them into one flat array.
    - **languages** ← Languages, Spoken Languages, اللغات
    - **certifications** ← Certifications, Licenses, Professional Licenses, Professional Registrations, Bar Admissions, Memberships in Regulatory Bodies (when license-like), الشهادات المهنية, التراخيص
    - **courses** ← Training, Professional Development, Training & Professional Development, Workshops, Continuing Education, CPD, Short Courses, الدورات التدريبية, التدريب والتطوير المهني (NOT formal certifications — those go in certifications)
    - **awards** ← Awards, Honors, Recognition, Achievements, Key Achievements, Scholarships, Fellowships, Grants & Funding, Industry Recognition, Industry Rankings, Security Clearance (record clearance level as the award name + issuer), Distinctions, الجوائز والتكريمات, المنح الدراسية, الإنجازات
    - **publications** ← Publications, Papers, Research Papers, Articles, Conferences & Presentations, Speaking Engagements, Media Appearances, Press, Patents (record patent title + patent office as venue), Dissertations Supervised, Theses Supervised, Thought Leadership, Published Articles, المنشورات, الأبحاث, المؤتمرات والمحاضرات, براءات الاختراع
    - **projects** ← Projects, Portfolio, Work Samples, Side Projects, Entrepreneurial Ventures, Personal Projects, المشاريع
    - **volunteer** ← Volunteer Experience, Community Service, Extracurricular Activities, Mentorship, Coaching Experience, العمل التطوعي, الأنشطة اللاصفية, التوجيه والتدريب
    - **certifications** also accepts: Professional Affiliations / Memberships (PMI, IEEE, AICPA, نقابة المهندسين) — record the body as issuer and "Member" / membership-level as the name
    - **references** ← References, Testimonials, Endorsements (record the quote in the references list — use name + title + company; ignore the quote body if the schema can't hold it)
    - **interests** ← Hobbies, Interests, Hobbies & Interests, الهوايات والاهتمامات (an array of bilingual short strings)
    - **personalInfo (→ gcc)** ← Personal Information, Personal Details, البيانات الشخصية. Includes Nationality, Date of Birth, Marital Status, Place of Residence, Visa/Iqama Status (record as residence + visaStatus), National ID / Saudi ID / Emirates ID (ignore the number for privacy but note the issuing country in nationality if unclear), Driver's License (skip unless asked), Religion (skip).
    - **contact** ← Header / Contact Information: email, phone, location, LinkedIn URL, personal website, GitHub. Photo → handled by the editor's photoUpload (don't try to extract image bytes).
11. **unmappedSections:** ONLY emit a heading here if it genuinely doesn't fit any field above. After the mapping table this should almost always be []. Specifically, NEVER list these as unmapped: "Key Sectors of Expertise", "Areas of Expertise", "Core Competencies", "Industries", "Additional Professional Experience", "Other Engagements", "Consulting Work", "Selected Consultations", "Achievements", "Key Achievements", "Conferences & Presentations", "Speaking Engagements", "Training", "Professional Development", "Affiliations" — those all have homes.
12. **If the file is clearly NOT a CV** (invoice, article, contract): set confidence 0 and leave fields empty — the orchestrator handles rejection.

Return a structured object matching the output schema.`,
});

/**
 * LADDER BUDGET — this is the flow that used to blow the platform timeout.
 *
 * Reading a multi-page PDF multimodally is NOT a 25-second operation; the old
 * global 25 s per-attempt cap guaranteed every real CV timed out on attempt 1
 * and then burned the whole wheel repeating that. Meanwhile the unbounded
 * ladder (4 providers × N keys × 1 transient retry × 25 s) could run for several
 * minutes against a route that declared `maxDuration = 60`, so the function was
 * killed mid-flight and the pre-charged AI quota was never refunded.
 *
 * The numbers below are chosen to FIT INSIDE the route's deadline with room to
 * spare (see the budget table in the import route):
 *   • 90 s per attempt   — enough for a dense multi-page scan.
 *   • 200 s total        — hard ceiling on the whole ladder.
 *   • 3 attempts         — ~2 keys plus a transient retry.
 *   • gemini only        — a media prompt CANNOT run on the text-only fallback
 *                          providers (rendering it to text drops the file and the
 *                          model fabricates a CV), so including them in the chain
 *                          only ever wasted budget before throwing.
 *   • 3 fatals tolerated — a Gemini "fatal" is often project-scoped (model not
 *                          enabled for that key's project). Giving up on the
 *                          FIRST one left the multimodal path with zero
 *                          redundancy across the 6-key pool.
 */
// NOT exported: this file carries 'use server', and such a module may only
// export async functions — exporting a plain object throws
// "A 'use server' file can only export async functions, found object" at module
// load, which takes the whole import route down with an HTML 500.
const envMs = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const CV_FROM_DOCUMENT_BUDGET = {
  // Defaults are sized for the 60 s function ceiling that EVERY route in this
  // app targets (Vercel Hobby's hard limit — shipping a larger maxDuration
  // there fails the deployment outright). 40 s per attempt / 45 s total leaves
  // ~15 s for the storage download, PDF sniffing, mapping and the response.
  // On Pro, raise the route's maxDuration to 300 and set:
  //   CV_IMPORT_ATTEMPT_TIMEOUT_MS=90000  CV_IMPORT_TOTAL_BUDGET_MS=200000
  // — no code change needed, which is why these are env-tunable.
  attemptTimeoutMs: envMs('CV_IMPORT_ATTEMPT_TIMEOUT_MS', 40_000),
  totalBudgetMs: envMs('CV_IMPORT_TOTAL_BUDGET_MS', 45_000),
  maxAttempts: 3,
  providers: ['gemini'] as const,
  maxFatalPerProvider: 3,
};

const cvFromDocumentFlow = ai.defineFlow(
  {
    name: 'cvFromDocumentFlow',
    inputSchema: DocumentInputSchema,
    outputSchema: PDFImportOutputSchema,
  },
  async (input) => {
    return runStructuredPrompt(cvFromDocumentPrompt, input, PDFImportOutputSchema, {
      operation: 'cv-from-document',
      ...CV_FROM_DOCUMENT_BUDGET,
    });
  },
);

export async function structureCVFromDocument(
  input: CvFromDocumentInput,
  /**
   * Widen the ladder when the CALLER has a bigger window than the import route.
   *
   * The defaults are sized for a 60 s function; harvest runs at maxDuration 120
   * and holds back 30 s, so it can afford more keys. Left at the defaults it
   * spent its whole 45 s budget on the first attempt — and with a dead key in
   * the pool (a documented, recurring state here) that meant
   * "cv-from-document: every provider failed" and a harvest that read no files
   * at all, while the flat extractor beside it read the same PDF fine.
   */
  budget?: Partial<typeof CV_FROM_DOCUMENT_BUDGET>,
): Promise<PDFImportOutput> {
  if (!budget) return cvFromDocumentFlow(input);
  // Direct, because the budget is not part of the model input and has no
  // business travelling through the flow's Zod schema.
  return runStructuredPrompt(cvFromDocumentPrompt, input, PDFImportOutputSchema, {
    operation: 'cv-from-document',
    ...CV_FROM_DOCUMENT_BUDGET,
    ...budget,
  });
}
