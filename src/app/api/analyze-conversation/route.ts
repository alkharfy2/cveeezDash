import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { PRIMARY_GEMINI_MODEL } from '@/ai/genkit';
import { getGeminiKey } from '@/lib/gemini-keys';
import { requireStaff } from '@/lib/api-auth';

export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 10, windowMs: 60_000 });
  if (limited) return limited;

  // This route was UNAUTHENTICATED: an IP rate limit was the only thing between
  // the open internet and a Gemini call on our key pool. 10 requests/minute per
  // IP is not a defence — it is a rate card, and this project has already had a
  // Gemini key run dry. Anyone could also feed it arbitrary text and read the
  // model's answer, which makes it a free proxy to our paid quota.
  //
  // Its single caller is the moderator-facing AIConversationDialog, which is
  // behind the dashboard login anyway, so requiring staff costs nothing.
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;

  try {
    const { conversation } = await request.json();

    if (!conversation || typeof conversation !== 'string') {
      return NextResponse.json(
        { error: 'المحادثة مطلوبة' },
        { status: 400 }
      );
    }

    // Rotate across the key pool to spread rate limits. The MODEL comes from
    // the shared default: Google 404s the 2.5 line for recently-created keys
    // and retires it for everyone on 2026-10-16, so pinning one here dates it.
    const genAI = new GoogleGenerativeAI(getGeminiKey());
    const model = genAI.getGenerativeModel({
      model: PRIMARY_GEMINI_MODEL.replace(/^googleai\//, ''),
      generationConfig: {
        temperature: 0.7,
        topP: 0.8,
        topK: 40,
      }
    });

    const prompt = `أنت مساعد ذكي متخصص في تحليل المحادثات بين مقدمي خدمات السير الذاتية (CV) والعملاء. قم بتحليل المحادثة التالية واستخراج البيانات المهمة لنظام إدارة المهام.

المحادثة:
${conversation}

قم باستخراج البيانات التالية من المحادثة وإرجاعها بصيغة JSON فقط بدون أي نص إضافي:

{
  "clientName": "اسم العميل الكامل",
  "clientPhone": "رقم الهاتف الأساسي",
  "clientEmail": "البريد الإلكتروني الأساسي",
  "clientJobTitle": "المسمى الوظيفي الحالي",
  "clientWhatsapp": "رقم واتساب إذا كان مختلف عن الموبايل",
  "clientAddress": "العنوان الكامل",
  "clientEducation": "ملخص التعليم (الدرجة + الجامعة + السنة)",
  "clientSkills": "قائمة المهارات التقنية واللغوية (نص واحد مفصول بفواصل)",
  "clientExperience": "ملخص الخبرات العملية",
  "services": [
    {
      "type": "نوع الخدمة المطلوبة (مثل: سيرة ذاتية ATS، تحسين بروفايل لينكدإن، إلخ)",
      "description": "تفاصيل الخدمة",
      "language": "لغة الخدمة (عربي/إنجليزي/ثنائي)",
      "deliveryTime": "وقت التسليم المتوقع"
    }
  ],
  "financialTotal": المبلغ الإجمالي المتفق عليه (رقم فقط - استخرجه من سياق المحادثة),
  "financialCurrency": "العملة (EGP, USD, SAR, AED)",
  "dueDate": "تاريخ التسليم المتوقع بصيغة YYYY-MM-DD",
  "notes": "أي ملاحظات إضافية مهمة مثل: المراجع، الشهادات، الروابط المهنية (LinkedIn/GitHub/Portfolio)، التطوع، الجوائز، التفضيلات الوظيفية، معلومات السفر والرخص، وأي تفاصيل أخرى مذكورة"
}

ملاحظات مهمة:
- إذا لم تجد بيانات معينة، ضع null
- استخرج جميع الخدمات المطلوبة من المحادثة
- اجمع كل التفاصيل الإضافية المهمة في "notes" بشكل منظم
- إذا لم يكن هناك مبلغ محدد في المحادثة، ضع null في financialTotal
- تأكد من صحة التواريخ والأرقام
- إرجع JSON فقط بدون أي نص توضيحي أو تنسيق markdown

أرجع JSON فقط:`;

    // Primary: Gemini. On failure (503 overload, quota, etc.) fall through to
    // the OpenCode Zen waterfall so a transient Gemini blip doesn't kill the
    // extraction — same helper the WhatsApp bot uses.
    let text: string | null = null;
    let provider = 'gemini';
    try {
      const result = await model.generateContent(prompt);
      text = (await result.response).text();
    } catch (gemErr) {
      console.warn('[analyze-conversation] Gemini failed; trying Groq → Zen fallbacks:', gemErr instanceof Error ? gemErr.message : gemErr);
      const { generateGroqReply, generateZenReply } = await import('@/lib/ai-fallback');
      const extractSystem = 'You extract structured data from a conversation and output ONLY valid JSON — no markdown fences, no commentary.';
      // Groq first (reliable + generous limits); JSON mode guarantees parseable output.
      const groq = await generateGroqReply({ system: extractSystem, user: prompt, maxTokens: 2000, temperature: 0.2, json: true });
      if (groq?.text) { text = groq.text; provider = `groq:${groq.model}`; }
      else {
        const zen = await generateZenReply({ system: extractSystem, user: prompt, maxTokens: 2000, temperature: 0.3 });
        if (zen?.text) { text = zen.text; provider = `zen:${zen.model}`; }
      }
    }

    if (!text) {
      return NextResponse.json(
        { error: 'تعذّر تحليل المحادثة حاليًا — كل محركات الذكاء الاصطناعي مشغولة. حاول بعد لحظات.' },
        { status: 503 }
      );
    }

    // تنظيف النص من markdown code blocks
    text = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();

    try {
      let parsedData;
      try {
        parsedData = JSON.parse(text);
      } catch {
        // Some fallback models wrap JSON in prose — grab the first {...} block.
        const s = text.indexOf('{');
        const e = text.lastIndexOf('}');
        if (s < 0 || e <= s) throw new Error('no JSON object in AI output');
        parsedData = JSON.parse(text.slice(s, e + 1));
      }

      // التحقق من صحة البيانات
      const validatedData = {
        clientName: parsedData.clientName || null,
        clientPhone: parsedData.clientPhone || null,
        clientEmail: parsedData.clientEmail || null,
        clientJobTitle: parsedData.clientJobTitle || null,
        clientWhatsapp: parsedData.clientWhatsapp || null,
        clientAddress: parsedData.clientAddress || null,
        clientEducation: parsedData.clientEducation || null,
        clientSkills: parsedData.clientSkills || null,
        clientExperience: parsedData.clientExperience || null,
        services: Array.isArray(parsedData.services) ? parsedData.services : [],
        financialTotal: parsedData.financialTotal ? Number(parsedData.financialTotal) : null,
        financialCurrency: parsedData.financialCurrency || 'EGP',
        dueDate: parsedData.dueDate || null,
        notes: parsedData.notes || null,
      };

      return NextResponse.json({
        success: true,
        data: validatedData,
        provider,
      });
    } catch (parseError) {
      console.error('JSON Parse Error:', parseError);
      console.error('Raw text:', text);

      return NextResponse.json(
        {
          error: 'فشل في تحليل الرد من AI',
          rawText: text
        },
        { status: 500 }
      );
    }
  } catch (error: any) {
    console.error('AI Analysis Error:', error);

    return NextResponse.json(
      { error: error.message || 'حدث خطأ أثناء تحليل المحادثة' },
      { status: 500 }
    );
  }
}
