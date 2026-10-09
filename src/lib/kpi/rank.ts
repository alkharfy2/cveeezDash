import { scorecard, FIRST_REPLY_TARGET_SEC, type ScorecardInput } from './scorecard';
export type Scorecard = ReturnType<typeof scorecard>;
export const REPLY_TARGET_SEC = FIRST_REPLY_TARGET_SEC;
// Automated subset: reply speed (10), active minutes (10), and collected sales (25).
// Normalize only measured achievements using the shared scorecard weights and caps.
export function provisionalComposite(card: Scorecard): number | null {
  const rows = card.rows.filter(r => [1, 6, 7].includes(r.id) && r.achievement !== null);
  const weight = rows.reduce((sum, r) => sum + r.weight, 0);
  return weight ? rows.reduce((sum, r) => sum + r.weight * r.achievement!, 0) / weight * 100 : null;
}
export function rankTeam(team: { uid: string; input?: ScorecardInput; card?: Scorecard }[]) {
  const sorted = team.map(m => {
    const card = m.card ?? (m.input ? scorecard(m.input) : null);
    return { uid: m.uid, score: card?.score ?? null, provisional: card ? provisionalComposite(card) : null };
  }).sort((a, b) => {
    if (a.score !== null && b.score === null) return -1;
    if (a.score === null && b.score !== null) return 1;
    return (b.score ?? b.provisional ?? -Infinity) - (a.score ?? a.provisional ?? -Infinity) || a.uid.localeCompare(b.uid);
  });
  const ranks = new Map<string, { rank: number; of: number }>();
  let rank = 0;
  sorted.forEach((m, index) => {
    const previous = sorted[index - 1];
    if (!previous || previous.score !== m.score || (m.score === null && previous.provisional !== m.provisional)) rank = index + 1;
    ranks.set(m.uid, { rank, of: sorted.length });
  });
  return (uid: string) => ranks.get(uid) ?? null;
}
