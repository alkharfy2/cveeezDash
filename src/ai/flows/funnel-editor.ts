'use server';
/**
 * @fileOverview AI assistant for editing the WhatsApp funnel in plain Arabic.
 *
 * The owner types "خلي أول سؤال يسأل عن المجال قبل نوع الخدمة" and gets back a
 * complete, valid flow. Two rules make this safe enough to expose:
 *
 *  1. The model NEVER writes to Firestore. It returns a candidate flow that the
 *     API re-validates with parseFlow() and the settings page shows as a diff.
 *     A human presses publish. An LLM quietly rewriting the live sales script
 *     is not a feature.
 *
 *  2. WhatsApp's hard limits are in the prompt AND enforced afterwards. Models
 *     cheerfully produce four reply buttons; Meta rejects the send at runtime,
 *     mid-conversation with a real client. Validation is the backstop, the
 *     prompt is just there to make the first attempt usually correct.
 */

import { z, type Genkit } from 'genkit';
import { ai, GEMINI_MODELS, getGeminiAiPool } from '@/ai/genkit';
import { WA_LIMITS, STEP_TYPES, FUNNEL_ACTIONS, parseFlow, type FunnelFlow } from '@/lib/funnel/schema';

const FunnelEditorInputSchema = z.object({
  instruction: z.string().describe('What the admin wants changed, in Arabic'),
  currentFlow: z.string().describe('The current flow as JSON'),
  /**
   * Validator output from a rejected previous attempt. Part of the INPUT schema
   * on purpose: an earlier version referenced this from a second, separately-
   * defined retry prompt whose schema did not declare it, so the Handlebars
   * block silently rendered nothing and the retry re-ran with no new
   * information. One schema, one prompt, no silent gap.
   */
  priorIssues: z.string().describe('Why the previous attempt was rejected. Empty on the first try.'),
});
export type FunnelEditorInput = z.infer<typeof FunnelEditorInputSchema>;

const FunnelEditorOutputSchema = z.object({
  flowJson: z.string().describe('The COMPLETE updated flow as a JSON string'),
  summary: z.string().describe('One or two Arabic sentences describing what changed'),
  warnings: z.array(z.string()).describe('Anything the admin should double-check. [] if none.'),
});
export type FunnelEditorOutput = z.infer<typeof FunnelEditorOutputSchema>;

export interface FunnelEditorResult {
  ok: boolean;
  flow?: FunnelFlow;
  summary?: string;
  warnings?: string[];
  error?: string;
}

const SYSTEM_PROMPT = `أنت مساعد بيعدّل "فلو" محادثة واتساب لشركة CVeeez (خدمات سير ذاتية في مصر).

بتستقبل الفلو الحالي كـ JSON + طلب تعديل بالعربي، وبترجّع الفلو **كامل** بعد التعديل.

## قواعد لا تُكسر

1. رجّع الفلو **كامل** — كل الخطوات، مش الجزء المعدّل بس.
2. متغيّرش \`id\` بتاع أي خطوة موجودة إلا لو الطلب صريح كده — الـ id بيتخزّن على محادثات عملاء شغالة دلوقتي، وتغييره بيوقّفهم.
3. متغيّرش \`id\` بتاع الفلو نفسه ولا رقم \`version\`.
4. كل \`next\` لازم يشاور على \`id\` خطوة موجودة فعلاً.
5. كل خطوة لازم يكون ليها \`next\` أو \`isFinal: true\` أو تكون \`type: "handoff"\`.
6. كل خطوة لازم توصل في النهاية لنهاية — ممنوع دايرة مقفولة.
7. اكتب كل النصوص بالعامية المصرية المحترمة، زي موظف مبيعات شاطر — مش لغة روبوت.

## حدود واتساب (لو كسرتها الرسالة هتترفض من ميتا)

- \`type: "buttons"\`: **${WA_LIMITS.buttonsMax} أزرار كحد أقصى**، عنوان الزر ≤ ${WA_LIMITS.buttonTitleMax} حرف، نص الرسالة ≤ ${WA_LIMITS.bodyMaxButtons}
- \`type: "list"\`: **${WA_LIMITS.listRowsMaxTotal} اختيارات كحد أقصى إجمالي**، عنوان الاختيار ≤ ${WA_LIMITS.listRowTitleMax} حرف، الوصف ≤ ${WA_LIMITS.listRowDescriptionMax} حرف، ولازم \`listButtonText\` ≤ ${WA_LIMITS.listButtonTextMax} حرف
- \`header\` ≤ ${WA_LIMITS.headerMax} · \`footer\` ≤ ${WA_LIMITS.footerMax}
- محتاج أكتر من ${WA_LIMITS.listRowsMaxTotal} اختيار؟ اعمل قائمتين متتاليتين، مش قائمة واحدة أطول.

## أنواع الخطوات
${STEP_TYPES.join(' · ')}

- \`free_text\` و \`file_upload\` **لازم** يكون ليهم \`saveAs\`
- \`action\` لازم يكون ليها \`action\` من: ${FUNNEL_ACTIONS.join(' · ')}
- \`handoff\` = تحويل لموظف بشري، ومالهاش \`next\`

## سياسات الشغل (متكسرهاش حتى لو الطلب طلب كده)
- خدمات LinkedIn و Portfolio وباقات التوظيف **لازم** تروح \`handoff\` — الـ AI مش بيعملها.
- **ممنوع** أي وعد بوظيفة أو ضمان توظيف. باقة "وظيفتك علينا" اتلغت — الاسم الصح "باقات التوظيف".
- **ممنوع** تخترع أسعار. الأسعار الحالية في الفلو هي المرجع.
- الفلو المفروض يخلص بأقل عدد أسئلة ممكن (نافذة 72 ساعة المجانية).

رجّع \`flowJson\` كنص JSON صالح، و\`summary\` بالعربي، و\`warnings\` بأي حاجة محتاجة مراجعة.`;

const PROMPT_TEMPLATE = `${SYSTEM_PROMPT}

---

## الفلو الحالي
\`\`\`json
{{currentFlow}}
\`\`\`

## طلب التعديل
{{instruction}}

{{#if priorIssues}}
⚠️ محاولتك السابقة اتّرفضت للأسباب دي — صلّحها بالظبط ورجّع الفلو كامل تاني:
{{priorIssues}}
{{/if}}`;

/**
 * One prompt per Genkit instance, defined lazily and cached.
 *
 * Genkit registers prompts by name on the instance. Defining one per call (an
 * earlier version used a `Date.now()`-suffixed name) grows that registry
 * without bound on a warm serverless instance, and defining the prompt on the
 * module-level `ai` while looping over the key pool meant every attempt used
 * the SAME api key — the rotation was decorative.
 */
function definePromptFor(instance: Genkit) {
  return instance.definePrompt({
    name: 'funnelEditorPrompt',
    input: { schema: FunnelEditorInputSchema },
    output: { schema: FunnelEditorOutputSchema },
    prompt: PROMPT_TEMPLATE,
  });
}

type FunnelPrompt = ReturnType<typeof definePromptFor>;
const promptCache = new Map<Genkit, FunnelPrompt>();

function getPrompt(instance: Genkit): FunnelPrompt {
  let p = promptCache.get(instance);
  if (!p) {
    p = definePromptFor(instance);
    promptCache.set(instance, p);
  }
  return p;
}

/**
 * Ask the model for an edited flow, then hold it to the same validator the API
 * and the store use. On a validation failure the issues are fed back for one
 * retry — models fix a named constraint reliably when told exactly which one
 * they broke, and one retry is cheaper than making the admin rephrase.
 */
export async function editFunnelWithAi(
  instruction: string,
  currentFlow: FunnelFlow,
): Promise<FunnelEditorResult> {
  const currentJson = JSON.stringify(currentFlow, null, 2);
  const pool = getGeminiAiPool(GEMINI_MODELS[0]);
  const instances = pool.length ? pool : [ai];

  let lastError = 'مفيش رد من المساعد';
  // Carries validator feedback from one attempt into the next. Models fix a
  // NAMED constraint reliably; "try again" alone usually reproduces the fault.
  let priorIssues = '';

  for (const instance of instances.slice(0, 2)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { output } = await getPrompt(instance)({
          instruction,
          currentFlow: currentJson,
          priorIssues,
        });

        if (!output?.flowJson) {
          lastError = 'المساعد رجّع رد فاضي';
          continue;
        }

        let candidate: unknown;
        try {
          // Models wrap JSON in ```json fences despite being told not to.
          candidate = JSON.parse(output.flowJson.replace(/^```(?:json)?\s*|\s*```$/g, '').trim());
        } catch {
          lastError = 'المساعد رجّع JSON مش صالح';
          continue;
        }

        // Force the identity fields back to the originals. A model that renames
        // the flow or bumps the version would break the optimistic-concurrency
        // check and orphan the stored versions.
        const withIdentity = {
          ...(candidate as Record<string, unknown>),
          id: currentFlow.id,
          version: currentFlow.version,
        };

        const parsed = parseFlow(withIdentity);
        if (!parsed.ok) {
          const detail = parsed.issues
            .map((i) => `- ${i.stepId ? `[${i.stepId}] ` : ''}${i.message}`)
            .join('\n');
          lastError = `الفلو المقترح مش صالح: ${parsed.issues.map((i) => i.message).join(' · ')}`;
          priorIssues = detail;
          continue;
        }

        return {
          ok: true,
          flow: parsed.flow,
          summary: output.summary,
          warnings: output.warnings || [],
        };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  return { ok: false, error: lastError };
}
