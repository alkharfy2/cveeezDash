import type { Firestore } from 'firebase-admin/firestore';
import { DEFAULT_CAPS, type BudgetPool } from '../budget/ledger';
import { getSanadLlmProviders, getSanadTranscribers } from '../llm/providers';
import { transcribeAudio, type SanadLlmProvider, type SanadTranscriber } from '../llm/types';
import type { SanadBlobStore } from '../storage/blob-store';
import { readFileForSubject } from '../storage/files';
import { applyCvCorrection, extractCvFacts } from './extract';
import * as claims from './preview-claim';
import * as forwards from './forwards';
import { buildFreePreview, type PreviewDeps } from './preview';
import type { FunnelServices } from './types';

export interface FunnelLlm {
  providersFor(pool: BudgetPool): readonly SanadLlmProvider[];
  transcribersFor(pool: BudgetPool): readonly SanadTranscriber[];
}
export interface FunnelServicesContext {
  db: Firestore; env: Record<string, string | undefined>; nowMs: number; convId: string; numberHash: string;
  subjectId: string; blobStore: SanadBlobStore; moderatorActive(): Promise<boolean>;
  llm?: FunnelLlm; search?: PreviewDeps['search'] | null;
}
export function buildFunnelServices(ctx: FunnelServicesContext): FunnelServices {
  const { db, env, nowMs, convId, numberHash, subjectId, blobStore } = ctx;
  const identity = { numberHash, convId, nowMs };
  const providersFor = (pool: BudgetPool) => ctx.llm ? ctx.llm.providersFor(pool) : getSanadLlmProviders(env, { db, pool });
  const transcribersFor = (pool: BudgetPool) => ctx.llm ? ctx.llm.transcribersFor(pool) : getSanadTranscribers(env, { db, pool });
  const readFile = async (id: string) => (await readFileForSubject({ db, store: blobStore }, id, subjectId))?.bytes ?? null;
  const capEnv = Number(env.SANAD_JSEARCH_MONTHLY_CAP);
  const search = ctx.search === null ? undefined : ctx.search ?? (env.JSEARCH_API_KEY?.trim() ? {
    apiKey: env.JSEARCH_API_KEY.trim(), deadlineMs: nowMs + 60_000,
    caps: Number.isInteger(capEnv) && capEnv >= 0 ? { ...DEFAULT_CAPS.jsearch, total: capEnv } : DEFAULT_CAPS.jsearch,
  } : undefined);
  return {
    recordForward: input => forwards.recordForward({ db, env, nowMs, convId, numberHash,
      providers: providersFor('paid'), readFile }, input),
    previewAvailability: () => claims.previewAvailability(db, identity),
    claimExtraction: opts => claims.claimExtractionAttempt(db, { ...identity, ...opts }),
    releaseExtraction: opts => claims.releaseExtractionAttempt(db, { ...identity, ...opts }),
    async markPreviewUsed(result) {
      if (!await claims.markPreviewUsed(db, { ...identity, ...result })) throw new Error('Preview claim unavailable');
    },
    async transcribe(file, { pool }) {
      const bytes = await readFile(file.fileId);
      if (!bytes) return { ok: false, error: 'unavailable' };
      if (file.durationBoundSec == null) return { ok: false, error: 'format' };
      const r = await transcribeAudio(transcribersFor(pool), { bytes, mimeType: file.mimeType,
        durationBoundSeconds: file.durationBoundSec }, env);
      return r.text?.trim() ? { ok: true, text: r.text.trim() } : { ok: false,
        error: r.error === 'budget_exhausted' || r.error === 'no_provider' ? r.error : 'unavailable' };
    },
    extractCv: (parts, { pool, dataClass }) => extractCvFacts({ providers: providersFor(pool), readFile, env }, parts, { dataClass }),
    applyCorrection: (profile, correction, { pool, dataClass }) =>
      applyCvCorrection({ providers: providersFor(pool), readFile, env }, profile, correction, { dataClass }),
    async buildPreview(profile, { pool }) {
      try { return { ok: true, result: await buildFreePreview({ db, nowMs, pool, search }, profile) }; }
      catch { return { ok: false, error: 'unavailable' }; }
    },
    async priceTextAr() {
      try {
        const value: unknown = (await db.doc('sanad_config/funnel').get()).data()?.priceTextAr;
        return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 500 ? value.trim() : null;
      } catch { return null; }
    },
    moderatorActive: () => ctx.moderatorActive(), profileId: () => convId,
  };
}
