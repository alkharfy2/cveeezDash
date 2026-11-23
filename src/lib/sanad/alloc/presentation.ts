import { redactForLog } from '../redact';
import type { SanadMatchJob } from '../match/types';
import type { Conversation } from '../funnel/store';

/** Public job text and staff labels can still contain contact details; never echo those. */
export const allocationDisplayText = (value: unknown): string | null => typeof value === 'string' ? redactForLog(value) : null;
export function jobDisplay(job: SanadMatchJob): { title: string; employerName: string | null } {
  return { title: allocationDisplayText(job.title) ?? '',
    employerName: job.employer.confidential ? null : allocationDisplayText(job.employer.nameKeys[0]) };
}
export function allocationCustomerLabel(conversation: Partial<Conversation> | undefined) {
  if (conversation?.gateway) return { kind: 'gateway' as const,
    gatewayConversationId: allocationDisplayText(conversation.gateway.conversationId), session: allocationDisplayText(conversation.gateway.session) };
  return { kind: 'sim' as const, label: allocationDisplayText(conversation?.sim?.label) ?? 'محاكاة' };
}
