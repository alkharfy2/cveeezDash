import { zodToJsonSchema } from 'zod-to-json-schema';
import type { SanadStructuredRequest } from './types';

/** Use the same schema for the wire request and the input-cost bound. */
export function structuredJsonSchema(req: SanadStructuredRequest<unknown>) {
  const { $schema: _dialect, ...schema } = zodToJsonSchema(req.schema, { $refStrategy: 'none' });
  return schema;
}
