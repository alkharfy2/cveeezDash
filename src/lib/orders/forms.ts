import { z } from 'zod';
export const brandFormSchema = z.object({
  version: z.number().int().positive(),
  questions: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
    label: z.string().trim().min(1).max(2000),
    type: z.enum(['text', 'choice', 'yesno']),
    options: z.array(z.string().trim().min(1).max(2000)).max(100).optional(),
    required: z.boolean()
  })).max(100)
}).superRefine((f, ctx) => {
  if (new Set(f.questions.map(q => q.id)).size !== f.questions.length) ctx.addIssue({ code: 'custom', message: 'معرف السؤال مكرر' });
  for (const q of f.questions) if (q.type === 'choice' && (!q.options?.length || new Set(q.options).size !== q.options.length)) ctx.addIssue({ code: 'custom', message: 'أضف اختيارات مختلفة للسؤال' });
});
export type BrandForm = z.infer<typeof brandFormSchema>;
export function nextFormVersion(current?: BrandForm | null) { return (current?.version || 0) + 1; }
export function validateCustomAnswers(answers: Record<string, string>, form: BrandForm) {
  if (Object.keys(answers).some(id => !form.questions.some(q => q.id === id))) throw new Error('سؤال غير موجود');
  for (const q of form.questions) {
    const value = answers[q.id]?.trim() || '';
    if (!value && q.required) throw new Error('الحقل مطلوب: ' + q.label);
    if (value && q.type === 'choice' && !q.options?.includes(value)) throw new Error('اختيار غير صحيح: ' + q.label);
    if (value && q.type === 'yesno' && !['نعم', 'لا'].includes(value)) throw new Error('اختر نعم أو لا: ' + q.label);
  }
}
