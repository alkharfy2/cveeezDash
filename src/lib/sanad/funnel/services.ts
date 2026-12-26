import { readSanadPlans, priceTextAr, paymentInstructionsTextAr, paymentMethodsFor, offerTerms } from '../plans/config';
import type { FreePreviewLimits } from '../plans/types';
import { uncappedReplies } from '@/lib/gateway/sanad-reply-limit';
import type { Firestore } from 'firebase-admin/firestore';
import { DEFAULT_CAPS, type BudgetPool } from '../budget/ledger';
import { jsearchCaps, jsearchKeys } from '../sources/keyring';
import { getSanadLlmProviders, getSanadTranscribers } from '../llm/providers';
import { transcribeAudio, type SanadLlmProvider, type SanadTranscriber } from '../llm/types';
import type { SanadBlobStore } from '../storage/blob-store';
import { readFileForSubject } from '../storage/files';
import { applyCvCorrection, extractCvFacts } from './extract';
import * as claims from './preview-claim';
import * as forwards from './forwards';
import { buildFreePreview, jobRoute, shownJobs, suggestJobs, type PreviewDeps } from './preview';
import { writeDuties } from './duties';
import { readChatConfig } from './chat-config';
import { readMessage } from './reader';
import { answerCustomer } from './sales-answer';
import { matchPayment, readReceipt, unclaimedPayments } from '../plans/receipt';
import { activePlans } from '../plans/presentation';
import type { FunnelServices } from './types';
import { masterServices, type MasterRenderer } from './master-services';
import { extractPopplerText } from '../cv/pdf-poppler';
import { approvedKitsForTurn, digestIdFor, digestItemsForTurn, replyToDigest } from '../daily/store';
import { prepareApplication } from '../cv/application';
import type { Digest } from '../daily/types';
import { summaryForTurn } from '../daily/summary-store';
import { replyToDaily } from '../daily/replies';
import { readDailyConfigWithStatus, readNextListAt } from '../daily/config';
import { businessYmd } from '@/lib/tz';
import { cairoAt, isWorkingDay, readSanadHolidays } from '../alloc/config';
import { ALLOC_COL, type Allocation } from '../alloc/types';
import { gmailAvailable, gmailCommandReply } from '../gmail/commands';
import type { GmailConfig } from '../gmail/config';
import { readConnectedGmail } from '../gmail/oauth';
import { gatewayMessageRef } from '../gateway/ids';
import * as copy from './copy';

export interface FunnelLlm {
  providersFor(pool: BudgetPool): readonly SanadLlmProvider[];
  transcribersFor(pool: BudgetPool): readonly SanadTranscriber[];
}
export interface FunnelServicesContext {
  transport?: 'sim' | 'gateway';
  /** The gateway number this chat is on. */
  session?: string;
  db: Firestore; env: Record<string, string | undefined>; nowMs: number; convId: string; numberHash: string;
  subjectId: string; blobStore: SanadBlobStore; moderatorActive(): Promise<boolean>;
  llm?: FunnelLlm; search?: PreviewDeps['search'] | null;
  renderMaster?: MasterRenderer;
  gate?: typeof import('../cv/pdf-gate').checkCvPdf;
  /** Tests inject a Gmail config (loopback Google + fake KEK); undefined = read env. */
  gmail?: GmailConfig | null;
  /** The runner's current lease fences extraction reservations and same-turn consent links. */
  turnLeaseOwner?: string;
  turnId?: string;
  /** Test seam for application preparation (the stored-record fake in emulator fixtures). */
  prepare?: typeof prepareApplication;
}
export function buildFunnelServices(ctx: FunnelServicesContext): FunnelServices {
  const { db, env, nowMs, convId, numberHash, subjectId, blobStore } = ctx;
  const identity = { numberHash, convId, nowMs };
  let attemptIndex = 0;
  const startedAtMs = Date.now();
  const attemptNowMs = () => nowMs + Date.now() - startedAtMs;
  const attempts: { replacement: boolean; attemptKey?: string; released?: boolean }[] = [];
  // One lazy config read per turn, shared by claims, model/search budgets and prices.
  let plans: ReturnType<typeof readSanadPlans> | undefined;
  const readPlans = () => plans ??= readSanadPlans(db);
  const freeLimits = async (pool: BudgetPool) => pool === 'free' ? (await readPlans()).freePreview : undefined;
  const budgetFor = (pool: BudgetPool, limits?: FreePreviewLimits) => ({ db, pool, nowMs, clock: attemptNowMs,
    ...(limits ? { caps: { ...DEFAULT_CAPS.llm, freePool: limits.llmMonthlyMicroUsd } } : {}) });
  const providersFor = (pool: BudgetPool, limits?: FreePreviewLimits) => ctx.llm
    ? ctx.llm.providersFor(pool) : getSanadLlmProviders(env, budgetFor(pool, limits));
  const transcribersFor = (pool: BudgetPool, limits?: FreePreviewLimits) => ctx.llm
    ? ctx.llm.transcribersFor(pool) : getSanadTranscribers(env, budgetFor(pool, limits));
  /** The number behind the chat. WhatsApp may hide it, and the simulator has none. */
  const customerPhone = async (): Promise<string | null> => {
    const chat = ctx.transport === 'gateway' ? (await db.doc(`sanad_conversations/${convId}`).get()).data()?.gateway?.conversationId : null;
    const phone = chat ? (await db.doc(`gateway_conversations/${chat}`).get()).data()?.clientPhone : null;
    return typeof phone === 'string' && phone ? phone : null;
  };
  const readFile = async (id: string) => (await readFileForSubject({ db, store: blobStore }, id, subjectId))?.bytes ?? null;
  const apiKeys = jsearchKeys(env);
  const search = ctx.search === null ? undefined : ctx.search ?? (apiKeys.length ? {
    apiKeys, deadlineMs: nowMs + 60_000,
    caps: jsearchCaps(env, apiKeys),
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
        && (pending.kind === 'erasure' ? [copy.CONFIRM_ERASURE, copy.CONFIRM_ERASURE_AGAIN] : [copy.CONFIRM_STOP]).includes(question.text)
        && (!quotedRef || !!question.providerMessageId
          && quotedRef === gatewayMessageRef(question.session, question.providerMessageId, env));
    },
    gmailCommand: (kind, applyConsent) => gmailCommandReply(db, convId, kind, { nowMs, env,
      ...(ctx.gmail !== undefined ? { config: ctx.gmail } : {}),
      ...(applyConsent && ctx.turnLeaseOwner ? { applyConsentTurn: { consent: applyConsent, leaseOwner: ctx.turnLeaseOwner, subjectId } } : {}) }),
    gmailConnected: async () => {
      return !!await readConnectedGmail(db, convId, subjectId);
    },
    gmailAvailable: () => ctx.gmail !== undefined ? !!ctx.gmail : gmailAvailable(env),
    nextListTime: atMs => readNextListAt(db, atMs, { reservedOn: async ymd => !(await db.collection(ALLOC_COL.allocations)
      .where('convId', '==', convId).where('digestYmd', '==', ymd).limit(1).get()).empty }),
    listPreparing: async atMs => {
      const today = businessYmd(atMs);
      const [{ config, valid }, holidays] = await Promise.all([readDailyConfigWithStatus(db), readSanadHolidays(db)]);
      if (!valid || !isWorkingDay(today, holidays) || atMs < cairoAt(today, config.digestAtLocal)) return false;
      const digest = (await db.doc(`sanad_digests/${digestIdFor(convId, today)}`).get()).data() as Digest | undefined;
      if (digest?.deliveredAtMs != null || digest && digest.subjectId !== subjectId) return false;
      const rows = await db.collection(ALLOC_COL.allocations).where('convId', '==', convId).where('digestYmd', '==', today).limit(20).get();
      return rows.docs.some(row => { const a = row.data() as Allocation;
        return a.state === 'reserved' && a.digestDeliveredAtMs == null && a.ackDeadlineMs > atMs; });
    },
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
    previewDeliveryFailed: () => claims.previewDeliveryFailed(db, identity),
    claimExtraction: async opts => {
      const attempt = { ...opts, ...(ctx.turnId ? { attemptKey: claims.extractionAttemptKey(ctx.turnId, attemptIndex++) } : {}) };
      const result = await claims.claimExtractionAttempt(db, { ...identity, ...attempt, nowMs: attemptNowMs(), leaseOwner: ctx.turnLeaseOwner }, (await readPlans()).freePreview);
      if (result.ok) attempts.push(attempt);
      return result;
    },
    releaseExtraction: opts => {
      const attempt = attempts.slice().reverse().find(a => a.replacement === opts.replacement && !a.released);
      if (ctx.turnId && !attempt) return Promise.resolve();
      if (attempt) attempt.released = true;
      return claims.releaseExtractionAttempt(db, { ...identity, ...opts, nowMs: attemptNowMs(), attemptKey: attempt?.attemptKey, leaseOwner: ctx.turnLeaseOwner });
    },
    async markPreviewUsed() {
      const claim = (await db.collection(claims.SANAD_PREVIEWS_COLLECTION).doc(numberHash).get()).data();
      if (claim?.convId !== convId || !['claimed', 'none'].includes(claim.status)
        && !(claim.status === 'shown' && !claim.pendingEntryId)) throw new Error('Preview claim unavailable');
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
    extractCv: async (parts, { pool, dataClass }) => extractCvFacts({ providers: providersFor(pool, await freeLimits(pool)), readFile, env, nowMs: ctx.nowMs }, parts, { dataClass }),
    applyCorrection: async (profile, correction, { pool, dataClass }) =>
      applyCvCorrection({ providers: providersFor(pool, await freeLimits(pool)), readFile, env, nowMs: ctx.nowMs }, profile, correction, { dataClass }),
    suggestJobs: (query, who, guide) => suggestJobs(db, convId, nowMs, query, who, guide),
    applyRoute: vacancyId => jobRoute(db, convId, vacancyId),
    customerPhone,
    async writeDuties(job, { pool }) {
      return writeDuties({ providers: providersFor(pool, await freeLimits(pool)), env }, job);
    },
    async readTurn(input, { pool, dataClass }) {
      // Asked every time: the switch stops the reading for those who started with it as well.
      if (!(await readChatConfig(db)).reads) return null;
      return readMessage({ providers: providersFor(pool, await freeLimits(pool)), env }, input, { dataClass });
    },
    async answerQuestion({ question, step, customer, vacancyIds, track, returning, history, early }, { pool, dataClass }) {
      const [config, jobs] = await Promise.all([readPlans(), shownJobs(db, convId, vacancyIds)]);
      const offer = returning ? null : offerTerms(config, track), renewal = /تجديد|عميل سابق/u;
      const listed = (priceTextAr(config, track, returning) ?? '').split('\n').map(line => line.replace(/^• /u, '').trim()).filter(Boolean);
      // A first customer never hears the returning price from the model, and a returning one hears only that.
      const prices = offer ? copy.offerFactsAr(offer) : listed.filter(line => !line.includes('جنيه') || renewal.test(line) === (returning && listed.some(l => renewal.test(l))));
      const providers = providersFor(pool, await freeLimits(pool));
      // Before the consent only the provider that reads the messages: one place their words go to, and the cheap one.
      return answerCustomer({ providers: early ? providers.filter(p => p.id === 'anthropic' || p.testOnly) : providers, env },
        { question, step, customer, jobs, facts: [...copy.SALES_FACTS, ...prices], history }, { dataClass, splitKey: convId, ...(early ? { timeoutMs: 15_000 } : {}) });
    },
    async buildPreview(profile, { pool, remoteOnly, avoid }) {
      try {
        const limits = await freeLimits(pool);
        const caps = search?.caps ?? DEFAULT_CAPS.jsearch;
        const previewSearch = search && limits ? { ...search, caps: { ...caps,
          freePool: Math.min(caps.total, limits.jsearchMonthlyRequests) } } : search;
        return { ok: true, result: await buildFreePreview({ db, nowMs, pool, convId, remoteOnly, avoid, search: previewSearch }, profile) };
      }
      catch { return { ok: false, error: 'unavailable' }; }
    },
    async priceTextAr(track, subscribedBefore) {
      try { return priceTextAr(await readPlans(), track, subscribedBefore); } catch { return null; }
    },
    async offerTerms(track) { return offerTerms(await readPlans(), track); },
    async paymentInstructionsAr(track, subscribedBefore, headline) {
      return paymentInstructionsTextAr(await readPlans(), track, subscribedBefore, headline);
    },
    readReceipt: (file, kind) => readReceipt({ providers: providersFor('paid'), readFile, env, nowMs }, file, kind),
    async transferSeen(track, subscribedBefore, sinceMs) {
      if (ctx.transport !== 'gateway' || !track) return false;
      const phone = await customerPhone();
      if (!phone) return false;
      const prices = new Set(activePlans(await readPlans(), false, subscribedBefore).flatMap(p => p.track === track && p.priceEgp !== null ? [p.priceEgp] : []));
      return matchPayment(null, await unclaimedPayments(db, sinceMs, nowMs), { phone, prices, sentAtMs: null }).kind === 'confirmed';
    },
    async paymentMethods(track, subscribedBefore) { return paymentMethodsFor(await readPlans(), track, subscribedBefore); },
    moderatorActive: () => ctx.moderatorActive(), profileId: () => convId,
    // Owner 2026-12-24: «مفيش حد» — on Sanad's own number nobody takes a chat over, so a hand-off there is silence.
    staffAnswers: () => !uncappedReplies(ctx.session),
  };
}
