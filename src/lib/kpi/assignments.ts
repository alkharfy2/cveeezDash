export interface AssignmentEntry {
  to: string | null;
  at: number;
}
function millis(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return (value as { toMillis?: () => number })?.toMillis?.() ?? NaN;
}
/** Historical evidence only: never infer an earlier holder from the current owner. */
export function buildTimeline(conv: { assignmentLog?: unknown; escalationHistory?: unknown }): AssignmentEntry[] {
  const entries: AssignmentEntry[] = [];
  const seen = new Set<string>();
  for (const history of [conv.escalationHistory, conv.assignmentLog]) {
    if (!Array.isArray(history)) continue;
    for (const entry of history) {
      if (!entry || (typeof entry.to !== 'string' && entry.to !== null)) continue;
      const at = millis(entry.at);
      if (!Number.isFinite(at)) continue;
      const key = JSON.stringify([entry.to, at]);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ to: entry.to, at });
    }
  }
  return entries.sort((a, b) => a.at - b.at);
}
export function assignedAtFor(timeline: AssignmentEntry[]) {
  return (uid: string, fromMs: number, toMs: number): number | undefined => {
    let latest: number | undefined;
    for (const entry of timeline) {
      if (entry.to === uid && entry.at >= fromMs && entry.at <= toMs) {
        latest = Math.max(latest ?? entry.at, entry.at);
      }
    }
    return latest;
  };
}
export function holderAt(timeline: AssignmentEntry[], t: number): string | null | undefined {
  let holder: string | null | undefined;
  for (const entry of timeline) {
    if (entry.at > t) break;
    holder = entry.to;
  }
  return holder;
}
