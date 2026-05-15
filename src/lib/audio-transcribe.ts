import { GoogleGenerativeAI, type GenerativeModel } from '@google/generative-ai';

let cachedModel: GenerativeModel | null = null;

function getModel(): GenerativeModel | null {
  if (cachedModel) return cachedModel;
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.NEXT_PUBLIC_GEMINI_API_KEY;
  if (!apiKey) return null;
  const genAI = new GoogleGenerativeAI(apiKey);
  cachedModel = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
  return cachedModel;
}

/**
 * Transcribe an audio file (Arabic/English) to text using Gemini.
 * Used for WhatsApp voice notes so AI can understand and reply.
 */
export async function transcribeAudio(audioUrl: string, mimeType: string = 'audio/ogg'): Promise<string | null> {
  const model = getModel();
  if (!model) {
    console.warn('[transcribe] no Gemini API key configured');
    return null;
  }

  try {
    // Download the audio
    const response = await fetch(audioUrl);
    if (!response.ok) {
      console.warn('[transcribe] failed to fetch audio', response.status);
      return null;
    }
    const arrayBuffer = await response.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString('base64');

    const result = await model.generateContent([
      {
        inlineData: { data: base64, mimeType },
      },
      {
        text: `هذا ملف صوتي من رسالة واتساب. اكتب نص ما يقوله المتحدث بالضبط (transcription) باللغة الأصلية (عادة عربي عامي مصري).
- لو الكلام عربي → اكتب بالعربي
- لو الكلام إنجليزي → اكتب بالإنجليزي
- اكتب النص فقط، بدون أي تعليقات أو تنسيقات`,
      },
    ]);

    const text = result.response.text().trim();
    if (!text) return null;
    return text;
  } catch (err) {
    console.warn('[transcribe] failed', err);
    return null;
  }
}
