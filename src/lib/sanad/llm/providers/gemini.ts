import { GEMINI_THINKING_BUDGET, type SanadLlmProvider } from '../types';
import { structuredJsonSchema } from '../schema';
import { isTestEndpoint, postJson, requiredMaxTokens, type ProviderOptions } from './http';

export { GEMINI_THINKING_BUDGET };

interface GeminiResponse {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
  usageMetadata?: { promptTokenCount: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

export function geminiPaidProvider({ apiKey, model, baseUrl = 'https://generativelanguage.googleapis.com', paidConfirmed, timeoutMs }: ProviderOptions & { model: string; paidConfirmed: boolean }): SanadLlmProvider {
  const testOnly = isTestEndpoint(baseUrl, 'https://generativelanguage.googleapis.com');
  return {
    id: 'gemini-paid', model, trainsOnInputs: !paidConfirmed, testOnly,
    async structured(req) {
      const body = {
        systemInstruction: { parts: [{ text: req.system + '\n\nAnswer with JSON only, matching this JSON Schema:\n' + JSON.stringify(structuredJsonSchema(req)) }] },
        contents: [{ role: 'user', parts: [
          ...(req.documents ?? []).map((doc) => ({ inlineData: { mimeType: doc.mimeType, data: doc.base64 } })),
          ...(req.images ?? []).map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } })),
          { text: req.user },
        ] }],
        generationConfig: {
          responseMimeType: 'application/json',
          maxOutputTokens: requiredMaxTokens(req.maxTokens) + GEMINI_THINKING_BUDGET, // headroom stays whatever the request asks for
          thinkingConfig: { thinkingBudget: req.thinkingBudget ?? GEMINI_THINKING_BUDGET },
        },
      };
      const answer = await postJson<GeminiResponse>(`${baseUrl.replace(/\/$/, '')}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' }, body: JSON.stringify(body),
      }, timeoutMs);
      const meta = answer.usageMetadata;
      const usage = meta ? { provider: 'gemini-paid', model, inputTokens: meta.promptTokenCount, outputTokens: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0) } : undefined;
      const candidate = answer.candidates?.[0];
      if (candidate?.finishReason === 'MAX_TOKENS') {
        return { json: undefined, usage, noAnswer: true, reason: 'max_tokens' };
      }
      const text = candidate?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
      try {
        return { json: JSON.parse(text) as unknown, usage };
      } catch {
        return { json: undefined, usage, noAnswer: true, reason: 'unparseable' };
      }
    },
  };
}
