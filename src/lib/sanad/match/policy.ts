import type { Firestore } from 'firebase-admin/firestore';
import { sanadLog } from '../redact';

export const SANAD_MATCH_CONFIG_DOC = 'sanad_config/match';
export interface MatchPolicy {
  version: string;
  minScore: number;
  autopilotMinScore: number;
  yearsBelowMinTolerance: number;
  yearsAboveMaxTolerance: number;
}
export const DEFAULT_MATCH_POLICY: Readonly<MatchPolicy> = Object.freeze({
  version: 'match-v1', minScore: 60, autopilotMinScore: 80,
  yearsBelowMinTolerance: 1, yearsAboveMaxTolerance: 3,
});

export function resolveMatchPolicy(doc: unknown): MatchPolicy {
  const data = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc as Record<string, unknown> : {};
  const clamp = (value: unknown, fallback: number, min: number, max: number): number =>
    typeof value === 'number' && Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
  const minScore = clamp(data.minScore, DEFAULT_MATCH_POLICY.minScore, 50, 95);
  return {
    ...DEFAULT_MATCH_POLICY, minScore,
    autopilotMinScore: Math.max(minScore, clamp(data.autopilotMinScore, DEFAULT_MATCH_POLICY.autopilotMinScore, 80, 100)),
  };
}

/** The only I/O boundary in the matching module: a single optional policy read. */
export async function loadMatchPolicy(db: Firestore): Promise<MatchPolicy> {
  try {
    const snapshot = await db.doc(SANAD_MATCH_CONFIG_DOC).get();
    return resolveMatchPolicy(snapshot.exists ? snapshot.data() : null);
  } catch (error) {
    sanadLog.warn('match', 'Could not read match policy; using defaults', error);
    return { ...DEFAULT_MATCH_POLICY };
  }
}
