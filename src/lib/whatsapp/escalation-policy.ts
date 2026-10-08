// Pure decision for the shift-escalation cron (owner decisions 2026-10-08, DASHBOARD_V2_PLAN.md):
//
//  · A conversation nobody has answered yet moves to another active moderator of the same brand
//    after `escalationMinutes` (the «smart escalation» the owner chose — answer ج5).
//  · If no colleague is available, or the colleague also stays silent for another
//    `escalationMinutes`, the AI may take it ONLY inside its night window with nobody active
//    (ق8/ج6). Otherwise management is alerted and the conversation stays with a person.
//  · Once any human has replied, or the customer is a locked buyer, nothing is transferred —
//    the existing «unanswered» notification is the only action (ownership stays put).
//
// Kept free of Firestore so the tests in src/lib/__tests__/escalation-policy.test.ts pin it.

export interface EscalationInput {
  assignedToAi?: boolean;
  /** Buyer locked to the seller who sold (ownership.isLocked). */
  locked: boolean;
  /** Any human reply ever: firstModeratorReplyAt (new) or lastHumanReplyAt (legacy docs). */
  humanReplied: boolean;
  escalationAttempts?: number;
  lastEscalationAtMs?: number;
  escalationNotifiedAtMs?: number;
}

export interface EscalationContext {
  nowMs: number;
  escalationMs: number;
  /** Re-ping interval for the plain «unanswered» notification. */
  notifyEveryMs: number;
}

export type EscalationAction =
  | { kind: 'skip'; reason: 'with_ai' | 'throttled' }
  | { kind: 'notify' }
  | { kind: 'transfer' }
  | { kind: 'ai_or_alert' };

export const ESCALATION_ATTEMPT = {
  NONE: 0,
  TRANSFERRED: 1,
  /** Handed to the AI or management alerted — no more automatic moves. */
  DONE: 2,
} as const;

function notifyIfDue(input: EscalationInput, ctx: EscalationContext): EscalationAction {
  const last = input.escalationNotifiedAtMs ?? 0;
  return ctx.nowMs - last >= ctx.notifyEveryMs ? { kind: 'notify' } : { kind: 'skip', reason: 'throttled' };
}

export function decideEscalation(input: EscalationInput, ctx: EscalationContext): EscalationAction {
  if (input.assignedToAi) return { kind: 'skip', reason: 'with_ai' };
  // Ownership is settled: never move it automatically, just remind people.
  if (input.humanReplied || input.locked) return notifyIfDue(input, ctx);

  const attempts = input.escalationAttempts ?? ESCALATION_ATTEMPT.NONE;
  const sinceLastMove = ctx.nowMs - (input.lastEscalationAtMs ?? 0);

  if (attempts === ESCALATION_ATTEMPT.NONE) {
    return sinceLastMove >= ctx.escalationMs ? { kind: 'transfer' } : { kind: 'skip', reason: 'throttled' };
  }
  if (attempts === ESCALATION_ATTEMPT.TRANSFERRED) {
    return sinceLastMove >= ctx.escalationMs ? { kind: 'ai_or_alert' } : { kind: 'skip', reason: 'throttled' };
  }
  return notifyIfDue(input, ctx);
}
