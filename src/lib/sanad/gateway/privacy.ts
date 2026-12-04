import { SANAD_HANDOFF_SYNTHETIC_INBOUND } from './handoff';

/** Restrictions follow each message even after a handoff or a change of owner. */
export function filterGatewayHistoryMessages<T extends { privacy?: unknown }>(messages: readonly T[]): T[] {
  return messages.filter(message => message.privacy !== 'sanad');
}

/** The sales AI knows only the CV service. A customer inside Sanad's journey (past routing) who was
 * handed to the team for a Sanad matter — payment, activation, edits, failures — gets a human answer,
 * never a sales reply such as «الخدمة دي مش متوفرة» (Dec-4 E2E; it would autosend in the night shift).
 * CV-sales handoffs (SANAD_HANDOFF_SYNTHETIC_INBOUND) stay with the sales AI by design. */
export function isSanadAiBlocked(conv: { sanad?: unknown } | null | undefined): boolean {
  const sanad = conv?.sanad as { owner?: unknown; stage?: unknown; handoff?: { priority?: unknown; reason?: unknown } | null } | undefined;
  if (sanad?.owner === 'sanad' || sanad?.handoff?.priority === 'high') return true;
  const reason = sanad?.handoff?.reason;
  if (typeof reason === 'string' && Object.hasOwn(SANAD_HANDOFF_SYNTHETIC_INBOUND, reason)) return false;
  return typeof sanad?.stage === 'string' && sanad.stage !== 'routing';
}
