import type { SanadLlmProvider } from '../types';
import { structuredJsonSchema } from '../schema';
import { isTestEndpoint, postJson, requiredMaxTokens, type ProviderOptions } from './http';

interface AnthropicResponse {
  stop_reason?: string;
  content?: { type: string; name?: string; input?: unknown }[];
  usage?: { input_tokens: number; output_tokens: number };
}

export function anthropicProvider({ apiKey, model = 'claude-haiku-5-5', baseUrl = 'https://api.anthropic.com', timeoutMs }: ProviderOptions): SanadLlmProvider {
  const testOnly = isTestEndpoint(baseUrl, 'https://api.anthropic.com');
  return {
    id: 'anthropic', model, trainsOnInputs: false, testOnly,
    async structured(req) {
      const body = {
        model, max_tokens: requiredMaxTokens(req.maxTokens), system: req.system,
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
      }, timeoutMs);
      const usage = answer.usage ? { provider: 'anthropic', model, inputTokens: answer.usage.input_tokens, outputTokens: answer.usage.output_tokens } : undefined;
      const emit = answer.content?.find((block) => block.type === 'tool_use' && block.name === 'emit');
      if (answer.stop_reason === 'max_tokens' || !emit || !emit.input || typeof emit.input !== 'object' || Array.isArray(emit.input)) {
        return { json: undefined, usage, noAnswer: true };
      }
      return { json: emit.input, usage };
    },
  };
}
