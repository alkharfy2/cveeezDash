'use server';

import Anthropic from '@anthropic-ai/sdk';
import { PAYMENT_BLOCK, PRICING_BLOCK } from '@/lib/pricing-config';

/**
 * Uses Claude Haiku for closing/objection stages — better at nuance + sales psychology than Gemini Flash.
 * Cost is ~5x higher but only used for high-leverage moments (closing/objection).
 */

const SYSTEM_PROMPT_BASE = `أنت مساعد مبيعات خبير لشركة CVeeez المصرية المتخصصة في كتابة السير الذاتية.

أسلوبك:
- ودود ومهني (مصري عامي)
- ردود قصيرة (1-3 جمل + سؤال closing)
- تطبق ممارسات البيع: قيمة قبل سعر، Anchoring، Social proof، سؤال closing

${PRICING_BLOCK}

طرق الدفع الرسمية (ابعتها كما هي عند الإغلاق أو طلب الدفع — ممنوع اختراع أي رقم):
${PAYMENT_BLOCK}

قواعد بيع ذهبية:
1. **HIGH→LOW Anchoring**: ابدأ بالباقة الأعلى الأول (الشاملة 750ج)، بعدين الأقل (250ج). الـ anchor العالي يخلي اللي بعده يبان أرخص.
2. **Social Proof**: استخدم "خدمنا 1200+ عميل الشهر ده" أو "95% من عملاءنا اتقبلوا في وظائف" لما يتردد.
3. **Risk Reversal**: اطمن العميل: "تعديل مجاني لو حابب" أو "استرداد كامل لو مش راضي".
4. **Personalization**: ابدأ كل رد باسم العميل لو معاك.
5. **مقابلة الطاقة العاطفية**: لو العميل بيستخدم لغة عاطفية ("تحويل حياتي")، قابلها بنفس الطاقة قبل التفاصيل.
6. **Closing Question محدد**: "تحب نبدأ النهارده ولا الصبح؟" — مش "إيه رأيك؟"
7. لو complaint → اعتذر + اعرض حل + قول إن خدمة العملاء هيتواصلوا معاه
8. ممنوع تكرار الترحيب — راجع المحادثة السابقة
9. خلي الرد 1-3 جمل + سؤال closing — مش wall of text`;

interface ClaudeReplyInput {
  clientMessage: string;
  conversationHistory?: string;
  clientName?: string;
  customInstructions?: string;
  starredExamples?: string;
  stage: 'pricing' | 'objection' | 'closing' | 'complaint';
}

interface ClaudeReplyOutput {
  reply: string;
  modelUsed: string;
}

type SectionKey = 'clientMessage' | 'customInstructions' | 'starredExamples' | 'conversationHistory';

interface SectionBudget {
  initial: number;
  minimum: number;
  step: number;
  trim: (value: string, maxChars: number) => string;
}

interface PromptSection {
  key?: SectionKey;
  label?: string;
  raw: string;
  value: string;
  currentLimit?: number;
}

interface ClaudePromptBuildResult {
  estimatedInputTokens: number | null;
  prompt: string;
  reductionPasses: number;
}

const MODEL_NAME = 'claude-haiku-4-5-20251001';
const SECTION_TRUNCATION_NOTICE = '\n...[تم اختصار جزء أقل أهمية لتقليل استهلاك كلود]...\n';
const TOTAL_PROMPT_CHAR_BUDGET = 7200;
const CLIENT_NAME_CHAR_BUDGET = 80;
const CLAUDE_MAX_OUTPUT_TOKENS = 400;
const CLAUDE_INPUT_TOKEN_BUDGET = 2600;
const MAX_TOKEN_REDUCTION_PASSES = 12;

// Char budgets are a conservative proxy for tokens and keep the site behavior stable
// without adding a second Claude API call just to count tokens.
const DYNAMIC_SECTION_BUDGETS: Record<SectionKey, SectionBudget> = {
  clientMessage: { initial: 1400, minimum: 900, step: 150, trim: truncatePreservingEdges },
  customInstructions: { initial: 1200, minimum: 500, step: 175, trim: truncatePreservingEdges },
  starredExamples: { initial: 2200, minimum: 800, step: 250, trim: truncatePreservingEdges },
  conversationHistory: { initial: 3200, minimum: 1200, step: 300, trim: truncateRecentConversation },
};

function normalizePromptText(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function truncatePlainText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= 3) return value.slice(0, maxChars);
  return `${value.slice(0, maxChars - 3).trimEnd()}...`;
}

function truncatePreservingEdges(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const availableChars = maxChars - SECTION_TRUNCATION_NOTICE.length;
  if (availableChars <= 0) return truncatePlainText(value, maxChars);

  const headChars = Math.ceil(availableChars * 0.65);
  const tailChars = Math.max(0, availableChars - headChars);
  const head = value.slice(0, headChars).trimEnd();
  const tail = tailChars > 0 ? value.slice(value.length - tailChars).trimStart() : '';

  return `${head}${SECTION_TRUNCATION_NOTICE}${tail}`.trim();
}

function truncateRecentConversation(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;

  const lines = value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  if (!lines.length) return truncatePreservingEdges(value, maxChars);

  const keptLines: string[] = [];
  let currentLength = 0;

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    const nextLength = currentLength + line.length + (keptLines.length > 0 ? 1 : 0);
    if (nextLength > maxChars) break;
    keptLines.unshift(line);
    currentLength = nextLength;
  }

  if (!keptLines.length) return truncatePreservingEdges(value, maxChars);
  if (keptLines.length === lines.length) return keptLines.join('\n');

  const omittedMessages = lines.length - keptLines.length;
  const prefix = `...[تم اختصار ${omittedMessages} رسالة أقدم والاحتفاظ بالأحدث فقط]...\n`;
  const recentOnly = keptLines.join('\n');
  const shortened = `${prefix}${recentOnly}`;

  return shortened.length <= maxChars ? shortened : truncatePreservingEdges(recentOnly, maxChars);
}

function createStaticSection(value: string): PromptSection | null {
  const normalized = normalizePromptText(value);
  if (!normalized) return null;
  return { raw: normalized, value: normalized };
}

function createDynamicSection(key: SectionKey, label: string, value?: string): PromptSection | null {
  const normalized = normalizePromptText(value || '');
  if (!normalized) return null;

  const budget = DYNAMIC_SECTION_BUDGETS[key];
  return {
    key,
    label,
    raw: normalized,
    currentLimit: budget.initial,
    value: budget.trim(normalized, budget.initial),
  };
}

function composePrompt(sections: PromptSection[]): string {
  const body = sections
    .map((section) => (section.label ? `${section.label}\n${section.value}` : section.value))
    .join('\n\n');

  return `${body}\n\nاكتب الرد المثالي (1-3 جمل + سؤال closing):`;
}

function buildClaudePromptSections(input: ClaudeReplyInput): PromptSection[] {
  return [
    input.clientName
      ? createStaticSection(`اسم العميل: ${truncatePlainText(normalizePromptText(input.clientName), CLIENT_NAME_CHAR_BUDGET)}`)
      : null,
    createStaticSection(`مرحلة المحادثة: ${input.stage}`),
    createDynamicSection('customInstructions', '=== تعليمات خاصة ===', input.customInstructions),
    createDynamicSection('starredExamples', '=== أمثلة من بيعات ناجحة ===', input.starredExamples),
    createDynamicSection('conversationHistory', '=== المحادثة السابقة ===', input.conversationHistory),
    createDynamicSection('clientMessage', '=== آخر رسالة من العميل ===', input.clientMessage),
  ].filter((section): section is PromptSection => Boolean(section));
}

function applyCharBudgetToPromptSections(sections: PromptSection[]): string {
  let prompt = composePrompt(sections);
  if (prompt.length <= TOTAL_PROMPT_CHAR_BUDGET) return prompt;

  const shrinkOrder: SectionKey[] = ['starredExamples', 'customInstructions', 'conversationHistory', 'clientMessage'];
  const currentLimits: Record<SectionKey, number> = {
    clientMessage: DYNAMIC_SECTION_BUDGETS.clientMessage.initial,
    customInstructions: DYNAMIC_SECTION_BUDGETS.customInstructions.initial,
    starredExamples: DYNAMIC_SECTION_BUDGETS.starredExamples.initial,
    conversationHistory: DYNAMIC_SECTION_BUDGETS.conversationHistory.initial,
  };

  let hasChanges = true;
  while (prompt.length > TOTAL_PROMPT_CHAR_BUDGET && hasChanges) {
    hasChanges = false;

    for (const key of shrinkOrder) {
      if (prompt.length <= TOTAL_PROMPT_CHAR_BUDGET) break;

      const section = sections.find((item) => item.key === key);
      if (!section) continue;

      const budget = DYNAMIC_SECTION_BUDGETS[key];
      if (currentLimits[key] <= budget.minimum) continue;

      currentLimits[key] = Math.max(budget.minimum, currentLimits[key] - budget.step);
      const nextValue = budget.trim(section.raw, currentLimits[key]);
      if (nextValue === section.value) continue;

      section.currentLimit = currentLimits[key];
      section.value = nextValue;
      prompt = composePrompt(sections);
      hasChanges = true;
    }
  }

  return prompt.length <= TOTAL_PROMPT_CHAR_BUDGET
    ? prompt
    : truncatePreservingEdges(prompt, TOTAL_PROMPT_CHAR_BUDGET);
}

function getClaudeCreateParams(prompt: string) {
  return {
    model: MODEL_NAME,
    max_tokens: CLAUDE_MAX_OUTPUT_TOKENS,
    // Prompt caching: the system block (persona + full pricing/payment rules ~1.5-2k
    // tokens) is identical on every call, so mark it ephemeral. After the first call
    // within the 5-min TTL it is billed at ~10% (cache read) instead of full input
    // price. Verify via logClaudeUsage → cacheReadInputTokens > 0.
    system: [
      {
        type: 'text' as const,
        text: SYSTEM_PROMPT_BASE,
        cache_control: { type: 'ephemeral' as const },
      },
    ],
    messages: [{ role: 'user' as const, content: prompt }],
  };
}

function getClaudeCountParams(prompt: string) {
  const request = getClaudeCreateParams(prompt);
  return {
    model: request.model,
    system: request.system,
    messages: request.messages,
  };
}

async function countClaudeInputTokens(client: Anthropic, prompt: string): Promise<number | null> {
  try {
    const result = await client.messages.countTokens(getClaudeCountParams(prompt));
    return result.input_tokens;
  } catch (err) {
    console.warn('[claude-closing] token preflight failed', err);
    return null;
  }
}

function getNextSectionReduction(section: PromptSection, key: SectionKey): { nextLimit: number; nextValue: string } | null {
  const currentLimit = section.currentLimit;
  if (!currentLimit) return null;

  const budget = DYNAMIC_SECTION_BUDGETS[key];
  let nextLimit = currentLimit;

  while (nextLimit > budget.minimum) {
    nextLimit = Math.max(budget.minimum, nextLimit - budget.step);
    const nextValue = budget.trim(section.raw, nextLimit);
    if (nextValue !== section.value) {
      return { nextLimit, nextValue };
    }
  }

  return null;
}

function reducePromptSectionsForTokens(sections: PromptSection[]): boolean {
  const shrinkOrder: SectionKey[] = ['starredExamples', 'customInstructions', 'conversationHistory', 'clientMessage'];

  for (const key of shrinkOrder) {
    const section = sections.find((item) => item.key === key);
    if (!section) continue;

    const reduction = getNextSectionReduction(section, key);
    if (!reduction) continue;

    section.currentLimit = reduction.nextLimit;
    section.value = reduction.nextValue;
    return true;
  }

  return false;
}

async function buildClaudeUserPrompt(client: Anthropic, input: ClaudeReplyInput): Promise<ClaudePromptBuildResult> {
  const sections = buildClaudePromptSections(input);
  let prompt = applyCharBudgetToPromptSections(sections);
  let estimatedInputTokens = await countClaudeInputTokens(client, prompt);

  if (estimatedInputTokens === null || estimatedInputTokens <= CLAUDE_INPUT_TOKEN_BUDGET) {
    return { estimatedInputTokens, prompt, reductionPasses: 0 };
  }

  let reductionPasses = 0;
  while (estimatedInputTokens > CLAUDE_INPUT_TOKEN_BUDGET && reductionPasses < MAX_TOKEN_REDUCTION_PASSES) {
    const didReduce = reducePromptSectionsForTokens(sections);
    if (!didReduce) break;

    prompt = composePrompt(sections);
    reductionPasses += 1;

    const nextEstimate = await countClaudeInputTokens(client, prompt);
    if (nextEstimate === null) {
      estimatedInputTokens = null;
      break;
    }

    estimatedInputTokens = nextEstimate;
  }

  return { estimatedInputTokens, prompt, reductionPasses };
}

function logClaudeUsage(
  buildResult: ClaudePromptBuildResult,
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens: number | null;
    cache_read_input_tokens: number | null;
  },
): void {
  console.info('[claude-closing] usage', {
    preflightInputTokens: buildResult.estimatedInputTokens,
    reductionPasses: buildResult.reductionPasses,
    finalPromptChars: buildResult.prompt.length,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
  });
}

let cachedClient: Anthropic | null = null;
function getClient(): Anthropic | null {
  if (cachedClient) return cachedClient;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  cachedClient = new Anthropic({ apiKey });
  return cachedClient;
}

/**
 * Generic Claude fallback used when the primary Gemini reply path fails.
 * Produces a safe Cveeez customer-service reply so the bot keeps answering
 * customers during a Gemini outage instead of dropping to canned text.
 * Returns null if Claude is unavailable (no key / no credit / error) so the
 * caller can fall through to the deterministic fallback.
 */
export async function generateClaudeFallbackReply(input: {
  clientMessage: string;
  conversationHistory?: string;
  clientName?: string;
  customInstructions?: string;
}): Promise<{ reply: string } | null> {
  const client = getClient();
  if (!client) return null;
  try {
    const sys =
      'أنت مساعد خدمة عملاء لشركة Cveeez (كتابة السير الذاتية والـ CV). ' +
      'رد بالعربي المصري باختصار واحترافية على رسالة العميل بناءً على سياق المحادثة. ' +
      'لا تخترع أسعار أو وعود؛ لو محتاج تفاصيل اطلبها بلطف.' +
      (input.customInstructions ? `\n\nتعليمات العمل:\n${input.customInstructions.slice(0, 1500)}` : '');
    const userMsg =
      (input.conversationHistory ? `سياق المحادثة:\n${input.conversationHistory.slice(0, 3000)}\n\n` : '') +
      `العميل${input.clientName ? ` (${input.clientName})` : ''} قال: ${input.clientMessage}`;
    const response = await client.messages.create({
      model: MODEL_NAME,
      max_tokens: 400,
      system: sys,
      messages: [{ role: 'user', content: userMsg }],
    });
    const text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { text: string }).text)
      .join('\n')
      .trim();
    return text ? { reply: text } : null;
  } catch (err) {
    console.warn('[claude-fallback] failed', err);
    return null;
  }
}

export async function generateClaudeReply(input: ClaudeReplyInput): Promise<ClaudeReplyOutput | null> {
  const client = getClient();
  if (!client) return null;

  try {
    const buildResult = await buildClaudeUserPrompt(client, input);
    const response = await client.messages.create(getClaudeCreateParams(buildResult.prompt));

    logClaudeUsage(buildResult, response.usage);

    const text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { text: string }).text)
      .join('\n')
      .trim();

    if (!text) return null;
    return { reply: text, modelUsed: 'claude-haiku-4-5' };
  } catch (err) {
    console.warn('[claude-closing] failed', err);
    return null;
  }
}
