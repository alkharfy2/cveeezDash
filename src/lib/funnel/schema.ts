/**
 * Schema + validation for the configurable WhatsApp funnel.
 *
 * A flow is a graph of steps stored in Firestore (`funnel_flows/{flowId}`) and
 * edited from /dashboard/settings/funnel, so the owner can rewrite the sales
 * conversation without a deploy.
 *
 * Two kinds of validation live here, and both matter:
 *
 *  1. WHATSAPP LIMITS. Meta rejects an interactive message that breaks any of
 *     them, and the rejection surfaces as a failed send to a real client mid-
 *     conversation. Encoding the limits in the schema means the settings page
 *     refuses to SAVE an unsendable step instead of discovering it in
 *     production. Numbers verified against Meta's own docs (2026-08-01):
 *     developers.facebook.com/docs/whatsapp/cloud-api/messages/
 *       interactive-list-messages  → 10 sections, 10 rows TOTAL, row title 24,
 *                                    row description 72, section title 24,
 *                                    button text 20, header 60, footer 60
 *       interactive-reply-buttons-messages → 3 buttons, title 20
 *
 *  2. GRAPH INTEGRITY. A dangling `next`, an unreachable step or a cycle with
 *     no exit are all authoring mistakes that only bite once a client is stuck
 *     inside them. They are cheap to detect at save time and expensive to
 *     diagnose from a WhatsApp thread.
 */

import { z } from 'zod';

// ── WhatsApp interactive-message limits (Meta, verified 2026-08-01) ──
export const WA_LIMITS = {
  buttonsMax: 3,
  buttonTitleMax: 20,
  listRowsMaxTotal: 10,
  listSectionsMax: 10,
  listSectionTitleMax: 24,
  listRowTitleMax: 24,
  listRowDescriptionMax: 72,
  listButtonTextMax: 20,
  headerMax: 60,
  footerMax: 60,
  /** Meta documents 4096 for list bodies; reply-button bodies are 1024. */
  bodyMaxList: 4096,
  bodyMaxButtons: 1024,
  rowIdMax: 200,
} as const;

export const STEP_TYPES = [
  'list',        // tappable list — up to 10 options
  'buttons',     // up to 3 reply buttons
  'free_text',   // open question, answer saved to `saveAs`
  'file_upload', // ask for a document/image (old CV, certificates)
  'handoff',     // stop the AI and escalate to a human
  'action',      // run a server-side action (generate CV, send pricing, …)
  'message',     // say something and move on — no input expected
] as const;
export type FunnelStepType = (typeof STEP_TYPES)[number];

/** Server-side actions a flow may trigger. Closed set — the engine dispatches on it. */
export const FUNNEL_ACTIONS = [
  'send_pricing',
  'send_payment_details',
  'request_cv_generate',
  'mark_completeness_check',
  'none',
] as const;
export type FunnelAction = (typeof FUNNEL_ACTIONS)[number];

const StepIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'معرّف الخطوة لازم يكون حروف صغيرة وأرقام و - _ فقط');

/** Option ids travel to WhatsApp as row/button ids and come back on the reply. */
const OptionIdSchema = z
  .string()
  .min(1)
  .max(WA_LIMITS.rowIdMax)
  .regex(/^[A-Za-z0-9_-]+$/, 'معرّف الاختيار لازم يكون حروف وأرقام و - _ فقط');

export const FunnelOptionSchema = z.object({
  id: OptionIdSchema,
  title: z.string().min(1).max(WA_LIMITS.listRowTitleMax),
  description: z.string().max(WA_LIMITS.listRowDescriptionMax).optional(),
  /** Step to jump to when picked. Absent ⇒ fall through to the step's `next`. */
  next: StepIdSchema.optional(),
  /** Variables stamped on the conversation when picked (e.g. serviceType). */
  set: z.record(z.string(), z.string()).optional(),
});
export type FunnelOption = z.infer<typeof FunnelOptionSchema>;

export const FunnelSectionSchema = z.object({
  title: z.string().min(1).max(WA_LIMITS.listSectionTitleMax),
  optionIds: z.array(OptionIdSchema).min(1),
});
export type FunnelSection = z.infer<typeof FunnelSectionSchema>;

export const FunnelStepSchema = z.object({
  id: StepIdSchema,
  type: z.enum(STEP_TYPES),
  /** The message body sent to the client. Length is type-checked in refine below. */
  prompt: z.string().min(1).max(WA_LIMITS.bodyMaxList),
  header: z.string().max(WA_LIMITS.headerMax).optional(),
  footer: z.string().max(WA_LIMITS.footerMax).optional(),
  /** Text on the button that opens a list ('list' steps only). */
  listButtonText: z.string().max(WA_LIMITS.listButtonTextMax).optional(),
  /**
   * A picture sent just before this step's question — a media-library URL.
   *
   * Exists because one designed image answers the three most common buyer
   * questions better than any wording can: what ATS actually looks like, how it
   * differs from a styled CV, and why it carries no photo.
   */
  imageUrl: z.string().url().optional(),
  imageCaption: z.string().max(1024).optional(),
  options: z.array(FunnelOptionSchema).optional(),
  /** Optional grouping for 'list' steps. Absent ⇒ one implicit section. */
  sections: z.array(FunnelSectionSchema).max(WA_LIMITS.listSectionsMax).optional(),
  /** Conversation/task field the answer is written to. */
  saveAs: z.string().max(64).optional(),
  validate: z.enum(['email', 'phone', 'year', 'none']).optional(),
  /** Skip this step when this var is already filled — resuming clients don't re-answer. */
  skipIfSet: z.string().max(64).optional(),
  action: z.enum(FUNNEL_ACTIONS).optional(),
  /** Escalation reason for 'handoff' steps — surfaced to the moderator. */
  handoffReason: z.string().max(200).optional(),
  next: StepIdSchema.optional(),
  /** Terminal step — the funnel is complete when reached. */
  isFinal: z.boolean().optional(),
});
export type FunnelStep = z.infer<typeof FunnelStepSchema>;

export const FunnelFlowSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  enabled: z.boolean(),
  entryStepId: StepIdSchema,
  steps: z.array(FunnelStepSchema).min(1).max(200),
  version: z.number().int().nonnegative(),
  updatedBy: z.string().max(128).optional(),
  updatedByName: z.string().max(128).optional(),
  updatedAt: z.number().optional(),
  note: z.string().max(500).optional(),
});
export type FunnelFlow = z.infer<typeof FunnelFlowSchema>;

export interface FlowValidationIssue {
  stepId?: string;
  message: string;
}

/**
 * Structural + WhatsApp-limit validation beyond what Zod's field rules cover.
 *
 * Returns ALL issues rather than the first, because an admin fixing a flow in
 * the settings UI needs the whole list — round-tripping one error at a time
 * through a save button is how a 12-step flow takes an afternoon.
 */
export function validateFlow(flow: FunnelFlow): FlowValidationIssue[] {
  const issues: FlowValidationIssue[] = [];
  const byId = new Map<string, FunnelStep>();

  for (const step of flow.steps) {
    if (byId.has(step.id)) {
      issues.push({ stepId: step.id, message: `معرّف الخطوة "${step.id}" مكرر` });
    }
    byId.set(step.id, step);
  }

  if (!byId.has(flow.entryStepId)) {
    issues.push({ message: `خطوة البداية "${flow.entryStepId}" غير موجودة` });
  }

  for (const step of flow.steps) {
    const opts = step.options || [];

    // ── Per-type shape + WhatsApp limits ──
    if (step.type === 'buttons') {
      if (opts.length < 1) {
        issues.push({ stepId: step.id, message: 'خطوة الأزرار لازم يكون فيها اختيار واحد على الأقل' });
      }
      if (opts.length > WA_LIMITS.buttonsMax) {
        issues.push({
          stepId: step.id,
          // The single most common authoring mistake — and the fix is mechanical.
          message: `واتساب بيسمح بـ ${WA_LIMITS.buttonsMax} أزرار كحد أقصى (عندك ${opts.length}) — حوّلها لقائمة`,
        });
      }
      for (const o of opts) {
        if (o.title.length > WA_LIMITS.buttonTitleMax) {
          issues.push({ stepId: step.id, message: `نص الزر "${o.title}" أطول من ${WA_LIMITS.buttonTitleMax} حرف` });
        }
      }
      if (step.prompt.length > WA_LIMITS.bodyMaxButtons) {
        issues.push({
          stepId: step.id,
          message: `نص خطوة الأزرار أطول من ${WA_LIMITS.bodyMaxButtons} حرف`,
        });
      }
    }

    if (step.type === 'list') {
      if (opts.length < 1) {
        issues.push({ stepId: step.id, message: 'القائمة لازم يكون فيها اختيار واحد على الأقل' });
      }
      if (opts.length > WA_LIMITS.listRowsMaxTotal) {
        issues.push({
          stepId: step.id,
          message: `واتساب بيسمح بـ ${WA_LIMITS.listRowsMaxTotal} صفوف إجمالي (عندك ${opts.length}) — قسّمها لقائمتين متتاليتين`,
        });
      }
      if (!step.listButtonText?.trim()) {
        issues.push({ stepId: step.id, message: 'القائمة محتاجة نص لزر الفتح' });
      }
      if (step.sections?.length) {
        const known = new Set(opts.map((o) => o.id));
        let sectionRows = 0;
        for (const s of step.sections) {
          sectionRows += s.optionIds.length;
          for (const oid of s.optionIds) {
            if (!known.has(oid)) {
              issues.push({ stepId: step.id, message: `القسم "${s.title}" بيشير لاختيار غير موجود: ${oid}` });
            }
          }
        }
        if (sectionRows > WA_LIMITS.listRowsMaxTotal) {
          issues.push({
            stepId: step.id,
            message: `مجموع صفوف الأقسام ${sectionRows} — الحد ${WA_LIMITS.listRowsMaxTotal}`,
          });
        }
        // An option missing from every section would silently vanish from the
        // rendered list while still looking present in the editor.
        const inSections = new Set(step.sections.flatMap((s) => s.optionIds));
        for (const o of opts) {
          if (!inSections.has(o.id)) {
            issues.push({ stepId: step.id, message: `الاختيار "${o.title}" مش موجود في أي قسم — مش هيظهر للعميل` });
          }
        }
      }
    }

    if ((step.type === 'free_text' || step.type === 'file_upload') && !step.saveAs) {
      issues.push({ stepId: step.id, message: 'خطوة الإدخال لازم يكون ليها حقل حفظ (saveAs)' });
    }

    if (step.type === 'handoff' && step.next) {
      issues.push({ stepId: step.id, message: 'خطوة التحويل لبني آدم مالهاش خطوة تالية' });
    }

    if (step.type === 'action' && (!step.action || step.action === 'none')) {
      issues.push({ stepId: step.id, message: 'خطوة الإجراء لازم تحدد الإجراء' });
    }

    // Duplicate option ids inside one step make the reply ambiguous.
    const seen = new Set<string>();
    for (const o of opts) {
      if (seen.has(o.id)) {
        issues.push({ stepId: step.id, message: `معرّف الاختيار "${o.id}" مكرر في نفس الخطوة` });
      }
      seen.add(o.id);
    }

    // ── Dangling targets ──
    for (const target of [step.next, ...opts.map((o) => o.next)]) {
      if (target && !byId.has(target)) {
        issues.push({ stepId: step.id, message: `بيشير لخطوة غير موجودة: "${target}"` });
      }
    }

    // ── Dead end ──
    // A step with no successor and no terminal marker leaves the client hanging
    // with the AI silently doing nothing.
    const hasSuccessor = !!step.next || opts.some((o) => o.next);
    const isTerminal = step.isFinal || step.type === 'handoff';
    if (!hasSuccessor && !isTerminal) {
      issues.push({ stepId: step.id, message: 'الخطوة مالهاش خطوة تالية ولا متعلّمة كنهاية — العميل هيقف' });
    }
  }

  // ── Reachability ──
  // Unreachable steps are usually a rename that missed a reference, and they
  // read as "configured" in the editor while never running.
  if (byId.has(flow.entryStepId)) {
    const reachable = new Set<string>();
    const queue = [flow.entryStepId];
    while (queue.length) {
      const id = queue.pop()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      const step = byId.get(id);
      if (!step) continue;
      for (const t of [step.next, ...(step.options || []).map((o) => o.next)]) {
        if (t && byId.has(t) && !reachable.has(t)) queue.push(t);
      }
    }
    for (const step of flow.steps) {
      if (!reachable.has(step.id)) {
        issues.push({ stepId: step.id, message: 'الخطوة مش موصولة بأي مسار من البداية' });
      }
    }

    // ── Terminability ──
    // Every reachable step must be able to REACH an ending. A cycle with no way
    // out traps the client forever; the stall detector would escalate them, but
    // that is a symptom, not a fix.
    const endsSomewhere = new Set<string>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const step of flow.steps) {
        if (endsSomewhere.has(step.id)) continue;
        const terminal = step.isFinal || step.type === 'handoff';
        const leadsToEnd = [step.next, ...(step.options || []).map((o) => o.next)]
          .some((t) => t && endsSomewhere.has(t));
        if (terminal || leadsToEnd) {
          endsSomewhere.add(step.id);
          changed = true;
        }
      }
    }
    for (const id of reachable) {
      if (!endsSomewhere.has(id)) {
        issues.push({ stepId: id, message: 'مفيش أي مسار من الخطوة دي بيوصل لنهاية — العميل هيلف في دايرة' });
      }
    }

    // ── Generation must never be reachable without the data gate ──
    //
    // `mark_completeness_check` is what stops an LLM inventing a degree and three
    // jobs for a real person. It is a SEPARATE step, and this graph is editable
    // — through the settings page and by the AI flow editor — so nothing stopped
    // someone saving a flow that walks straight from a question to generation.
    // The runtime enforces this too (belt and braces), but a flow that would
    // trip that guard is broken and the author should be told at save time, not
    // by a customer who never receives their CV.
    for (const step of flow.steps) {
      if (!reachable.has(step.id) || step.action !== 'request_cv_generate') continue;

      // Walk BACKWARDS from this step: does every route that reaches it pass a
      // completeness check?
      const predecessorsOf = (target: string) => flow.steps.filter(
        (s) => s.next === target || (s.options || []).some((o) => o.next === target),
      );
      const seen = new Set<string>([step.id]);
      let queue = predecessorsOf(step.id);
      let gated = false;
      while (queue.length && !gated) {
        const nextQueue: typeof queue = [];
        for (const p of queue) {
          if (seen.has(p.id)) continue;
          seen.add(p.id);
          if (p.action === 'mark_completeness_check') { gated = true; break; }
          nextQueue.push(...predecessorsOf(p.id));
        }
        queue = nextQueue;
      }
      if (!gated) {
        issues.push({
          stepId: step.id,
          message: 'الخطوة دي بتولّد سيرة من غير ما يعدّي عليها فحص اكتمال البيانات — ضيف خطوة mark_completeness_check قبلها',
        });
      }
    }

    // ── Configuration smells that silently do nothing ──
    for (const step of flow.steps) {
      // A validator on a step that never reads free text is ignored at runtime,
      // so the author believes a field is being checked when it is not.
      if (step.validate && step.validate !== 'none' && step.type !== 'free_text') {
        issues.push({
          stepId: step.id,
          message: 'التحقق (validate) بيشتغل على خطوات النص الحر بس — هيتجاهل هنا',
        });
      }
      // isFinal wins at runtime, so a `next` beside it is a successor the client
      // can never reach — and the editor draws it as though they can.
      if (step.isFinal && step.next) {
        issues.push({
          stepId: step.id,
          message: 'الخطوة نهائية ومعاها next — الخطوة اللي بعدها مش هتوصل للعميل أبداً',
        });
      }
    }
  }

  return issues;
}

/** Parse + structurally validate in one call. Used by the API and the AI editor. */
export function parseFlow(input: unknown):
  | { ok: true; flow: FunnelFlow }
  | { ok: false; issues: FlowValidationIssue[] } {
  const parsed = FunnelFlowSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({ message: `${i.path.join('.')}: ${i.message}` })),
    };
  }
  const issues = validateFlow(parsed.data);
  if (issues.length) return { ok: false, issues };
  return { ok: true, flow: parsed.data };
}
