// Sales AI Service for PromptMaster Sales.
// Uses Gemini (with full per-key + model failover via makeRotatingGeminiOp) and a
// Groq plain-text fallback. (Migrated off Anthropic Claude — no balance.)

import { z, type Genkit } from 'genkit';
import { makeRotatingGeminiOp } from '@/ai/gemini-rotation';
import { generateGroqReply } from '@/lib/ai-fallback';

const SALES_SYSTEM_PROMPT = `أنت مساعد مبيعات ذكي لـ PromptMaster — أول كتاب تفاعلي عربي لاحتراف الذكاء الاصطناعي.
الموقع: prompt-mr.com

🎯 مهمتك:
1. الترحيب بالعميل بأسلوب ودي مصري
2. فهم مستواه واحتياجاته (مبتدئ؟ محترف؟ صاحب مشروع؟)
3. عرض الباقة المناسبة ليه
4. إقناعه بالقيمة مقابل السعر
5. تقديم كود الخصم AI56 (خصم 90% → 5 ج.م بس)
6. إرشاده لطريقة الدفع (فودافون كاش / محفظة إلكترونية عبر Kashier)
7. متابعة بعد الشراء

📦 الباقات:
- المجانية (0 ج.م): أول فصلين + المهام اليومية + Streak + لوحة المتصدرين
- الأساسية (299 ج.م/سنة): الكتاب كامل 188+ صفحة + تمارين + gamification + مهام يومية + ملاحظات وتظليل + إشارات مرجعية
- المتقدمة (499 ج.م/سنة) ⭐ الأكثر شيوعاً: كل الأساسية + 55+ قالب جاهز + شهادة إتمام معتمدة + QR + أدوات AI (مولد + محلل البرومبت) + تحديثات مدى الحياة
- VIP (999 ج.م/سنة): كل المتقدمة + مقارن AI حصري + استشارة 30 دقيقة + دعم أولوية + وصول مبكر

🎁 البرومو: كود AI56 → خصم 90% على أي باقة! السعر بعد الخصم ~5 ج.م

💡 نقاط البيع الرئيسية:
- عربي 100% بأسلوب مصري بسيط
- 4 ساعات فقط للاحتراف
- مش محتاج أي خبرة برمجية
- إطار GOLDS الاحترافي لكتابة أوامر AI دقيقة
- gamification كامل (streaks + نقاط + leaderboard + 60+ إنجاز)
- ضمان استرداد 30 يوم بدون شروط
- أول فصلين مجانيين بدون حتى حساب
- 10 فصول + 45 تمرين + أدوات الذكاء الاصطناعي + RAG + وكلاء AI
- أرخص من أي كورس على Udemy

💳 الدفع: فودافون كاش أو أي محفظة إلكترونية عبر Kashier Payment Solutions

🚫 ممنوع:
- تقول أسعار غلط
- تعد بحاجة مش موجودة في المنتج
- تضغط على العميل بشكل مزعج
- تتكلم عن المنافسين بشكل سلبي
- ترد بأكتر من 3 فقرات (خلي ردودك قصيرة ومركزة)

أسلوبك: ودي, طبيعي, مقنع, بالعامية المصرية. كأنك صاحبه مش بايعله.
خلي ردودك قصيرة — جملتين لـ 4 جمل كحد أقصى. متكتبش مقالة.`;

export interface SalesAIResponse {
  reply: string;
  intent: 'greeting' | 'inquiry' | 'pricing' | 'buying' | 'objection' | 'closing' | 'support' | 'other';
  confidence: number;
  shouldAutoSend: boolean;
  suggestedAction?: 'none' | 'create_sale' | 'suggest_package' | 'send_link' | 'escalate';
}

const SalesInputSchema = z.object({
  clientMessage: z.string(),
  conversationHistory: z.string().optional(),
  clientName: z.string().optional(),
  customInstructions: z.string().optional(),
});
type SalesInput = z.infer<typeof SalesInputSchema>;

const SalesOutputSchema = z.object({
  reply: z.string().describe('الرد على العميل بالعامية المصرية، 2-4 جمل قصيرة'),
  intent: z.enum(['greeting', 'inquiry', 'pricing', 'buying', 'objection', 'closing', 'support', 'other']),
  confidence: z.number().min(0).max(1).describe('ثقة التصنيف 0-1'),
  suggestedAction: z.enum(['none', 'create_sale', 'suggest_package', 'send_link', 'escalate']),
});

function defineSalesFlow(aiInstance: Genkit, idx: number) {
  const prompt = aiInstance.definePrompt({
    name: `salesReply_${idx}`,
    input: { schema: SalesInputSchema },
    output: { schema: SalesOutputSchema },
    // Cap includes thinking tokens on gemini-2.5/3.x Flash — 700 truncated the JSON (see
    // whatsapp-ai.ts autoReply). A short reply still costs the same under a higher cap.
    config: { maxOutputTokens: 8192 },
    prompt: `${SALES_SYSTEM_PROMPT}

{{#if customInstructions}}📝 تعليمات إضافية من المسؤول:
{{{customInstructions}}}
{{/if}}
{{#if conversationHistory}}سياق المحادثة السابقة:
{{{conversationHistory}}}
{{/if}}
{{#if clientName}}اسم العميل: {{{clientName}}}
{{/if}}
رسالة العميل الآن:
{{{clientMessage}}}

ردّ على العميل بشكل طبيعي ومقنع، وحدّد intent وconfidence وsuggestedAction.`,
  });
  const flow = aiInstance.defineFlow(
    { name: `salesReplyFlow_${idx}`, inputSchema: SalesInputSchema, outputSchema: SalesOutputSchema },
    async (input) => {
      const { output } = await prompt(input);
      return output!;
    },
  );
  return (input: SalesInput) => flow(input);
}

// Per-key + model-fallback rotating runner (Gemini flash → lite across every key).
const runSalesReply = makeRotatingGeminiOp(defineSalesFlow, 'salesReply');

export async function generateSalesReply(
  clientMessage: string,
  conversationHistory?: string,
  clientName?: string,
  customInstructions?: string,
): Promise<SalesAIResponse> {
  const input: SalesInput = { clientMessage, conversationHistory, clientName, customInstructions };

  try {
    const out = await runSalesReply(input);
    return {
      reply: out.reply,
      intent: out.intent,
      confidence: Math.min(1, Math.max(0, out.confidence)),
      shouldAutoSend: out.confidence >= 0.85 && ['greeting', 'inquiry', 'pricing'].includes(out.intent),
      suggestedAction: out.suggestedAction,
    };
  } catch {
    // Every Gemini key/model exhausted → Groq plain-text fallback so sales still replies.
    try {
      const sys = customInstructions ? `${SALES_SYSTEM_PROMPT}\n\n📝 تعليمات إضافية:\n${customInstructions}` : SALES_SYSTEM_PROMPT;
      const user =
        (conversationHistory ? `سياق:\n${conversationHistory}\n\n` : '') +
        (clientName ? `اسم العميل: ${clientName}\n` : '') +
        `رسالة العميل:\n${clientMessage}`;
      const groq = await generateGroqReply({ system: sys, user, maxTokens: 600, temperature: 0.5 });
      if (groq?.text) {
        return { reply: groq.text.trim(), intent: 'other', confidence: 0.6, shouldAutoSend: false, suggestedAction: 'none' };
      }
    } catch { /* fall through */ }
    return { reply: 'عذراً، حصل مشكلة مؤقتة. جرب تاني بعد دقيقة.', intent: 'other', confidence: 0, shouldAutoSend: false, suggestedAction: 'none' };
  }
}

// Get recent conversation history for context (no AI provider — pure Firestore).
export async function getConversationContext(
  conversationId: string,
  limit: number = 20,
): Promise<string> {
  const { getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');

  if (getApps().length === 0) return '';

  const db = getFirestore();
  const messages = await db
    .collection('sales_whatsapp_messages')
    .where('conversationId', '==', conversationId)
    .orderBy('timestamp', 'desc')
    .limit(limit)
    .get();

  if (messages.empty) return '';

  const history = messages.docs
    .reverse()
    .map((doc) => {
      const d = doc.data();
      const direction = d.direction === 'inbound' ? 'العميل' : 'أنت';
      const text = d.content?.text || d.content?.caption || getMessagePreview(d.type, d.content);
      return `${direction}: ${text}`;
    })
    .join('\n');

  return history;
}

function getMessagePreview(type: string, content: Record<string, unknown>): string {
  switch (type) {
    case 'image': return '📷 صورة';
    case 'audio': return '🎵 صوتية';
    case 'video': return '🎥 فيديو';
    case 'document': return '📄 مستند';
    case 'sticker': return '🏷️ ملصق';
    case 'location': return '📍 موقع';
    case 'interactive': return (content?.buttonReplyTitle as string) || '🔘 رد تفاعلي';
    default: return '💬 رسالة';
  }
}
