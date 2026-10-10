import { z } from 'zod';
export const manualSchema = z.object({
  baseSalary: z.number().finite().min(0).nullable().optional(),
  pmTargetPerDay: z.union([z.literal(2), z.literal(4)]).nullable().optional(),
  approvedLeaveDays: z.number().int().min(0).nullable().optional(),
  quality: z.number().finite().min(0).max(1).nullable().optional(),
  courses: z.number().int().min(0).nullable().optional(),
  english: z.number().finite().min(0).max(100).nullable().optional(),
  typing: z.number().finite().min(0).nullable().optional(),
  platformTests: z.number().finite().min(0).max(1).nullable().optional(),
}).strict();
export type ManualInput = z.infer<typeof manualSchema>;
export type ManualNumbers = { [K in keyof ManualInput]?: Exclude<ManualInput[K], null> };
export function readManual(data: Record<string, unknown>): ManualInput {
  return manualSchema.parse(Object.fromEntries(Object.entries(data).filter(([key]) => Object.hasOwn(manualSchema.shape, key))));
}
export function manualNumbers(values: ManualInput): ManualNumbers {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value != null)) as ManualNumbers;
}
