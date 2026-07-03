// Single source of truth for every academy cut score + a runtime calibration hook.
// ⚠️ EVERY numeric cut here is PROVISIONAL — it must be replaced by a Contrasting-Groups /
// modified-Angoff pilot + an α≥~0.7 golden-set gate before Stage-3 can *legitimately* certify
// (MODERATOR_ACADEMY_P2P3_SPEC.md §6-§7). Until then Stage 3 runs in de-facto shadow mode:
// the AI only RECOMMENDS and the manager confirms every case. getEffectiveThresholds() overlays
// an optional academy_config/thresholds doc so the empirical cut can ship WITHOUT a redeploy.
import { getAdminDb } from '@/lib/firebase-admin';

export const COACHING_CADENCE = 10;            // coaching report every N graded stage-2 sims

// Stage-2 → Stage-3 SOFT formative unlock (SPEC §7-8: stage 2 is formative, NOT strict gating).
export const STAGE2_WINDOW = 10;
export const STAGE2_MIN_SIMS = 20;
export const STAGE2_UNLOCK_AVG = 70;           // avg weightedScore over the last window
export const STAGE2_UNLOCK_CLOSE_RATE = 0.5;   // reached-close rate over the window

// Stage-3 SUMMATIVE exam (PROVISIONAL — pilot-derived cut required before real certification).
export const STAGE3_CUT = 75;
export const STAGE3_BORDERLINE_BAND = 5;
export const STAGE3_SEM_K = 1.65;
export const STAGE3_CLOSE_MIN = 0.6;
export const STAGE3_MIN_BATTERY = 12;
export const STAGE3_MAX_BATTERY = 25;
export const STAGE3_SD_FLOOR = 8;

// Grader provenance / determinism (C3/H5). Empty ⇒ genkit default model.
export const GRADER_MODEL = (process.env.ACADEMY_GRADER_MODEL || '').trim();
export const GRADER_VERSION = '2';

export interface EffectiveThresholds {
  coachingCadence: number;
  stage2Window: number;
  stage2MinSims: number;
  stage2UnlockAvg: number;
  stage2UnlockCloseRate: number;
  stage3Cut: number;
  stage3BorderlineBand: number;
  stage3SemK: number;
  stage3CloseMin: number;
  stage3MinBattery: number;
  stage3MaxBattery: number;
  stage3SdFloor: number;
}

export const DEFAULT_THRESHOLDS: EffectiveThresholds = {
  coachingCadence: COACHING_CADENCE,
  stage2Window: STAGE2_WINDOW,
  stage2MinSims: STAGE2_MIN_SIMS,
  stage2UnlockAvg: STAGE2_UNLOCK_AVG,
  stage2UnlockCloseRate: STAGE2_UNLOCK_CLOSE_RATE,
  stage3Cut: STAGE3_CUT,
  stage3BorderlineBand: STAGE3_BORDERLINE_BAND,
  stage3SemK: STAGE3_SEM_K,
  stage3CloseMin: STAGE3_CLOSE_MIN,
  stage3MinBattery: STAGE3_MIN_BATTERY,
  stage3MaxBattery: STAGE3_MAX_BATTERY,
  stage3SdFloor: STAGE3_SD_FLOOR,
};

// Server-only: overlays a numeric-only academy_config/thresholds doc onto the provisional defaults.
export async function getEffectiveThresholds(): Promise<EffectiveThresholds> {
  try {
    const snap = await getAdminDb().collection('academy_config').doc('thresholds').get();
    if (snap.exists) {
      const raw = (snap.data() || {}) as Record<string, unknown>;
      const clean: Partial<EffectiveThresholds> = {};
      for (const k of Object.keys(DEFAULT_THRESHOLDS) as (keyof EffectiveThresholds)[]) {
        const v = raw[k];
        if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
      }
      return { ...DEFAULT_THRESHOLDS, ...clean };
    }
  } catch { /* fall back to provisional defaults */ }
  return DEFAULT_THRESHOLDS;
}
