/**
 * A/B experiments for the WhatsApp sales AI. All gated by Firestore
 * `whatsapp_settings/ab_experiments` (kill-switches default OFF — nothing changes
 * until enabled). Two independent splits:
 *
 * 1) AI-ONLY ("محادثة كاملة بالـAI"): ~bucketSizePct% of NEW conversations are owned
 *    end-to-end by the AI (soft lock; safety escalations still hand off). bucket = ai_only|control.
 *
 * 2) PRICE STRATEGY ("يبدأ بالباقات vs يبدأ بـ250"): ~priceStrategyBucketSizePct% of NEW
 *    conversations get a "lead with the anchor-down packages menu" directive; the rest get a
 *    "lead with the 250 budget entry" directive. bucket = packages|budget.
 *
 * Both buckets are stable per phone (deterministic hash) and INDEPENDENT of each other.
 * Measure via /api/whatsapp/experiment-stats (paid-conversion + revenue per bucket).
 */
import { createHash } from 'crypto';
import { getDb } from './db';

export interface AbExperimentSettings {
  /** AI-only split kill-switch (default OFF). */
  aiOnlyEnabled: boolean;
  /** % of NEW conversations routed to the ai_only bucket (0–100). Default 20. */
  bucketSizePct: number;
  /** Price-strategy split kill-switch (default OFF). */
  priceStrategyEnabled: boolean;
  /** % of NEW conversations routed to the "packages" arm (rest = "budget"). Default 50. */
  priceStrategyBucketSizePct: number;
}

const DEFAULTS: AbExperimentSettings = {
  aiOnlyEnabled: false,
  bucketSizePct: 20,
  priceStrategyEnabled: false,
  priceStrategyBucketSizePct: 50,
};

const clampPct = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : fallback;

export async function getAbExperimentSettings(): Promise<AbExperimentSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('ab_experiments').get();
  if (!snap.exists) return DEFAULTS;
  const data = snap.data()!;
  return {
    aiOnlyEnabled: data.aiOnlyEnabled ?? DEFAULTS.aiOnlyEnabled,
    bucketSizePct: clampPct(data.bucketSizePct, DEFAULTS.bucketSizePct),
    priceStrategyEnabled: data.priceStrategyEnabled ?? DEFAULTS.priceStrategyEnabled,
    priceStrategyBucketSizePct: clampPct(data.priceStrategyBucketSizePct, DEFAULTS.priceStrategyBucketSizePct),
  };
}

export async function updateAbExperimentSettings(settings: Partial<AbExperimentSettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('ab_experiments').set(settings, { merge: true });
}

/** Stable 0–99 hash of the phone for a given experiment namespace. */
function phoneBucketValue(waId: string, namespace: string): number {
  const normalized = (waId || '').replace(/^\+/, '');
  const hash = createHash('sha256').update(`${namespace}:${normalized}`).digest('hex');
  return parseInt(hash.slice(0, 8), 16) % 100;
}

/** AI-only split — same phone always maps to the same bucket. */
export function assignExperimentBucket(waId: string, bucketSizePct: number): 'ai_only' | 'control' {
  return phoneBucketValue(waId, 'ai_only_experiment_v1') < bucketSizePct ? 'ai_only' : 'control';
}

/** Price-strategy split — INDEPENDENT namespace so it doesn't correlate with the AI-only split. */
export function assignPriceStrategyBucket(waId: string, bucketSizePct: number): 'packages' | 'budget' {
  return phoneBucketValue(waId, 'price_strategy_v1') < bucketSizePct ? 'packages' : 'budget';
}
