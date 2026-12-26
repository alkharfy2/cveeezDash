import type { SanadLlmProvider, SanadUsage } from '../types';
import { structuredJsonSchema } from '../schema';
import { isTestEndpoint, postJson, requiredMaxTokens, type ProviderOptions } from './http';

interface AnthropicResponse {
  stop_reason?: string;
  content?: { type: string; name?: string; input?: unknown }[];
  /** `input_tokens` leaves out what was read from the cache and what was written to it. */
  usage?: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
}

/** Writing five minutes of cache costs a quarter more than reading the same text once. */
function usageOf(model: string, usage: NonNullable<AnthropicResponse['usage']>): SanadUsage {
  const cached = usage.cache_read_input_tokens ?? 0, written = usage.cache_creation_input_tokens ?? 0;
  return { provider: 'anthropic', model, inputTokens: usage.input_tokens + cached + written, outputTokens: usage.output_tokens,
    ...(cached ? { cachedInputTokens: cached } : {}), ...(written ? { cacheWriteTokens: Math.ceil(written / 4) } : {}) };
}

export function anthropicProvider({ apiKey, model = 'claude-haiku-5-5', baseUrl = 'https://api.anthropic.com', timeoutMs }: ProviderOptions): SanadLlmProvider {
  const testOnly = isTestEndpoint(baseUrl, 'https://api.anthropic.com');
  return {
    id: 'anthropic', model, trainsOnInputs: false, testOnly,
    async structured(req) {
      const body = {
        model, max_tokens: requiredMaxTokens(req.maxTokens), system: req.cacheSystem ? [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }] : req.system,
        messages: [{ role: 'user', content: [
          ...(req.documents ?? []).map((doc) => ({ type: 'document', source: { type: 'base64', media_type: doc.mimeType, data: doc.base64 } })),
          ...(req.images ?? []).map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.base64 } })),
          { type: 'text', text: req.user },
        ] }],
        tools: [{ name: 'emit', description: 'Return the answer matching the supplied schema.', input_schema: structuredJsonSchema(req) }],
        tool_choice: { type: 'tool', name: 'emit' },
      };
      const answer = await postJson<AnthropicResponse>(`${baseUrl.replace(/\/$/, '')}/v1/messages`, {
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, req.timeoutMs ?? timeoutMs);
      const usage = answer.usage ? usageOf(model, answer.usage) : undefined;
      const emit = answer.content?.find((block) => block.type === 'tool_use' && block.name === 'emit');
      if (answer.stop_reason === 'max_tokens' || !emit || !emit.input || typeof emit.input !== 'object' || Array.isArray(emit.input)) {
        return { json: undefined, usage, noAnswer: true };
      }
      return { json: emit.input, usage };
    },
  };
}
