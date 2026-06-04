import { GoogleGenerativeAI, type GenerativeModel } from '@google/generative-ai';
import Groq, { toFile } from 'groq-sdk';

let cachedModel: GenerativeModel | null = null;

function getModel(): GenerativeModel | null {
  if (cachedModel) return cachedModel;
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.NEXT_PUBLIC_GEMINI_API_KEY;
  if (!apiKey) return null;
  const genAI = new GoogleGenerativeAI(apiKey);
  cachedModel = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
  return cachedModel;
}

const TRANSCRIBE_PROMPT = `هذا ملف صوتي من رسالة واتساب. اكتب نص ما يقوله المتحدث بالضبط (transcription) باللغة الأصلية (عادة عربي عامي مصري).
- لو الكلام عربي → اكتب بالعربي
- لو الكلام إنجليزي → اكتب بالإنجليزي
- اكتب النص فقط، بدون أي تعليقات أو تنسيقات`;

/** Gemini multimodal transcription (primary). Returns trimmed text or null. */
async function transcribeWithGemini(arrayBuffer: ArrayBuffer, mimeType: string): Promise<string | null> {
  const model = getModel();
  if (!model) return null;
  const base64 = Buffer.from(arrayBuffer).toString('base64');
  const result = await model.generateContent([
    { inlineData: { data: base64, mimeType } },
    { text: TRANSCRIBE_PROMPT },
  ]);
  const text = result.response.text().trim();
  return text || null;
}

/** Groq Whisper transcription (fallback). Returns trimmed text or null. */
async function transcribeWithGroq(arrayBuffer: ArrayBuffer, mimeType: string): Promise<string | null> {
  // .trim() defends against a trailing newline/space in the stored env var, which would
  // otherwise corrupt the Authorization header and 401 every request.
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) return null;
  try {
    const groq = new Groq({ apiKey });
    const ext = mimeType.includes('mp3') ? 'mp3'
      : mimeType.includes('wav') ? 'wav'
      : (mimeType.includes('m4a') || mimeType.includes('mp4')) ? 'm4a'
      : mimeType.includes('webm') ? 'webm'
      : 'ogg';
    const file = await toFile(Buffer.from(arrayBuffer), `audio.${ext}`, { type: mimeType });
    const res = await groq.audio.transcriptions.create({
      file,
      model: 'whisper-large-v3', // auto-detects Arabic/English
      temperature: 0,
    });
    const text = (res.text || '').trim();
    return text || null;
  } catch (err) {
    console.warn('[transcribe] Groq Whisper failed', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Transcribe an audio file (Arabic/English) to text.
 * Primary: Groq Whisper-large-v3 — purpose-built for transcription and far more accurate on
 * WhatsApp's OGG/Opus Egyptian-Arabic voice notes than multimodal Gemini, which frequently
 * returns garbled phonetic fragments on Opus (and since that garbage is non-empty text, the
 * old Gemini-first order accepted it and never reached Whisper). Fallback: Gemini, so a Groq
 * outage/quota doesn't leave voice notes unreadable. Returns null only if both fail.
 */
export async function transcribeAudio(audioUrl: string, mimeType: string = 'audio/ogg'): Promise<string | null> {
  // Download the audio once, then try each engine on the same bytes.
  let arrayBuffer: ArrayBuffer;
  try {
    const response = await fetch(audioUrl);
    if (!response.ok) {
      console.warn('[transcribe] failed to fetch audio', response.status);
      return null;
    }
    arrayBuffer = await response.arrayBuffer();
  } catch (err) {
    console.warn('[transcribe] failed to download audio', err instanceof Error ? err.message : err);
    return null;
  }

  // Primary: Groq Whisper-large-v3 (best for Opus + Egyptian Arabic).
  const whisperText = await transcribeWithGroq(arrayBuffer, mimeType);
  if (whisperText) return whisperText;

  // Fallback: Gemini multimodal.
  try {
    const text = await transcribeWithGemini(arrayBuffer, mimeType);
    if (text) return text;
  } catch (err) {
    console.warn('[transcribe] Gemini fallback failed', err instanceof Error ? err.message : err);
  }

  return null;
}
