// Claude AI Service for PromptMaster Sales
// Uses Anthropic Claude Haiku 4.5 for smart sales responses

import Anthropic from '@anthropic-ai/sdk';

const getClient = () => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY not configured');
  return new Anthropic({ apiKey });
};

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
- 10 فصول + 45 تمرين + ChatGPT + Claude + Midjourney + RAG + وكلاء AI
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

export async function generateSalesReply(
  clientMessage: string,
  conversationHistory?: string,
  clientName?: string,
  customInstructions?: string
): Promise<SalesAIResponse> {
  const client = getClient();

  let systemPrompt = SALES_SYSTEM_PROMPT;
  if (customInstructions) {
    systemPrompt += `\n\n📝 تعليمات إضافية من المسؤول:\n${customInstructions}`;
  }

  const userMessage = buildUserMessage(clientMessage, conversationHistory, clientName);

  const response = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 500,
    system: systemPrompt,
    messages: [
      { role: 'user', content: userMessage },
    ],
  });

  const textContent = response.content.find(c => c.type === 'text');
  const rawReply = textContent?.text || 'عذراً، حصل مشكلة. جرب تاني.';

  // Parse structured response
  return parseAIResponse(rawReply);
}

function buildUserMessage(
  clientMessage: string,
  conversationHistory?: string,
  clientName?: string
): string {
  let msg = '';

  if (conversationHistory) {
    msg += `سياق المحادثة السابقة:\n${conversationHistory}\n\n`;
  }

  if (clientName) {
    msg += `اسم العميل: ${clientName}\n`;
  }

  msg += `رسالة العميل الآن:\n${clientMessage}\n\n`;
  msg += `رد على العميل بشكل طبيعي ومقنع. بعد الرد، في سطر جديد اكتب:
[INTENT: greeting|inquiry|pricing|buying|objection|closing|support|other]
[CONFIDENCE: 0.0-1.0]
[ACTION: none|create_sale|suggest_package|send_link|escalate]`;

  return msg;
}

function parseAIResponse(rawReply: string): SalesAIResponse {
  // Extract metadata from response
  const intentMatch = rawReply.match(/\[INTENT:\s*([\w]+)\]/i);
  const confidenceMatch = rawReply.match(/\[CONFIDENCE:\s*([\d.]+)\]/i);
  const actionMatch = rawReply.match(/\[ACTION:\s*([\w]+)\]/i);

  // Clean reply — remove metadata lines
  const reply = rawReply
    .replace(/\[INTENT:.*?\]/gi, '')
    .replace(/\[CONFIDENCE:.*?\]/gi, '')
    .replace(/\[ACTION:.*?\]/gi, '')
    .trim();

  const intent = (intentMatch?.[1] || 'other') as SalesAIResponse['intent'];
  const confidence = confidenceMatch ? parseFloat(confidenceMatch[1]) : 0.7;
  const suggestedAction = (actionMatch?.[1] || 'none') as SalesAIResponse['suggestedAction'];

  return {
    reply,
    intent,
    confidence: Math.min(1, Math.max(0, confidence)),
    shouldAutoSend: confidence >= 0.85 && ['greeting', 'inquiry', 'pricing'].includes(intent),
    suggestedAction,
  };
}

// Get recent conversation history for context
export async function getConversationContext(
  conversationId: string,
  limit: number = 20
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
    .map(doc => {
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
