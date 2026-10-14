import { z } from 'zod';
import { CAPABILITIES, LEGACY_ROLES } from './capabilities';
import { ASSISTANT_RATIO_MAX, ASSISTANT_RATIO_MIN } from '../whatsapp/brand-access';
const strings = z.array(z.string().trim().min(1).max(200)).max(200);
const caps = strings.refine(values => values.every(v => CAPABILITIES.includes(v)), 'Unknown capability');
const day = z.enum(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']);
const schedule = z.object({ morning: z.boolean().optional(), evening: z.boolean().optional(), night: z.boolean().optional() }).strict();
const mapUrl = z.string().max(2000).refine(v => !v || /^https?:\/\//.test(v));
export const profilePatchSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  email: z.string().email().optional(),
  phoneNumber: z.string().trim().max(100).optional(),
  role: z.enum(LEGACY_ROLES).optional(),
  isActive: z.boolean().optional(),
  presetId: z.union([z.enum(LEGACY_ROLES), z.literal('')]).optional(),
  grants: caps.optional(),
  revokes: caps.optional(),
  allowedBrands: strings.optional(),
  // brandId → N: «مساعد» in that brand, 1 new conversation per N rounds of the primaries.
  assistantBrands: z.record(z.string().trim().min(1).max(200), z.number().int().min(ASSISTANT_RATIO_MIN).max(ASSISTANT_RATIO_MAX)).optional(),
  services: strings.optional(),
  serviceExpertise: strings.optional(),
  managerType: z.enum(['designer_manager', 'moderator_manager']).nullable().optional(),
  isTrainee: z.boolean().optional(),
  maxDailyTasks: z.number().int().min(1).max(100).optional(),
  priorityWeight: z.number().min(0).max(100).optional(),
  shiftSchedule: z.record(day, schedule).optional(),
  attendanceProfile: z.object({
    mode: z.enum(['office', 'remote']).optional(), track: z.boolean().optional(),
    policy: z.enum(['office_only', 'hybrid']).optional(), officeMapUrl: mapUrl.optional(), homeMapUrl: mapUrl.optional(),
    homeLocation: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable().optional(),
    requireLocation: z.boolean().optional(), allowedLocationIds: strings.optional(),
    onScreenTargetHours: z.number().min(0).max(24).nullable().optional(), weeklyOffDays: z.array(day).optional(),
    startYmd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), deductionsEnabled: z.boolean().nullable().optional(),
  }).strict().nullable().optional(),
  payrollPolicyVersion: z.union([z.literal(4), z.null()]).optional(),
  // Uploaded through /api/profile-upload (R2, https). null removes the photo.
  photoURL: z.string().max(2000).refine(v => /^https:\/\//.test(v), 'https only').nullable().optional(),
  salaryType: z.enum(['percentage', 'fixed', 'fixed_plus_commission']).optional(),
  fixedSalary: z.number().min(0).nullable().optional(),
  salaryTypeEffectiveFrom: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  prevSalaryType: z.enum(['percentage', 'fixed', 'fixed_plus_commission']).optional(),
  prevFixedSalary: z.number().min(0).nullable().optional(),
}).strict();
export const profileRequestSchema = z.object({ changes: profilePatchSchema, reason: z.string().trim().max(2000).optional() }).strict();
export const SENSITIVE_PROFILE_FIELDS = ['role', 'isActive', 'presetId', 'grants', 'revokes', 'allowedBrands', 'assistantBrands', 'services', 'attendanceProfile', 'shiftSchedule', 'payrollPolicyVersion', 'salaryType', 'fixedSalary', 'salaryTypeEffectiveFrom', 'prevSalaryType', 'prevFixedSalary', 'managerType', 'serviceExpertise', 'isTrainee', 'maxDailyTasks', 'priorityWeight'] as const;
const sensitive = new Set<string>(SENSITIVE_PROFILE_FIELDS);
export function profileRequiresReason(changes: Record<string, unknown>) {
  return Object.keys(changes).some(key => sensitive.has(key));
}
export function profileDiff(before: Record<string, unknown>, patch: Record<string, unknown>, reason?: string) {
  const changes: Record<string, { before: unknown; after: unknown }> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (JSON.stringify(before[key] ?? null) !== JSON.stringify(value)) changes[key] = { before: before[key] ?? null, after: value };
  }
  if (profileRequiresReason(changes) && !reason?.trim()) throw new RangeError('السبب مطلوب لتغيير الحالة أو الصلاحيات أو السياسة');
  return changes;
}
