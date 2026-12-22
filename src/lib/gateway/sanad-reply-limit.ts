// Line 99 only, approved 2026-12-22. A renamed/reused display label must
// never transfer the exception to a different WhatsApp session.
export function sanadReplyLimit(session: string): number {
  return session === 'gw_cveeez_9b887060' ? 600 : 300;
}
