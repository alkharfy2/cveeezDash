import type { SanadTranscriber } from '../types';
import { isTestEndpoint, postJson, type ProviderOptions } from './http';

interface WhisperResponse {
  text?: string;
  duration?: number;
  segments?: { end?: number }[];
}

const EXTENSIONS: Record<string, string> = {
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav',
  'audio/x-wav': 'wav', 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/webm': 'webm',
};

export function groqWhisperTranscriber({ apiKey, model = 'whisper-large-v3', baseUrl = 'https://api.groq.com', timeoutMs }: ProviderOptions): SanadTranscriber {
  const testOnly = isTestEndpoint(baseUrl, 'https://api.groq.com');
  return {
    id: 'groq-whisper', model, trainsOnInputs: false, testOnly,
    async transcribe(req) {
      if (req.bytes.byteLength > 25 * 1024 * 1024) throw new Error('Sanad audio exceeds 25 MB');
      const form = new FormData();
      const mime = req.mimeType.split(';')[0].trim().toLowerCase();
      form.append('file', new Blob([new Uint8Array(req.bytes)], { type: req.mimeType }), `audio.${EXTENSIONS[mime] ?? 'webm'}`);
      form.append('model', model);
      form.append('temperature', '0');
      form.append('response_format', 'verbose_json');
      const answer = await postJson<WhisperResponse>(`${baseUrl.replace(/\/$/, '')}/openai/v1/audio/transcriptions`, {
        headers: { Authorization: `Bearer ${apiKey}` }, body: form,
      }, timeoutMs);
      if (!answer.text?.trim()) return null;
      const duration = typeof answer.duration === 'number' && Number.isFinite(answer.duration)
        ? answer.duration : answer.segments?.[answer.segments.length - 1]?.end;
      return { text: answer.text, durationSeconds: typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? duration : null };
    },
  };
}
