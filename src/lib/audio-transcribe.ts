import { GoogleGenerativeAI, type GenerativeModel } from '@google/generative-ai';
import Groq, { toFile } from 'groq-sdk';
import { getGeminiKey, getGeminiKeys } from '@/lib/gemini-keys';
import { PRIMARY_GEMINI_MODEL } from '@/ai/genkit';

function getModel(): GenerativeModel | null {
  const apiKey = getGeminiKey(); // rotate across the key pool
  if (!apiKey) return null;
  // The shared default, not a pin. Google already 404s the 2.5 line for keys
  // created recently, and retires it for everyone on 2026-10-16, so a
  // hardcoded model here is a dated bomb under a live customer feature.
  const model = PRIMARY_GEMINI_MODEL.replace(/^googleai\//, '');
  return new GoogleGenerativeAI(apiKey).getGenerativeModel({ model });
}

const AUDIO_FETCH_TIMEOUT_MS = 25_000;
const AUDIO_MAX_BYTES = 25 * 1024 * 1024; // Groq's own upload ceiling

/** True when at least one transcription engine has credentials — lets callers tell "the service
 *  isn't configured" apart from "the engines ran and returned nothing". */
export function isTranscribeConfigured(): boolean {
  return Boolean(process.env.GROQ_API_KEY?.trim()) || getGeminiKeys().length > 0;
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
  // Download the audio once, then try each engine on the same bytes. Bounded on BOTH axes: this
  // used to be a bare fetch() with no deadline and no ceiling, which meant one slow or enormous
  // file could pin a serverless instance until it was killed. 25MB is also Groq's own upload cap,
  // so anything past it (a forwarded music file, say) can't be transcribed regardless.
  let arrayBuffer: ArrayBuffer;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), AUDIO_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(audioUrl, { signal: ctrl.signal });
    if (!response.ok) {
      console.warn('[transcribe] failed to fetch audio', response.status);
      return null;
    }
    const declared = Number(response.headers.get('content-length') || '0');
    if (declared && declared > AUDIO_MAX_BYTES) {
      console.warn(`[transcribe] audio too large (${declared}B) — skipping`);
      return null;
    }
    arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength > AUDIO_MAX_BYTES) {
      console.warn(`[transcribe] audio too large (${arrayBuffer.byteLength}B) — skipping`);
      return null;
    }
  } catch (err) {
    console.warn('[transcribe] failed to download audio', err instanceof Error ? err.message : err);
    return null;
  } finally {
    clearTimeout(timer);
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
