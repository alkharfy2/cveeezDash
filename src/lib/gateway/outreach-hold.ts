/** Sanad send rejections pause outreach on this session without halting conversation replies. */
export function sanadOutreachHoldUntil(session: {
  sanadRestriction?: { active?: boolean; endsAtMs?: number } | null;
} | undefined, nowMs: number): number | null {
  const hold = session?.sanadRestriction;
  return hold?.active && typeof hold.endsAtMs === 'number' && Number.isFinite(hold.endsAtMs) && hold.endsAtMs > nowMs
    ? hold.endsAtMs : null;
}
