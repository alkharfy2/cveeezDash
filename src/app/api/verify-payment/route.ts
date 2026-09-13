import { NextRequest, NextResponse } from 'next/server';
import Groq from 'groq-sdk';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { FALLBACK_GEMINI_MODEL } from '@/ai/genkit';
import { requireOperator } from '@/lib/api-auth';

/**
 * Vision model for reading a payment receipt. See payment-analyzer.ts — the
 * same reasoning, and the same reason not to pin it: a dead model here stops
 * payments being verified.
 */
const GEMINI_VISION_MODEL = FALLBACK_GEMINI_MODEL.replace(/^googleai\//, '');

export const runtime = 'nodejs';
export const maxDuration = 60;

interface PaymentVerificationResult {
  success: boolean;
  extractedAmount: number | null;
  currency: string;
  confidence: 'high' | 'medium' | 'low';
  paymentMethod?: string;
  transactionId?: string;
  senderName?: string;
  receiverName?: string;
  date?: string;
  rawText?: string;
  error?: string;
}

const PROMPT = `أنت خبير في تحليل إيصالات الدفع وسكرين شوت التحويلات البنكية والمحافظ الإلكترونية.

قم بتحليل هذه الصورة واستخرج المعلومات التالية:

1. **المبلغ المالي**: استخرج المبلغ الرئيسي للتحويل/الدفع (الأرقام فقط بدون العملة)
2. **العملة**: (EGP, USD, SAR, إلخ) - إذا لم تظهر، افترض EGP
3. **طريقة الدفع**: (InstaPay, Vodafone Cash, تحويل بنكي, فوري، إلخ)
4. **رقم العملية/المرجع**: إن وجد
5. **اسم المرسل**: إن وجد
6. **اسم المستلم**: إن وجد
7. **التاريخ**: إن وجد

أجب بصيغة JSON فقط (بدون markdown code blocks):
{
  "amount": رقم المبلغ (number فقط، مثال: 500),
  "currency": "EGP",
  "paymentMethod": "اسم طريقة الدفع",
  "transactionId": "رقم العملية أو null",
  "senderName": "اسم المرسل أو null",
  "receiverName": "اسم المستلم أو null",
  "date": "التاريخ أو null",
  "confidence": "high" أو "medium" أو "low",
  "rawText": "النص الكامل المستخرج من الصورة"
}

ملاحظات مهمة:
- إذا ظهر أكثر من مبلغ، اختر المبلغ الرئيسي للتحويل (عادة الأكبر أو المميز)
- تجاهل الرسوم والعمولات، ركز على مبلغ التحويل
- إذا لم تستطع تحديد المبلغ بثقة، اضبط confidence على "low"
- أرجع amount بقيمة null إذا لم تجد أي مبلغ`;

/**
 * استخدام Groq Vision API لتحليل الصورة
 */
async function analyzeWithGroq(imageUrl: string): Promise<string> {
  const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY,
  });

  const completion = await groq.chat.completions.create({
    model: "meta-llama/llama-4-scout-17b-16e-instruct",
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: PROMPT
          },
          {
            type: "image_url",
            image_url: {
              url: imageUrl
            }
          }
        ]
      }
    ],
    temperature: 0.1,
    max_completion_tokens: 1024,
  });

  return completion.choices[0]?.message?.content || '';
}

/**
 * استخدام Gemini API كـ fallback
 */
async function analyzeWithGemini(imageUrl: string): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY not configured');
  }

  // استخراج base64 من الـ data URL
  const base64Match = imageUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!base64Match) {
    throw new Error('Invalid image format for Gemini');
  }

  const mimeType = base64Match[1];
  const base64Data = base64Match[2];

  const response = await fetch(
    // gemini-2.0-flash free-tier limit is 0 (always 429); 2.5-flash-lite works + supports vision.
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_VISION_MODEL}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: PROMPT },
              {
                inline_data: {
                  mime_type: mimeType,
                  data: base64Data,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
        },
      }),
    }
  );

  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(`Gemini API error: ${JSON.stringify(errorData)}`);
  }

  const data = await response.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

/**
 * API endpoint لاستخراج المبلغ من سكرين شوت الدفع
 */
export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 10, windowMs: 60_000 });
  if (limited) return limited;

  // Receipt OCR burns Groq/Gemini credits and payment verification is an operator job.
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  try {
    const body = await request.json();
    const { imageUrl, imageBase64, mimeType = 'image/jpeg' } = body;

    if (!imageUrl && !imageBase64) {
      return NextResponse.json(
        { error: 'يجب توفير رابط الصورة أو الصورة بصيغة base64' },
        { status: 400 }
      );
    }

    let mediaUrl = imageUrl;
    
    // إذا كان لدينا base64، نستخدمه مباشرة
    if (imageBase64) {
      mediaUrl = `data:${mimeType};base64,${imageBase64}`;
    } else if (imageUrl && !imageUrl.startsWith('data:')) {
      // التحقق من أن الرابط آمن (SSRF protection)
      try {
        const parsedUrl = new URL(imageUrl);
        const blockedHostnames = ['localhost', '127.0.0.1', '0.0.0.0', '169.254.169.254', 'metadata.google.internal'];
        if (
          blockedHostnames.includes(parsedUrl.hostname) ||
          parsedUrl.hostname.endsWith('.internal') ||
          parsedUrl.hostname.startsWith('10.') ||
          parsedUrl.hostname.startsWith('192.168.') ||
          parsedUrl.hostname.startsWith('172.') ||
          !['https:', 'http:'].includes(parsedUrl.protocol)
        ) {
          return NextResponse.json(
            { error: 'رابط الصورة غير مسموح به' },
            { status: 400 }
          );
        }
      } catch {
        return NextResponse.json(
          { error: 'رابط الصورة غير صالح' },
          { status: 400 }
        );
      }
      // إذا كان رابط URL، نحاول تحويله إلى base64
      try {
        const response = await fetch(imageUrl);
        const arrayBuffer = await response.arrayBuffer();
        const base64 = Buffer.from(arrayBuffer).toString('base64');
        const contentType = response.headers.get('content-type') || 'image/jpeg';
        mediaUrl = `data:${contentType};base64,${base64}`;
      } catch (fetchError) {
        console.error('Error fetching image:', fetchError);
        return NextResponse.json(
          { error: 'فشل في تحميل الصورة من الرابط' },
          { status: 400 }
        );
      }
    }

    let responseText = '';
    let usedProvider = 'groq';

    // محاولة استخدام Groq أولاً
    try {
      responseText = await analyzeWithGroq(mediaUrl);
    } catch (groqError: any) {
      
      // إذا فشل Groq، نحاول Gemini
      try {
        responseText = await analyzeWithGemini(mediaUrl);
        usedProvider = 'gemini';
      } catch (geminiError: any) {
        throw new Error(`Both AI providers failed. Groq: ${groqError.message}, Gemini: ${geminiError.message}`);
      }
    }

    // محاولة استخراج JSON من الرد
    let parsedResult;
    try {
      // إزالة أي markdown code blocks إن وجدت
      const jsonMatch = responseText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        parsedResult = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('No JSON found in response');
      }
    } catch (parseError) {
      // محاولة استخراج المبلغ من النص العادي
      const amountMatch = responseText.match(/(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)/);
      if (amountMatch) {
        parsedResult = {
          amount: parseFloat(amountMatch[1].replace(/,/g, '')),
          currency: 'EGP',
          confidence: 'low',
          rawText: responseText,
        };
      } else {
        return NextResponse.json<PaymentVerificationResult>({
          success: false,
          extractedAmount: null,
          currency: 'EGP',
          confidence: 'low',
          rawText: responseText,
          error: 'لم يتم العثور على مبلغ في الصورة',
        });
      }
    }

    const verificationResult: PaymentVerificationResult = {
      success: parsedResult.amount !== null,
      extractedAmount: parsedResult.amount ? parseFloat(parsedResult.amount) : null,
      currency: parsedResult.currency || 'EGP',
      confidence: parsedResult.confidence || 'medium',
      paymentMethod: parsedResult.paymentMethod || undefined,
      transactionId: parsedResult.transactionId || undefined,
      senderName: parsedResult.senderName || undefined,
      receiverName: parsedResult.receiverName || undefined,
      date: parsedResult.date || undefined,
      rawText: parsedResult.rawText || undefined,
    };

    return NextResponse.json(verificationResult);
  } catch (error: any) {
    console.error('Payment verification error:', error);
    return NextResponse.json(
      { 
        success: false,
        error: error.message || 'حدث خطأ أثناء تحليل الصورة',
        extractedAmount: null,
        currency: 'EGP',
        confidence: 'low',
      },
      { status: 500 }
    );
  }
}
