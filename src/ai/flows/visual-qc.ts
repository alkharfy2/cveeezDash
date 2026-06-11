'use server';
/**
 * @fileOverview Visual QC — analyzes the delivery PDF/image using Gemini Vision.
 * Checks design quality, data accuracy, and ATS compatibility by looking at the actual file.
 * Uses Gemini 2.5 Flash via Genkit multimodal input.
 */

import { z, type Genkit } from 'genkit';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';

// ==================== SCHEMAS ====================

const VisualQcIssueSchema = z.object({
  description: z.string().describe('Clear explanation of the issue in Arabic'),
  severity: z.enum(['critical', 'warning', 'info']).describe('critical = major problem, warning = needs attention, info = suggestion'),
});

const VisualQcCheckSchema = z.object({
  score: z.number().min(0).max(100).describe('Score 0-100 for this category'),
  passed: z.boolean().describe('true if score >= 70'),
  issues: z.array(VisualQcIssueSchema).describe('List of issues found in this category'),
});

const VisualQcOutputSchema = z.object({
  overallScore: z.number().min(0).max(100).describe('Overall quality score 0-100'),
  passed: z.boolean().describe('true if no critical issues and overall score >= 70'),
  designCheck: VisualQcCheckSchema.describe('Design and formatting check results'),
  dataCheck: VisualQcCheckSchema.describe('Data accuracy check results'),
  atsCheck: VisualQcCheckSchema.describe('ATS compatibility check results'),
  contentCheck: VisualQcCheckSchema.describe('Content quality, grammar and language check results'),
  suggestions: z.array(z.string()).describe('Improvement suggestions in Arabic'),
});

export type VisualQcOutput = z.infer<typeof VisualQcOutputSchema>;
export type VisualQcIssue = z.infer<typeof VisualQcIssueSchema>;

// ==================== PROMPT ====================

const VISUAL_QC_PROMPT = `أنت مراجع جودة محترف ودقيق للسير الذاتية (CVs/Resumes) بمعايير دولية معتمدة.

**التاريخ الحالي: {{currentDate}}** — استخدم هذا التاريخ كمرجع عند تقييم ما إذا كانت التواريخ في السيرة الذاتية مستقبلية أم لا.

سأرسل لك ملف سيرة ذاتية (PDF أو صورة). افحصه بدقة وأعطني تقرير جودة شامل بناءً على المعايير التالية:

**1. فحص التصميم والتنسيق (designCheck):**
بناءً على معايير Novoresume و Zety و TopResume:
- هل التنسيق العام متناسق ومحترف ومناسب للمجال الوظيفي؟
- هل الخطوط موحدة ومقروءة وبحجم مناسب (10-12pt)؟ لا تستخدم خطوط غير احترافية.
- هل الألوان متناسقة ومناسبة (ألوان محايدة/مهنية)؟
- هل المحاذاة (alignment) سليمة ومتسقة في كل الأقسام (نص، عناوين، تواريخ)؟
- هل فيه أي نص مقطوع أو خارج حدود الصفحة أو متداخل؟
- هل المسافات (spacing) بين الأقسام والسطور متناسقة ومتوازنة؟
- هل فيه توازن جيد بين النص والمساحات البيضاء (whitespace)؟
- هل الهوامش (margins) مناسبة ومتسقة (0.5" على الأقل)؟
- هل عدد الصفحات مناسب (1-2 صفحات كحد أقصى)؟ أكثر من صفحتين يُعتبر warning.
- هل الملف تم تصديره بشكل سليم بدون artifacts أو مشاكل بصرية؟
- هل يتم استخدام نقاط (bullet points) لعرض الإنجازات والمسؤوليات؟
- هل الترتيب الزمني عكسي (الأحدث أولاً) في أقسام الخبرة والتعليم؟

**2. فحص مطابقة البيانات (dataCheck):**
تأكد أن البيانات التالية تظهر بشكل صحيح ودقيق في الملف:
- الاسم: {{clientName}}
- المسمى الوظيفي: {{clientJobTitle}}
- الإيميل: {{clientEmail}}
- الموبايل: {{clientPhone}}

فحوصات إضافية مهمة:
- **تقييم التواريخ (مهم جداً):** التاريخ الحالي هو {{currentDate}}.
  * تاريخ مثل "Dec 2025" أو "2025" يُعتبر **ماضي** لأنه قبل {{currentDate}}.
  * تاريخ مثل "Oct 2024 – Dec 2025" يُعتبر **فترة منتهية** وليست مستقبلية.
  * فقط التواريخ التي تأتي بالكامل **بعد** شهر مارس 2026 تُعتبر مستقبلية (مثل: "April 2026" أو "2027").
  * تاريخ في السنة الحالية (2026) ولكن الشهر غير محدد = info فقط (وليس critical).
  * لا تُسجل تاريخ كـ critical إلا إذا كان واضحاً 100% أنه في المستقبل.
- هل أسماء الشركات والمؤسسات التعليمية مكتوبة بشكل صحيح ومتسق؟
- هل الدرجات العلمية وأسماء الجامعات منطقية وصحيحة؟
- هل معلومات الاتصال كاملة (الاسم، الهاتف، الإيميل، الموقع/المدينة)؟
- هل عنوان الإيميل يبدو احترافي (ليس اسم مستعار غير ملائم)؟

لو أي بيان أساسي (اسم/موبايل/إيميل/مسمى وظيفي) مش موجود أو مكتوب غلط، سجله كمشكلة critical.
لو الاسم أو المسمى الوظيفي مكتوب بشكل مختلف قليلاً (ترجمة أو اختصار أو capitalization مختلفة)، سجله كـ warning.

**3. فحص توافق ATS (atsCheck):**
بناءً على معايير Jobscan و TopResume (98.4% من شركات Fortune 500 تستخدم ATS):
- هل الكلمات المفتاحية (keywords) المهمة للوظيفة "{{clientJobTitle}}" موجودة بشكل كافي ومتكرر (2-3 مرات)؟
- هل العناوين تستخدم مسميات قياسية (مثل: Professional Summary, Work Experience, Education, Skills, Certifications أو ما يعادلها)؟ عناوين إبداعية غير قياسية = warning.
- هل هناك أقسام رئيسية مفقودة (ملخص احترافي، خبرات، تعليم، مهارات)؟ قسم مفقود = critical.
- هل التنسيق خالي من جداول معقدة أو أعمدة متعددة متداخلة قد تعيق قراءة الـ ATS؟
- هل يوجد رسومات أو صور تحتوي على نصوص مهمة (الـ ATS لا يقرأ النصوص داخل الصور)؟
- هل المعلومات المهمة موجودة في جسم المستند (وليس في Headers/Footers فقط)؟
- هل يتم استخدام bullet points بسيطة (وليس رموز معقدة)؟
- هل يوجد مزيج جيد من المهارات التقنية (hard skills) والمهارات الشخصية (soft skills)؟

**4. فحص جودة المحتوى واللغة (contentCheck):**
بناءً على أفضل الممارسات من خبراء كتابة السير الذاتية (CPRW):
- هل يوجد أخطاء إملائية أو نحوية واضحة؟ أخطاء إملائية = critical (تدل على عدم الاهتمام بالتفاصيل).
- هل يتم استخدام أفعال قوية (action verbs) مثل: Led, Managed, Achieved, Implemented, Developed, Increased, Reduced, Created?
- هل الإنجازات مدعومة بأرقام وإحصائيات (مثل: "زيادة المبيعات بنسبة 25%"، "إدارة فريق من 15 فرد")؟ غياب الأرقام = warning.
- هل الملخص الاحترافي (Professional Summary) موجز وقوي (3-5 جمل) ويعرض أقوى المؤهلات؟
- هل زمن الأفعال متسق (ماضي للوظائف السابقة، مضارع للوظيفة الحالية)؟
- هل اللغة احترافية ومباشرة بدون عبارات حشو أو buzzwords فارغة مثل "hardworking" أو "team player" بدون سياق؟
- هل كل نقطة (bullet point) في قسم الخبرة تعرض مسؤولية أو إنجاز محدد وليس وصف عام؟
- هل المحتوى مناسب ومرتبط بالمسمى الوظيفي "{{clientJobTitle}}"؟

**الدرجات:**
- كل فحص من 0 إلى 100
- Overall score = المتوسط المرجح للأربع فحوصات (التصميم 20%، البيانات 30%، ATS 25%، المحتوى 25%)
- passed = true لو مفيش مشاكل critical و الـ overall score >= 70

**مقياس الدرجات:**
- 90-100: ممتاز — السيرة الذاتية جاهزة للإرسال
- 70-89: جيد — يحتاج تحسينات بسيطة
- 50-69: متوسط — يحتاج مراجعة وتعديلات
- أقل من 50: ضعيف — يحتاج إعادة عمل

**دعم اللغة العربية:**
- السيرة الذاتية قد تكون مكتوبة بالعربية أو الإنجليزية أو مزيج منهما.
- لو السيرة الذاتية بالعربية، افحصها بنفس المعايير بالضبط مع مراعاة:
  - اتجاه النص (RTL) — تأكد أن المحاذاة سليمة لنص يُقرأ من اليمين لليسار.
  - الأخطاء اللغوية العربية (إملائية ونحوية) لها نفس أهمية الأخطاء الإنجليزية.
  - العناوين بالعربية مثل (الملخص المهني، الخبرات العملية، التعليم، المهارات) مقبولة تماماً.
  - الأفعال العربية القوية مثل (أدرتُ، طوّرتُ، حققتُ، قدتُ، أنجزتُ) تعادل Action Verbs.
- لو الـ CV يمزج بين العربية والإنجليزية، تأكد أن اللغتين مستخدمتان بشكل متسق ومنظم.

**مهم جدًا:**
- اكتب كل الأوصاف والاقتراحات بالعربية
- كن محدد ودقيق في وصف المشاكل وأذكر مكانها بالتحديد في الملف
- لو الملف سليم ومفيش مشاكل، قول كده بوضوح
- لا تخترع مشاكل غير موجودة — كن صادق ودقيق
- ركّز على المشاكل الحقيقية التي تؤثر على فرص المتقدم في الحصول على مقابلة`;

// ==================== FLOW ====================

interface VisualQcInput {
  fileUrl: string;
  fileType: 'pdf' | 'image';
  clientName: string;
  clientJobTitle: string;
  clientEmail?: string;
  clientPhone?: string;
}

// Multimodal payload sent to Gemini for each attempt.
interface VisualQcPayload {
  contentType: string;
  dataUrl: string;
  promptText: string;
}

// Run the multimodal QC generate on ONE (key, model) Gemini instance.
function defineVisualQcOp(aiInstance: Genkit, _idx: number) {
  return async (payload: VisualQcPayload): Promise<VisualQcOutput> => {
    const result = await aiInstance.generate({
      // model is bound to the instance (flash → lite across the pool), so we
      // don't hardcode it here — that's what lets the rotation fall back to the
      // lite model (separate free-tier quota) when flash is RESOURCE_EXHAUSTED.
      prompt: [
        { media: { contentType: payload.contentType, url: payload.dataUrl } },
        { text: payload.promptText },
      ],
      output: { schema: VisualQcOutputSchema },
      config: { temperature: 0.2 }, // Low temperature for consistent QC results
    });
    if (!result.output) {
      throw new Error('AI did not return structured output');
    }
    return result.output;
  };
}

// Same per-key + model failover the rest of the app uses: tries every Gemini key
// on gemini-2.5-flash, then every key on gemini-2.5-flash-lite (separate quota).
// Fixes the 429 RESOURCE_EXHAUSTED that killed QC when the single flash key ran out.
const runVisualQcRotating = makeRotatingGeminiOp<VisualQcPayload, VisualQcOutput>(
  defineVisualQcOp,
  'visualQc',
);

export async function runVisualQc(input: VisualQcInput): Promise<VisualQcOutput> {
  // Fetch the file and convert to base64 (R2 CDN has Content-Disposition: attachment)
  const response = await fetch(input.fileUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch file: ${response.status} ${response.statusText}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const base64 = buffer.toString('base64');

  const contentType = input.fileType === 'pdf' ? 'application/pdf' : 'image/jpeg';
  const dataUrl = `data:${contentType};base64,${base64}`;

  // Build the prompt with client data
  const now = new Date();
  const currentDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const promptText = VISUAL_QC_PROMPT
    .replaceAll('{{currentDate}}', currentDate)
    .replaceAll('{{clientName}}', input.clientName || 'غير متوفر')
    .replaceAll('{{clientJobTitle}}', input.clientJobTitle || 'غير متوفر')
    .replaceAll('{{clientEmail}}', input.clientEmail || 'غير متوفر')
    .replaceAll('{{clientPhone}}', input.clientPhone || 'غير متوفر');

  // Send to Gemini with Vision (multimodal) — across every key + the lite model
  // fallback, so an exhausted flash quota no longer fails the whole check.
  const output = await runVisualQcRotating({ contentType, dataUrl, promptText });

  // Clamp individual scores to 0-100 (safety net)
  const clamp = (v: number) => Math.round(Math.max(0, Math.min(100, v)));
  output.designCheck.score = clamp(output.designCheck.score);
  output.dataCheck.score = clamp(output.dataCheck.score);
  output.atsCheck.score = clamp(output.atsCheck.score);
  output.contentCheck.score = clamp(output.contentCheck.score);

  // Fix passed flags to match threshold
  output.designCheck.passed = output.designCheck.score >= 70;
  output.dataCheck.passed = output.dataCheck.score >= 70;
  output.atsCheck.passed = output.atsCheck.score >= 70;
  output.contentCheck.passed = output.contentCheck.score >= 70;

  // Recalculate overallScore using the correct weighted formula
  // Design 20% + Data 30% + ATS 25% + Content 25%
  output.overallScore = clamp(
    output.designCheck.score * 0.20 +
    output.dataCheck.score * 0.30 +
    output.atsCheck.score * 0.25 +
    output.contentCheck.score * 0.25
  );

  // Determine passed: no critical issues AND overall >= 70
  const hasCritical = [
    ...output.designCheck.issues,
    ...output.dataCheck.issues,
    ...output.atsCheck.issues,
    ...output.contentCheck.issues,
  ].some(i => i.severity === 'critical');
  output.passed = !hasCritical && output.overallScore >= 70;

  return output;
}
