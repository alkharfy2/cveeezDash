'use server';
/**
 * @fileOverview AI Auto-QC — compares original client data against AI-generated CV text.
 * INFORMATIONAL ONLY in Phase 1 — does NOT block task delivery.
 * Uses Gemini 2.5 Flash via Genkit.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const AutoQcInputSchema = z.object({
  clientName: z.string().describe('Original client name from task'),
  clientJobTitle: z.string().describe('Original job title from task'),
  clientEmail: z.string().optional().describe('Original email'),
  clientPhone: z.string().optional().describe('Original phone'),
  clientEducation: z.string().describe('Original education from task'),
  clientExperience: z.string().describe('Original work experience from task'),
  clientSkills: z.string().describe('Original skills from task'),
  generatedProfessionalSummary: z.string().describe('AI-generated professional summary'),
  generatedExperience: z.string().describe('AI-generated experience section'),
  generatedEducation: z.string().describe('AI-generated education section'),
  generatedSkills: z.string().describe('AI-generated skills section'),
  generatedFullText: z.string().describe('Full AI-generated CV text'),
});

export type AutoQcInput = z.infer<typeof AutoQcInputSchema>;

const AutoQcIssueSchema = z.object({
  field: z.string().describe('Field where the issue was found (e.g. "name", "experience", "education", "skills")'),
  severity: z.enum(['critical', 'warning', 'info']).describe('critical = data mismatch/fabrication, warning = omission or imprecision, info = style suggestion'),
  originalValue: z.string().describe('The original value from client data'),
  cvValue: z.string().describe('What appears in the generated CV'),
  description: z.string().describe('Clear explanation of the issue in Arabic'),
});

const AutoQcOutputSchema = z.object({
  passed: z.boolean().describe('true if no critical issues found'),
  score: z.number().describe('Quality score 0-100'),
  issues: z.array(AutoQcIssueSchema).describe('List of quality issues found'),
});

export type AutoQcOutput = z.infer<typeof AutoQcOutputSchema>;

export async function runAutoQc(input: AutoQcInput): Promise<AutoQcOutput> {
  return autoQcFlow(input);
}

// ==================== HARDCODED QC PROMPT ====================

const AUTO_QC_PROMPT = `You are a strict quality-control auditor for professional CVs/Resumes.

Your job is to compare the ORIGINAL client data against the AI-GENERATED CV text and find any discrepancies, fabrications, omissions, or quality issues.

**CHECK THESE CATEGORIES:**

1. **Name Accuracy** (critical if wrong): Does the CV use the exact client name?
2. **Contact Info** (critical if wrong): Email, phone — must match exactly if present.
3. **Job Title** (critical if wrong): Is the target job title correctly reflected?
4. **Experience Accuracy** (critical if fabricated): 
   - Are all listed jobs/roles from the original data? 
   - Were any fake companies, roles, or dates invented?
   - Were any real experiences omitted?
5. **Education Accuracy** (critical if fabricated):
   - Are degrees, institutions, and years from original data?
   - Were any fake qualifications added?
6. **Skills Accuracy** (warning if enhanced):
   - Are skills from the original data?
   - Were irrelevant or unmentioned skills added?
7. **Overall Quality** (info):
   - Is the summary professional and accurate?
   - Are there grammar/spelling issues?
   - Is the formatting consistent?

**SEVERITY LEVELS:**
- **critical**: Data fabrication, wrong name/contact, invented experience or education
- **warning**: Significant omission, skill added without basis, imprecise dates
- **info**: Minor style suggestions, formatting improvements

**SCORING:**
- Start at 100
- Each critical issue: -15 points
- Each warning: -5 points  
- Each info: -1 point
- Minimum score: 0

**ORIGINAL CLIENT DATA:**
- Name: {{clientName}}
- Job Title: {{clientJobTitle}}
- Email: {{clientEmail}}
- Phone: {{clientPhone}}
- Education: {{clientEducation}}
- Experience: {{clientExperience}}
- Skills: {{clientSkills}}

**AI-GENERATED CV:**
- Professional Summary: {{generatedProfessionalSummary}}
- Experience Section: {{generatedExperience}}
- Education Section: {{generatedEducation}}
- Skills Section: {{generatedSkills}}
- Full Text: {{generatedFullText}}

Respond with a JSON object containing passed (boolean), score (number 0-100), and issues (array).
Write all issue descriptions in Arabic.
If everything matches perfectly, return passed=true, score=100, issues=[].`;

// ==============================================================

const autoQcPrompt = ai.definePrompt({
  name: 'autoQcPrompt',
  input: { schema: AutoQcInputSchema },
  output: { schema: AutoQcOutputSchema },
  prompt: AUTO_QC_PROMPT,
});

const autoQcFlow = ai.defineFlow(
  {
    name: 'autoQcFlow',
    inputSchema: AutoQcInputSchema,
    outputSchema: AutoQcOutputSchema,
  },
  async (input) => {
    const { output } = await autoQcPrompt(input);
    return output!;
  }
);
