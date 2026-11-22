/** Restrictions follow each message even after a handoff or a change of owner. */
export function filterGatewayHistoryMessages<T extends { privacy?: unknown }>(messages: readonly T[]): T[] {
  return messages.filter(message => message.privacy !== 'sanad');
}

export function isSanadAiBlocked(conv: { sanad?: unknown } | null | undefined): boolean {
  const sanad = conv?.sanad as { owner?: unknown; handoff?: { priority?: unknown } } | undefined;
  return sanad?.owner === 'sanad' || sanad?.handoff?.priority === 'high';
}
