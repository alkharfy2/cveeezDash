/**
 * A/B experiment: "AI-only selling test".
 * Routes a deterministic ~N% of NEW conversations to an `ai_only` bucket where the AI
 * owns the conversation end-to-end (soft lock — moderators see a "don't intervene" badge
 * but SAFETY escalations still hand off to a human). The rest go to `control` (normal flow).
 *
 * Fully gated by a kill-switch in Firestore `whatsapp_settings/ab_experiments`:
 *   { aiOnlyEnabled: boolean (default false), bucketSizePct: number (default 20) }
 * Until `aiOnlyEnabled` is true, NOTHING changes — every conversation behaves as today.
 *
 * Measure later by comparing paid-conversion rate of `ai_only` vs `control`
 * (see /api/whatsapp/experiment-stats).
 */
import { createHash } from 'crypto';
import { getDb } from './db';

export interface AbExperimentSettings {
  /** Master kill-switch. Default OFF — no conversation is bucketed until this is true. */
  aiOnlyEnabled: boolean;
  /** % of NEW conversations routed to the ai_only bucket (0–100). Default 20. */
  bucketSizePct: number;
}

const DEFAULTS: AbExperimentSettings = { aiOnlyEnabled: false, bucketSizePct: 20 };

export async function getAbExperimentSettings(): Promise<AbExperimentSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('ab_experiments').get();
  if (!snap.exists) return DEFAULTS;
  const data = snap.data()!;
  const pct = typeof data.bucketSizePct === 'number' ? data.bucketSizePct : DEFAULTS.bucketSizePct;
  return {
    aiOnlyEnabled: data.aiOnlyEnabled ?? DEFAULTS.aiOnlyEnabled,
    bucketSizePct: Math.min(100, Math.max(0, pct)),
  };
}

export async function updateAbExperimentSettings(settings: Partial<AbExperimentSettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('ab_experiments').set(settings, { merge: true });
}

/**
 * Stable, deterministic bucket from the phone number — the SAME phone always maps to the
 * SAME bucket (no stored randomness, so re-runs are consistent). Versioned prefix lets us
 * re-shuffle in the future by bumping it.
 */
export function assignExperimentBucket(waId: string, bucketSizePct: number): 'ai_only' | 'control' {
  const normalized = (waId || '').replace(/^\+/, '');
  const hash = createHash('sha256').update(`ai_only_experiment_v1:${normalized}`).digest('hex');
  const value = parseInt(hash.slice(0, 8), 16) % 100;
  return value < bucketSizePct ? 'ai_only' : 'control';
}
