import { readSanadPlans, priceTextAr, paymentInstructionsTextAr } from '../plans/config';
import type { FreePreviewLimits } from '../plans/types';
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
import { masterServices, type MasterRenderer } from './master-services';
import { extractPopplerText } from '../cv/pdf-poppler';
import { approvedKitsForTurn, digestItemsForTurn, replyToDigest } from '../daily/store';
import { prepareApplication } from '../cv/application';
import type { Digest } from '../daily/types';
import { summaryForTurn } from '../daily/summary-store';
import { replyToDaily } from '../daily/replies';
import { readNextDigestAt } from '../daily/config';
import { gmailAvailable, gmailCommandReply } from '../gmail/commands';
import type { GmailConfig } from '../gmail/config';
import { readGmailToken } from '../gmail/oauth';
import { gatewayMessageRef } from '../gateway/ids';
import * as copy from './copy';

export interface FunnelLlm {
  providersFor(pool: BudgetPool): readonly SanadLlmProvider[];
  transcribersFor(pool: BudgetPool): readonly SanadTranscriber[];
}
export interface FunnelServicesContext {
  transport?: 'sim' | 'gateway';
  db: Firestore; env: Record<string, string | undefined>; nowMs: number; convId: string; numberHash: string;
  subjectId: string; blobStore: SanadBlobStore; moderatorActive(): Promise<boolean>;
  llm?: FunnelLlm; search?: PreviewDeps['search'] | null;
  renderMaster?: MasterRenderer;
  gate?: typeof import('../cv/pdf-gate').checkCvPdf;
  /** Tests inject a Gmail config (loopback Google + fake KEK); undefined = read env. */
  gmail?: GmailConfig | null;
  /** The runner's currently held turn lease, used only to issue the same-turn consent link. */
  turnLeaseOwner?: string;
  /** Test seam for application preparation (the stored-record fake in emulator fixtures). */
  prepare?: typeof prepareApplication;
}
export function buildFunnelServices(ctx: FunnelServicesContext): FunnelServices {
  const { db, env, nowMs, convId, numberHash, subjectId, blobStore } = ctx;
  const identity = { numberHash, convId, nowMs };
  // One lazy config read per turn, shared by claims, model/search budgets and prices.
  let plans: ReturnType<typeof readSanadPlans> | undefined;
  const readPlans = () => plans ??= readSanadPlans(db);
  const freeLimits = async (pool: BudgetPool) => pool === 'free' ? (await readPlans()).freePreview : undefined;
  const budgetFor = (pool: BudgetPool, limits?: FreePreviewLimits) => ({ db, pool, nowMs,
    ...(limits ? { caps: { ...DEFAULT_CAPS.llm, freePool: limits.llmMonthlyMicroUsd } } : {}) });
  const providersFor = (pool: BudgetPool, limits?: FreePreviewLimits) => ctx.llm
    ? ctx.llm.providersFor(pool) : getSanadLlmProviders(env, budgetFor(pool, limits));
  const transcribersFor = (pool: BudgetPool, limits?: FreePreviewLimits) => ctx.llm
    ? ctx.llm.transcribersFor(pool) : getSanadTranscribers(env, budgetFor(pool, limits));
  const readFile = async (id: string) => (await readFileForSubject({ db, store: blobStore }, id, subjectId))?.bytes ?? null;
  const capEnv = Number(env.SANAD_JSEARCH_MONTHLY_CAP);
  const search = ctx.search === null ? undefined : ctx.search ?? (env.JSEARCH_API_KEY?.trim() ? {
    apiKey: env.JSEARCH_API_KEY.trim(), deadlineMs: nowMs + 60_000,
    caps: Number.isInteger(capEnv) && capEnv >= 0 ? { ...DEFAULT_CAPS.jsearch, total: capEnv } : DEFAULT_CAPS.jsearch,
  } : undefined);
  return {
    async controlQuestionDelivered(pending, atMs, quotedRef) {
      if (ctx.transport === 'sim') return !quotedRef && atMs > pending.atMs;
      // The dispatcher/ack handler already persists delivery on this exact reply.
      // One targeted read only on an affirmative reply; queued/failed questions cannot authorize a control.
      const question = (await db.collection('sanad_outbox').doc(`${convId}_${pending.inboundId}_0`).get()).data();
      return !!question && question.convId === convId && question.kind === 'reply'
        && question.status === 'sent' && question.ack?.level >= 2
        && question.ack.atMs < atMs && question.turnKey === pending.inboundId
        && question.text === (pending.kind === 'erasure' ? copy.CONFIRM_ERASURE : copy.CONFIRM_STOP)
        && (!quotedRef || !!question.providerMessageId
          && quotedRef === gatewayMessageRef(question.session, question.providerMessageId, env));
    },
    gmailCommand: (kind, applyConsent) => gmailCommandReply(db, convId, kind, { nowMs, env,
      ...(ctx.gmail !== undefined ? { config: ctx.gmail } : {}),
      ...(applyConsent && ctx.turnLeaseOwner ? { applyConsentTurn: { consent: applyConsent, leaseOwner: ctx.turnLeaseOwner, subjectId } } : {}) }),
    gmailConnected: async () => {
      const token = await readGmailToken(db, convId);
      return token?.status === 'connected' && token.subjectId === subjectId;
    },
    gmailAvailable: () => ctx.gmail !== undefined ? !!ctx.gmail : gmailAvailable(env),
    nextListTime: atMs => readNextDigestAt(db, atMs),
    summary: id => summaryForTurn(db, convId, id, nowMs),
    replyToDaily: (text, inboundAtMs, inboundId, quotedRef) => replyToDaily(db, convId, text, { nowMs, inboundAtMs, inboundId, quotedRef, env }),
    digestItems: digestId => digestItemsForTurn(db, convId, digestId, nowMs),
    digestReconnect: async digestId => {
      const d = (await db.doc(`sanad_digests/${digestId}`).get()).data() as Digest | undefined;
      return d?.convId === convId && d.subjectId === subjectId && d.status === 'built' ? d.gmailReconnect ?? null : null;
    },
    replyToDigest: (selection, inboundAtMs, quotedRef) => replyToDigest(db, convId, selection, { nowMs, inboundAtMs, quotedRef }),
    digestDelayed: async digestId => {
      const digest = (await db.doc(`sanad_digests/${digestId}`).get()).data() as Digest | undefined;
      return !!digest && digest.convId === convId && digest.subjectId === subjectId
        && digest.status === 'skipped' && digest.reason === 'awaiting_translation';
    },
    approvedKits: () => approvedKitsForTurn(db, convId, { nowMs, subjectId,
      prepare: allocId => (ctx.prepare ?? prepareApplication)({ db, blobStore, env, providers: providersFor('paid') }, { allocId, nowMs }) }),
    ...masterServices(ctx, () => ({ providers: providersFor('paid'), readFile, env,
      pdfSourceText: bytes => extractPopplerText(bytes, { env }) })),
    recordForward: input => forwards.recordForward({ db, env, nowMs, convId, numberHash,
      providers: providersFor('paid'), readFile }, input),
    previewAvailability: () => claims.previewAvailability(db, identity),
    claimExtraction: async opts => claims.claimExtractionAttempt(db, { ...identity, ...opts }, (await readPlans()).freePreview),
    releaseExtraction: opts => claims.releaseExtractionAttempt(db, { ...identity, ...opts }),
    async markPreviewUsed(result) {
      if (!await claims.markPreviewUsed(db, { ...identity, ...result })) throw new Error('Preview claim unavailable');
    },
    async transcribe(file, { pool }) {
      const bytes = await readFile(file.fileId);
      if (!bytes) return { ok: false, error: 'unavailable' };
      if (file.durationBoundSec == null) return { ok: false, error: 'format' };
      const r = await transcribeAudio(transcribersFor(pool, await freeLimits(pool)), { bytes, mimeType: file.mimeType,
        durationBoundSeconds: file.durationBoundSec }, env);
      return r.text?.trim() ? { ok: true, text: r.text.trim() } : { ok: false,
        error: r.error === 'budget_exhausted' || r.error === 'no_provider' ? r.error : 'unavailable' };
    },
    extractCv: async (parts, { pool, dataClass }) => extractCvFacts({ providers: providersFor(pool, await freeLimits(pool)), readFile, env }, parts, { dataClass }),
    applyCorrection: async (profile, correction, { pool, dataClass }) =>
      applyCvCorrection({ providers: providersFor(pool, await freeLimits(pool)), readFile, env }, profile, correction, { dataClass }),
    async buildPreview(profile, { pool }) {
      try {
        const limits = await freeLimits(pool);
        const caps = search?.caps ?? DEFAULT_CAPS.jsearch;
        const previewSearch = search && limits ? { ...search, caps: { ...caps,
          freePool: Math.min(caps.total, limits.jsearchMonthlyRequests) } } : search;
        return { ok: true, result: await buildFreePreview({ db, nowMs, pool, convId, search: previewSearch }, profile) };
      }
      catch { return { ok: false, error: 'unavailable' }; }
    },
    async priceTextAr(track) {
      try { return priceTextAr(await readPlans(), track); } catch { return null; }
    },
    async paymentInstructionsAr(track) {
      return paymentInstructionsTextAr(await readPlans(), track);
    },
    moderatorActive: () => ctx.moderatorActive(), profileId: () => convId,
  };
}
