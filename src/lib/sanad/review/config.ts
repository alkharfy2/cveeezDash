/**
 * K3 review operations config (brief G12, DECISIONS #19, #69). Owner-editable from «مراجعة سند».
 *
 *   reviewerUids  dashboard users allowed to review (آيات primary, آية backup). Empty = nobody: items wait.
 *   humanReview   off (default, #76) = Sanad reviews; on = first 3 and samples wait for a reviewer.
 *   samplePct     extra random audit on top of each customer's first 3 (default 5).
 *   jobSamplePct  non-blocking audit sample of the automatic job decisions (B6).
 *   onDuty        the reviewers' hours on working days; display and alerts only — a reviewer may act any time.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { sanadLog } from '../redact';

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const fields = z.object({
  reviewerUids: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)).max(10).default([]),
  /** #76 (owner 2026-11-30): false = Sanad reviews (validator + PDF gate); true = first 3 / sampled wait for a person. */
  humanReview: z.boolean().default(false),
  samplePct: z.number().min(0).max(100).default(5),
  jobSamplePct: z.number().min(0).max(100).default(5),
  onDutyFromLocal: time.default('10:00'), onDutyUntilLocal: time.default('18:00'),
  updatedBy: z.string().nullable().default(null),
  updatedAtMs: z.number().finite().nonnegative().nullable().default(null),
}).strict();
export const REVIEW_CONFIG_PATCH_SCHEMA = fields.omit({ updatedBy: true, updatedAtMs: true }).partial().strict();
const schema = fields.refine(c => c.onDutyFromLocal < c.onDutyUntilLocal, { message: 'onDutyFrom must precede onDutyUntil' });
export type ReviewConfig = z.infer<typeof schema>;
export const DEFAULT_REVIEW_CONFIG: ReviewConfig = schema.parse({});
export const REVIEW_CONFIG_DOC = 'sanad_config/review';

export async function readReviewConfig(db: Firestore, tx?: Transaction): Promise<ReviewConfig> {
  const ref = db.doc(REVIEW_CONFIG_DOC), snap = await (tx ? tx.get(ref) : ref.get());
  if (snap.exists) {
    const parsed = schema.safeParse(snap.data());
    if (parsed.success) return parsed.data;
    sanadLog.warn('review', 'Invalid stored review config; using defaults');
  }
  return { ...DEFAULT_REVIEW_CONFIG, reviewerUids: [] };
}
export async function saveReviewConfig(db: Firestore, input: unknown, opts: { by: string; nowMs: number }):
Promise<{ ok: true; config: ReviewConfig } | { ok: false; errors: string[] }> {
  const parsed = REVIEW_CONFIG_PATCH_SCHEMA.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) };
  const audit = db.collection('sanad_config_audit').doc();
  return db.runTransaction(async tx => {
    const before = await readReviewConfig(db, tx);
    const merged = schema.safeParse({ ...before, ...parsed.data, updatedBy: opts.by, updatedAtMs: opts.nowMs });
    if (!merged.success) return { ok: false as const, errors: merged.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) };
    const after = { ...merged.data, reviewerUids: [...new Set(merged.data.reviewerUids)] };
    tx.set(db.doc(REVIEW_CONFIG_DOC), after);
    tx.create(audit, { doc: 'review', by: opts.by, atMs: opts.nowMs, before, after });
    return { ok: true as const, config: after };
  });
}

/** Deterministic: the same id gives the same answer in every slot and on every retry (DECISIONS #69). */
export function inSample(kind: 'application' | 'job', id: string, pct: number): boolean {
  if (!(pct > 0)) return false;
  if (pct >= 100) return true;
  const draw = createHash('sha256').update(`sanad-review-sample:${kind}:${id}`).digest().readUInt32BE(0) % 10_000;
  return draw < Math.round(pct * 100);
}
export const isReviewer = (config: ReviewConfig, uid: string) => config.reviewerUids.includes(uid);
