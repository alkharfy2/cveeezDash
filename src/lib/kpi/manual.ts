import { z } from 'zod';
export const manualSchema = z.object({
  baseSalary: z.number().finite().min(0).optional(),
  pmTargetPerDay: z.union([z.literal(2), z.literal(4)]).optional(),
  approvedLeaveDays: z.number().int().min(0).optional(),
  quality: z.number().min(0).max(1).optional(),
  courses: z.number().int().min(0).optional(),
  english: z.number().min(0).max(100).optional(),
  typing: z.number().min(0).optional(),
  platformTests: z.number().min(0).max(1).optional(),
}).strict();
export type ManualInput = z.infer<typeof manualSchema>;
