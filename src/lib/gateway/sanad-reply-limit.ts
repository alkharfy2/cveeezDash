// Only direct Sanad replies on line 99 are uncapped. Pin the exception to the
// session, never its reusable label. Zero still disables replies. Infinity is
// only used for the in-memory comparison; the persisted counter stays numeric.
export function sanadReplyLimit(session: string, requested: number): number {
  if (session === 'gw_cveeez_9b887060' && requested > 0) return Number.POSITIVE_INFINITY;
  return Math.min(requested, 300);
}
export const uncappedReplies = (session: unknown): boolean => sanadReplyLimit(String(session ?? ''), 300) === Number.POSITIVE_INFINITY;
