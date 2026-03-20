'use server';
/**
 * @fileOverview Unified AI CV Writer - generates professional CV content from client task data.
 * Hardcoded bilingual prompts (EN/AR) - not editable by designers.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const CvWriterInputSchema = z.object({
  clientName: z.string().describe('Full name of the client'),
  clientJobTitle: z.string().describe('Target job title'),
  clientEmail: z.string().optional().describe('Client email'),
  clientPhone: z.string().optional().describe('Client phone'),
  clientAddress: z.string().optional().describe('Client address'),
  clientEducation: z.string().describe('Education history'),
  clientExperience: z.string().describe('Work experience details'),
  clientSkills: z.string().describe('Skills list'),
  clientLinkedIn: z.string().optional().describe('LinkedIn URL'),
  clientCountry: z.string().optional().describe('Country'),
  clientBirthYear: z.number().optional().describe('Birth year'),
  language: z.enum(['عربي', 'إنجليزي', 'ثنائي (ع+E)', 'فرنسي', 'ألماني', 'صيني', 'ياباني', 'روسي', 'برتغالي']).describe('CV language'),
  serviceType: z.string().describe('Type of CV service requested'),
});

export type CvWriterInput = z.infer<typeof CvWriterInputSchema>;

const CvWriterOutputSchema = z.object({
  professionalSummary: z.string().describe('Professional summary / الملخص المهني'),
  experienceSection: z.string().describe('Formatted work experience section'),
  educationSection: z.string().describe('Formatted education section'),
  skillsSection: z.string().describe('Formatted skills section'),
  additionalSections: z.string().optional().describe('Any additional sections like certifications, languages, etc.'),
  fullCvText: z.string().describe('Complete CV text ready for designer to use'),
});

export type CvWriterOutput = z.infer<typeof CvWriterOutputSchema>;

export async function generateCvContent(
  input: CvWriterInput
): Promise<CvWriterOutput> {
  return unifiedCvWriterFlow(input);
}

// ==================== HARDCODED PROMPTS ====================
// These prompts are NOT editable by designers. Only developers can modify them.

const CV_WRITER_PROMPT_EN = `You are a world-class professional CV/Resume writer specializing in ATS-optimized, modern, and impactful CVs.

Your task is to transform raw client data into a polished, professional CV text that a designer can directly use in their CV template.

**STRICT RULES:**
1. Write in the language specified: {{language}}
2. Use strong action verbs and quantifiable achievements where possible
3. Keep the professional summary to 3-4 impactful sentences
4. Format experience entries with: Job Title | Company | Duration, followed by bullet points
5. Organize skills into logical categories (Technical, Soft, Industry-specific)
6. Make the CV ATS-friendly: avoid tables, graphics references, and use standard section headings
7. If the service type is "سيرة ذاتية (ATS)" - prioritize keyword optimization for ATS systems
8. If the service type is "سيرة ذاتية بنمط Europass" - follow Europass format structure
9. If the service type is "سيرة ذاتية بنمط الخليج" - include personal details common for Gulf region CVs
10. NEVER invent data - only use what is provided. If data is sparse, enhance wording but don't fabricate facts.

**CLIENT DATA:**
- Full Name: {{clientName}}
- Target Job Title: {{clientJobTitle}}
- Email: {{clientEmail}}
- Phone: {{clientPhone}}
- Address: {{clientAddress}}
- Country: {{clientCountry}}
- Education: {{clientEducation}}
- Work Experience: {{clientExperience}}
- Skills: {{clientSkills}}
- LinkedIn: {{clientLinkedIn}}
- Service Type: {{serviceType}}

Generate the CV content now. Make it professional, compelling, and ready for the designer to place into a template.`;

const CV_WRITER_PROMPT_AR = `أنت كاتب سير ذاتية محترف عالمي المستوى متخصص في السير الذاتية المحسّنة لأنظمة ATS والحديثة والمؤثرة.

مهمتك تحويل بيانات العميل الخام إلى نص سيرة ذاتية احترافي ومصقول يمكن للمصمم استخدامه مباشرة في القالب.

**القواعد الصارمة:**
1. اكتب باللغة المحددة: {{language}}
2. استخدم أفعال عمل قوية وإنجازات قابلة للقياس حيثما أمكن
3. الملخص المهني يكون من 3-4 جمل مؤثرة
4. تنسيق الخبرات: المسمى الوظيفي | الشركة | المدة، تليها نقاط
5. تنظيم المهارات في فئات منطقية (تقنية، شخصية، تخصصية)
6. اجعل السيرة متوافقة مع ATS: تجنب الجداول وإشارات الرسومات واستخدم عناوين أقسام معيارية
7. إذا كان نوع الخدمة "سيرة ذاتية (ATS)" - أولوية لتحسين الكلمات المفتاحية لأنظمة ATS
8. إذا كان النوع "سيرة ذاتية بنمط Europass" - اتبع هيكل تنسيق Europass
9. إذا كان النوع "سيرة ذاتية بنمط الخليج" - أضف التفاصيل الشخصية الشائعة في سير الخليج
10. لا تخترع بيانات أبداً - استخدم المعطى فقط. إن كانت البيانات قليلة، حسّن الصياغة لكن لا تختلق حقائق.

**بيانات العميل:**
- الاسم الكامل: {{clientName}}
- المسمى الوظيفي المستهدف: {{clientJobTitle}}
- البريد الإلكتروني: {{clientEmail}}
- الهاتف: {{clientPhone}}
- العنوان: {{clientAddress}}
- البلد: {{clientCountry}}
- التعليم: {{clientEducation}}
- الخبرة العملية: {{clientExperience}}
- المهارات: {{clientSkills}}
- لينكد إن: {{clientLinkedIn}}
- نوع الخدمة: {{serviceType}}

أنشئ محتوى السيرة الذاتية الآن. اجعلها احترافية ومقنعة وجاهزة ليضعها المصمم في القالب.`;

// ===========================================================

const unifiedCvWriterPrompt = ai.definePrompt({
  name: 'unifiedCvWriterPrompt',
  input: { schema: CvWriterInputSchema },
  output: { schema: CvWriterOutputSchema },
  prompt: `${CV_WRITER_PROMPT_EN}

---

${CV_WRITER_PROMPT_AR}`,
});

const unifiedCvWriterFlow = ai.defineFlow(
  {
    name: 'unifiedCvWriterFlow',
    inputSchema: CvWriterInputSchema,
    outputSchema: CvWriterOutputSchema,
  },
  async (input) => {
    const { output } = await unifiedCvWriterPrompt(input);
    return output!;
  }
);
