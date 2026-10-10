import { z } from 'zod';
import { cycleBounds } from './cycle';
import { manualProvenance, evidenceTime, type Provenance } from './provenance';
import type { ManualNumbers } from './manual';

const id = z.string().min(1).max(128).regex(/^[^/]+$/);
export const assessmentTypes = ['english', 'typing', 'platforms', 'course'] as const;
export const assessmentTypeLabels = { english: 'الإنجليزي', typing: 'الكتابة', platforms: 'المنصات', course: 'كورس' };
function boundedDetails(value: Record<string, unknown>): boolean {
  let nodes = 0;
  function valid(item: unknown, depth: number): boolean {
    if (++nodes > 256 || depth > 5) return false;
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if (Array.isArray(item)) return item.every(child => valid(child, depth + 1));
    return typeof item === 'object' && Object.entries(item!).every(([key, child]) => key.length <= 128 && valid(child, depth + 1));
  }
  return valid(value, 0) && new TextEncoder().encode(JSON.stringify(value)).length <= 8192;
}
export const assessmentSchema = z.object({
  uid: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  type: z.enum(assessmentTypes),
  cycleKey: z.string().refine(value => { try { cycleBounds(value); return true; } catch { return false; } }, 'الدورة غير صحيحة'),
  weekKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  courseId: id.optional(),
  contentVersion: z.string().trim().min(1).max(128),
  score: z.number().finite().min(0),
  accuracy: z.number().finite().min(0).max(1).optional(),
  details: z.record(z.unknown()).refine(boundedDetails, 'تفاصيل التقييم أكبر من المسموح').optional(),
  source: z.enum(['manual', 'test']),
}).strict().superRefine((value, ctx) => {
  if (value.type !== 'typing' && value.score > 100) ctx.addIssue({ code: 'custom', path: ['score'], message: 'الدرجة من 0 إلى 100' });
  if (value.type !== 'typing' && value.accuracy !== undefined) ctx.addIssue({ code: 'custom', path: ['accuracy'], message: 'الدقة للكتابة فقط' });
  if ((value.type === 'course') !== (value.courseId !== undefined)) ctx.addIssue({ code: 'custom', path: ['courseId'], message: 'اختاري الكورس للتقييم' });
});
export type AssessmentInput = z.infer<typeof assessmentSchema>;
export type Assessment = AssessmentInput & { id?: string; attempt: number; gradedBy: string; gradedAt: unknown };
export function assessmentManager(viewer: { role: string }): boolean {
  return ['admin', 'team_leader', 'moderator_manager', 'designer_manager'].includes(viewer.role);
}
export function assessmentReadUid(viewer: { role: string; uid: string }, requestedUid?: string): string | undefined {
  return assessmentManager(viewer) ? requestedUid : viewer.uid;
}
export function latestAssessment(attempts: Assessment[], uid: string, type: AssessmentInput['type'], cycleKey: string, courseId?: string): Assessment | undefined {
  return attempts.filter(a => a.uid === uid && a.type === type && a.cycleKey === cycleKey && (type !== 'course' || a.courseId === courseId)).sort((a, b) => b.attempt - a.attempt)[0];
}
export function assessmentMetric(attempts: Assessment[], uid: string, type: 'english' | 'typing' | 'platforms', cycleKey: string, manual: ManualNumbers, metadata: Record<string, unknown>): { value: number | undefined; provenance: Provenance } {
  const latest = latestAssessment(attempts, uid, type, cycleKey);
  const field = type === 'platforms' ? 'platformTests' : type;
  if (latest) return { value: type === 'platforms' ? latest.score / 100 : latest.score, provenance: latest.source === 'manual' ? { source: 'manual', enteredBy: latest.gradedBy, enteredAt: evidenceTime(latest.gradedAt) } : { source: 'measured' } };
  return { value: manual[field], provenance: manual[field] === undefined ? { source: 'na' } : manualProvenance(metadata, field) };
}
