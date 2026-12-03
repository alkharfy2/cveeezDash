import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

/** Strict wire schema and deliberately wider raw schema: code trims, drops empties and applies caps. */
function schema(raw: boolean) {
  const text = (max = 200) => z.string().max(raw ? 100_000 : max);
  const nullable = (max?: number) => text(max).nullable();
  const list = <T extends z.ZodTypeAny>(item: T, cap: number) => z.array(item).max(raw ? 500 : cap);
  return z.object({
    isCv: z.boolean(), name: nullable(120), headline: nullable(), summary: list(text(400), 6),
    contact: z.object({ email: nullable(), phone: nullable(), location: nullable(), links: list(text(), 4) }).strict(),
    experiences: list(z.object({ title: text(), company: nullable(), location: nullable(), dates: nullable(),
      bullets: list(text(400), 12) }).strict(), 12),
    education: list(z.object({ degree: nullable(), field: nullable(), institution: nullable(), dates: nullable(),
      notes: list(text(), 4) }).strict(), 6),
    certifications: list(z.object({ name: text(), issuer: nullable(), date: nullable() }).strict(), 20),
    courses: list(z.object({ name: text(), provider: nullable(), date: nullable() }).strict(), 20),
    activities: list(z.object({ name: text(), organization: nullable(), date: nullable() }).strict(), 12),
    skills: list(text(80), 60), languages: list(z.object({ name: text(), level: nullable() }).strict(), 8),
    projects: list(z.object({ name: text(), description: nullable() }).strict(), 8),
  }).strict();
}
export const MasterWireSchema = schema(false);
export const MasterRawSchema = schema(true);
export type MasterRaw = z.infer<typeof MasterRawSchema>;
const { $schema: _dialect, ...jsonSchema } = zodToJsonSchema(MasterWireSchema, { $refStrategy: 'none' });
export const masterJsonSchema = jsonSchema;
