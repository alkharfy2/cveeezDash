/**
 * Voice Replies via ElevenLabs.
 * Generates natural Arabic voice for AI replies — only when client sent voice first.
 */

const VOICE_ID_ARABIC = 'pNInz6obpgDQGcFmaJgB'; // ElevenLabs default; override via env
const TTS_MODEL = 'eleven_multilingual_v2';

interface VoiceReplyResult {
  audioBuffer: Buffer;
  mimeType: 'audio/mpeg';
}

/**
 * Generate audio from Arabic text using ElevenLabs.
 * Returns null if ElevenLabs not configured or generation fails.
 */
export async function generateVoiceReply(text: string): Promise<VoiceReplyResult | null> {
  const apiKey = (process.env.ELEVENLABS_API_KEY || '').trim();
  if (!apiKey || !text) return null;

  // Strip the text disclosure since voice can't render markdown anyway
  const cleanText = text
    .replace(/[*_~`]/g, '') // markdown
    .replace(/[\u{1F300}-\u{1FAFF}]/gu, '') // emojis (TTS reads them awkwardly in Arabic)
    .trim();
  if (cleanText.length < 5 || cleanText.length > 500) return null; // too short or too long

  const voiceId = process.env.ELEVENLABS_VOICE_ID || VOICE_ID_ARABIC;

  try {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'xi-api-key': apiKey,
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text: cleanText,
        model_id: TTS_MODEL,
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.75,
          style: 0.3,
          use_speaker_boost: true,
        },
      }),
    });

    if (!res.ok) {
      const err = await res.text().catch(() => '');
      console.warn('[voice-reply] ElevenLabs error:', res.status, err.slice(0, 200));
      return null;
    }

    const audioBuffer = Buffer.from(await res.arrayBuffer());
    if (audioBuffer.length < 1000) return null; // probably an error response

    return { audioBuffer, mimeType: 'audio/mpeg' };
  } catch (err) {
    console.warn('[voice-reply] generation failed:', err);
    return null;
  }
}

/**
 * Decide whether to send a voice reply based on a richer set of signals.
 *
 * Trigger voice when ANY of:
 *   - Client just sent a voice note (mirroring behavior — strongest signal)
 *   - Conversation stage is `greeting` and reply is short (warm welcome)
 *   - Conversation stage is `closing` and reply is short (personal closing)
 * Skip voice when:
 *   - VOICE_REPLIES_ENABLED env is not "true"
 *   - Reply is too long (cost + UX) or empty
 *   - Conversation stage is `support` or `complaint` (text is safer for refunds)
 */
export interface VoiceTriggerContext {
  lastInboundType?: string;
  conversationStage?: string;
  emotionalTone?: string;
  replyLength?: number;
}

export function shouldSendVoiceReply(
  lastInboundTypeOrCtx: string | undefined | VoiceTriggerContext,
  ctx?: VoiceTriggerContext
): boolean {
  if ((process.env.VOICE_REPLIES_ENABLED || '').trim() !== 'true') return false;

  // Backwards-compat: when called with just a string, behave like the old API.
  const context: VoiceTriggerContext =
    typeof lastInboundTypeOrCtx === 'object'
      ? lastInboundTypeOrCtx
      : { ...ctx, lastInboundType: lastInboundTypeOrCtx };

  // Skip very short / very long replies — voice doesn't add value.
  if (typeof context.replyLength === 'number') {
    if (context.replyLength < 15 || context.replyLength > 350) return false;
  }

  // Never voice for complaints/support — text is safer for refund/issue language.
  if (context.conversationStage === 'support' || context.emotionalTone === 'frustrated') {
    return false;
  }

  // Strongest signal: mirror the client's voice note.
  if (context.lastInboundType === 'audio') return true;

  // High-leverage moments where a warm voice lifts conversion.
  if (context.conversationStage === 'greeting') return true;
  if (context.conversationStage === 'closing' && context.emotionalTone === 'ready_to_buy') {
    return true;
  }

  return false;
}
