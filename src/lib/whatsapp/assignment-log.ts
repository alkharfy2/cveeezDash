import { FieldValue, Timestamp } from 'firebase-admin/firestore';

export type AssignmentReason = 'new_conversation' | 'manual' | 'escalation' | 'handoff' | 'orphan' | 'ai_takeover'
  | 'ai_handback' | 'sale_lock' | 'unassign' | 'mcp' | 'test' | 'other';

/** Spread after any cloning or sanitization so the Firestore sentinel survives. */
export function assignmentLogFields(to: string | null, reason: AssignmentReason, by?: string | null): Record<string, unknown> {
  return { assignmentLog: FieldValue.arrayUnion({ to, at: Timestamp.now(), reason, by: by ?? null }) };
}
