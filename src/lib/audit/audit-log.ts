// Server-only. Append-only audit trail: who did what, to which record, when, and why.
//
// Owner rule (2026-10-08, DASHBOARD_V2_PLAN.md ق2/ق31): nothing is deleted, and every
// sensitive change (archive, void, deactivation, settings) leaves a trace. One helper so
// the shape never drifts. A failed audit write never blocks the action that caused it —
// it is logged loudly instead.

import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';

export const AUDIT_COLLECTION = 'audit_log';

export interface AuditEntry {
  /** e.g. 'conversation.archive', 'payroll_entry.void', 'user.deactivate'. */
  action: string;
  actorUid: string;
  actorName?: string | null;
  target: { collection: string; id: string };
  reason?: string | null;
  /** Small before/after snapshots of the fields that changed — never whole documents. */
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

export async function recordAudit(entry: AuditEntry): Promise<void> {
  try {
    await getAdminDb().collection(AUDIT_COLLECTION).add({
      action: entry.action,
      actorUid: entry.actorUid,
      actorName: entry.actorName ?? null,
      targetCollection: entry.target.collection,
      targetId: entry.target.id,
      reason: entry.reason ?? null,
      before: entry.before ?? null,
      after: entry.after ?? null,
      at: Timestamp.now(),
    });
  } catch (err) {
    console.error('[audit] FAILED to record', entry.action, entry.target, err);
  }
}
