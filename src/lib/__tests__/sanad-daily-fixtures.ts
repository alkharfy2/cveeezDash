import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '../tz';
import { cairoAt, DEFAULT_ALLOC_CONFIG } from '../sanad/alloc/config';
import { reserveAllocation } from '../sanad/alloc/ledger';
import type { Allocation } from '../sanad/alloc/types';
import { applicationContentHash, type TailoredRecord } from '../sanad/cv/application';
import { readSanadRuntimeFresh } from '../sanad/config';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { runSendQueue, type SendQueueDeps, type SendState } from '../sanad/daily/send';
import { mailHash, type SanadMailMessage, type SanadMailSender, type SanadSendOutcome } from '../sanad/daily/sender';
import { digestIdFor, digestItem, replyToDigest } from '../sanad/daily/store';
import type { Digest, Summary } from '../sanad/daily/types';
import { ensureConversation } from '../sanad/funnel/store';
import { initialFunnelState } from '../sanad/funnel/engine';
import { emptySubscription } from '../sanad/plans/subscription';
import type { Subscription } from '../sanad/plans/types';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { storeFile } from '../sanad/storage/files';
import type { MxDeps } from '../sanad/jobs/verify';
import { runSummaries } from '../sanad/daily/summary';
import { summaryIdFor } from '../sanad/daily/summary-store';
import { runFunnelTurn } from '../sanad/funnel/runner';
import { conversationIdFor, numberHashFor } from '../sanad/funnel/ids';
import type { DispatchDeps } from '../sanad/gateway/dispatch';

export const DAY = 86_400_000, session = 'synthetic-summary-session';
export const env = { NODE_ENV: 'test', SANAD_ENABLED: 'true', SANAD_ID_PEPPER: 'synthetic-summary-pepper-'.repeat(3), SANAD_GATEWAY_SESSIONS: session, SANAD_FILE_LINK_KEY: Buffer.alloc(32, 7).toString('base64') };
export const runtime = { enabled: true, killed: false, dryRun: true };
export async function dailyFixture(db: Firestore, ymd = '2026-11-23', options: { realDigests?: boolean; dynamicDay?: boolean } = {}) {
  const start = cairoAt(ymd, '10:00'), evening = cairoAt(ymd, '19:00');
  let serial = 0, nowMs = start;
  const id = () => `synthetic-${++serial}`;
  const blobStore = memoryBlobStore(), sent: { convId: string; message: SanadMailMessage; atMs: number }[] = [], prepared: string[] = [];
  let outcome: SanadSendOutcome = { result: 'sent', providerRef: 'fake-provider' };
  const sender: SanadMailSender = { kind: 'gmail', async send(convId, message, authorise) { if (!await authorise()) return { result: 'aborted', code: 'fake_authorisation_refused' }; sent.push({ convId, message, atMs: nowMs }); return outcome; } };
  const mx: MxDeps & Required<Pick<MxDeps, 'resolveMx'>> = {
    resolveMx: async () => [{ exchange: 'fake-mx.example.test', priority: 10 }], now: () => new Date(nowMs), timeoutMs: 5,
  };
  const deps: SendQueueDeps = { db, env, blobStore, clock: () => nowMs,
    runtimeFresh: async () => ({ ...await readSanadRuntimeFresh(env, db), dryRun: false }),
    prepare: async (_deps, { allocId }) => {
      prepared.push(allocId);
      const a = (await db.doc(`sanad_allocations/${allocId}`).get()).data() as Allocation;
      return (await db.doc(`sanad_tailored/${a.applicationId}`).get()).data() as TailoredRecord;
    },
  };
  await db.doc('sanad_config/daily').set({ ...DEFAULT_DAILY_CONFIG, enabled: true, sendEnabled: true });
  await db.doc('sanad_config/alloc').set({ ...DEFAULT_ALLOC_CONFIG, enabled: true, perCustomerDayReservations: 10 });
  async function customer() {
    const chatKey = id(), numberKey = id(), convId = conversationIdFor('gateway', chatKey, env), gatewayId = id();
    const c = await ensureConversation(db, { convId, transport: 'gateway', numberHash: numberHashFor(numberKey, env), nowMs, synthetic: true,
      gateway: { conversationId: gatewayId, session } });
    await db.doc(`gateway_conversations/${gatewayId}`).set({ clientPhone: '+201001234567', sanad: {
      owner: 'sanad', seq: 1, reason: 'moderator_transfer', decidedBy: 'staff', sinceMs: nowMs - 1000, protected: true } });
    await db.doc(`gateway_sessions/${session}`).set({ status: 'WORKING' });
    await db.doc(`sanad_gateway_sessions/${session}`).set({ mode: 'transfer_only' });
    const sub: Subscription = { ...emptySubscription({ convId, transport: 'gateway', gatewayConversationId: gatewayId, session, sim: null, test: false }, nowMs),
      status: 'active', track: 'engineering', startedAtMs: nowMs - DAY, endsAtMs: nowMs + 100 * DAY,
      periods: [{ activationId: id(), planId: null, priceEgp: null, startMs: nowMs - DAY, endMs: nowMs + 100 * DAY,
        kind: 'new', by: 'test', guarantee: { type: 'email_sends', target: 30, count: 0, approvedSends: 0, interviewReported: false } }] };
    await db.doc(`sanad_subscriptions/${convId}`).set(sub);
    await db.doc(`sanad_conversations/${convId}`).update({ state: { ...initialFunnelState({ nowMs, synthetic: true }),
      owner: 'sanad', stage: 'active', profileConfirmedAtMs: nowMs,
      consent: { version: 'test', atMs: nowMs, inboundId: id(), reply: '1' }, paid: { activationId: id(), by: 'staff', atMs: nowMs },
      master: { status: 'approved', hash: 'synthetic-master', version: 1, failures: 0, editRounds: 0 },
      profile: { track: 'engineering', roleIds: ['eng_civil'], years: 4, cityText: 'القاهرة', governorate: 'cairo', metro: 'greater_cairo',
        gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], skills: ['autocad'],
        currentEmployer: null, summaryAr: 'عميل تجريبي', facts: [] },
      applyConsent: { decision: 'granted', version: 'test', atMs: nowMs, inboundId: id(), reply: '1' },
    } });
    await db.doc(`sanad_cv_masters/${convId}`).set({ convId, subjectId: c.subjectId, status: 'approved',
      current: { hash: 'synthetic-master', clauses: [] }, approval: { hash: 'synthetic-master' } });
    return { convId, subjectId: c.subjectId, chatKey, numberKey, gatewayId,
      ref: db.doc(`sanad_conversations/${convId}`), summaryRef: db.doc(`sanad_summaries/${summaryIdFor(convId, ymd)}`),
      gateway: { gatewayConversationId: gatewayId, session, workId: null, messageDocId: null, storedFileId: null } };
  }
  async function offer(existing?: Awaited<ReturnType<typeof customer>>, approved = true, channel: 'email' | 'kit' = 'email', overrides: { inbox?: string; holidays?: ReadonlySet<string> } = {}) {
    const c = existing ?? await customer();
    const offerDay = options.dynamicDay ? businessYmd(nowMs) : ymd;
    const vacancyId = id(), sourcePostingId = id(), employerId = id();
    const member = channel === 'email' ? { disposition: 'email_auto', channel: 'email' } : { disposition: 'kit', channel: 'site' };
    await db.doc(`sanad_employers/${employerId}`).set({ provisional: false });
    await db.doc(`sanad_vacancies/${vacancyId}`).set({ employerId, roleId: 'eng_civil', track: 'engineering', eligible: true,
      earliestMs: nowMs, governorate: 'cairo', metro: 'greater_cairo', seniority: 'mid_3_5', skills: ['autocad'],
      employerNameKeys: ['synthetic employer'], requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false,
        nationalities: null, minYears: 1, maxYears: 5, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] },
      eligibleEmail: channel === 'email', eligibleKit: channel === 'kit', ambiguousIdentity: false, confidential: false, members: { [sourcePostingId]: member } });
    await db.doc(`sanad_postings/${sourcePostingId}`).set({ ...member, vacancyId, dataClass: 'public', applyEmail: overrides.inbox ?? `hr@${employerId}.test`,
      applyUrl: 'https://example.test/apply', updatedAtMs: nowMs, title: 'Synthetic role', employerName: 'Synthetic employer', city: 'Cairo' });
    if (channel === 'email') {
      const grant = db.doc('sanad_oauth_tokens/' + c.convId);
      if (!(await grant.get()).exists) await grant.set({ status: 'connected', subjectId: c.subjectId });
    }
    const r = await reserveAllocation(db, { ...c, vacancyId, sourcePostingId, channel, score: 90, tieBreak: c.convId,
      policyVersion: 'test', runId: 'test', nowMs, holidays: overrides.holidays });
    assert(r.status === 'reserved');
    const a = (await db.doc(`sanad_allocations/${r.allocId}`).get()).data() as Allocation;
    const pdf = new TextEncoder().encode(`%PDF-synthetic-${a.applicationId}`);
    const file = await storeFile({ db, store: blobStore }, { kind: 'pdf', subjectKey: c.subjectId, bytes: pdf, contentType: 'application/pdf' });
    assert(file.fileId && !file.error);
    const record: TailoredRecord = { applicationId: a.applicationId, allocId: a.allocId, allocVersion: a.version, convId: c.convId, subjectId: c.subjectId,
      scope: a.scope, channel, postingId: sourcePostingId, vacancyId, status: 'ready', contentHash: '', approval: null,
      masterVersion: 1, masterHash: 'synthetic-master', briefTextHash: 'synthetic-brief', selectionHash: 'synthetic-selection',
      validation: { validatorVersion: 'fake', ok: true, violations: [], atMs: nowMs }, coverage: { before: null, after: null },
      reasons: [], needsAnswer: [], reviewReasons: [], inputHash: 'synthetic-input', createdAtMs: nowMs, updatedAtMs: nowMs,
      email: { subject: { text: 'Synthetic exact subject', segments: [] }, body: { text: 'Synthetic exact body', segments: [] }, words: 3 }, kit: channel === 'kit' ? { cover: { text: 'Synthetic cover', segments: [] }, applyUrl: 'https://example.test/apply' } : null,
      cv: { fileId: file.fileId, sha256: mailHash(pdf), pages: 1, lang: 'en', gate: { ok: true } as NonNullable<TailoredRecord['cv']>['gate'] },
    };
    record.contentHash = applicationContentHash(record);
    await db.doc(`sanad_tailored/${a.applicationId}`).set(record);
    const digestRef = db.doc(`sanad_digests/${digestIdFor(c.convId, offerDay)}`);
    if (!options.realDigests) {
      const prior = (await digestRef.get()).data() as Digest | undefined;
      const items = [...(prior?.items ?? []), digestItem(a, { title: 'Synthetic role' }, (prior?.items.length ?? 0) + 1, false, record.contentHash)];
      await digestRef.set({ convId: c.convId, ymd: offerDay, subjectId: c.subjectId, createdAtMs: start - 1000,
        turnCommittedAtMs: start - 500, messageRef: 'synthetic-dispatched-digest', status: 'built', items });
      if (approved) {
        const reply = await replyToDigest(db, c.convId, { kind: 'numbers', numbers: [items.length] }, { nowMs, inboundAtMs: nowMs });
        assert(reply.kind === 'result'); assert.deepEqual(reply.approved, [items.length]);
      }
    }
    return { ...c, a, record, digestRef, pdf };
  }
  return { db, deps, blobStore, sender, mx, sent, prepared, customer, offer, ymd, start, evening,
    setClock: (atMs: number) => { nowMs = atMs; },
    summaries: (atMs = evening, options: Partial<Parameters<typeof runSummaries>[1]> = {}) => runSummaries({ ...deps, runtime }, { nowMs: atMs, ...options }),
    summary: async (convId: string) => (await db.doc(`sanad_summaries/${summaryIdFor(convId, ymd)}`).get()).data() as Summary,
    // DECISIONS #83: an approval turn prepares kits itself, so it must use the same stored-record fake as the cron paths.
    send: (c: Awaited<ReturnType<typeof customer>>, text: string, atMs = evening + 60_000, inboundId = id()) => runFunnelTurn({ db, blobStore, env, runtime, nowMs: atMs, prepare: deps.prepare }, {
      transport: 'gateway', chatKey: c.chatKey, numberKey: c.numberKey, gateway: c.gateway,
      input: { kind: 'inbound', adLead: false, message: { id: inboundId, atMs, kind: 'text', text, file: null } } }),
    dispatch: (atMs = evening + 60_000) => ({ db, env, now: () => atMs, sleep: async () => {}, runtimeFresh: async () => runtime,
      claimSlot: async () => { throw new Error('dry dispatch must not claim'); }, recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
      send: async () => { throw new Error('dry dispatch must not send'); } } as DispatchDeps),
    setOutcome: (value: SanadSendOutcome) => { outcome = value; },
    run: (atMs = nowMs, options: Partial<Parameters<typeof runSendQueue>[1]> = {}) => {
      nowMs = atMs; return runSendQueue(deps, { nowMs, sender, mx, ...options });
    },
    allocation: async (allocId: string) => (await db.doc(`sanad_allocations/${allocId}`).get()).data() as Allocation,
    sendState: async (convId: string) => (await db.doc(`sanad_send_state/${convId}`).get()).data() as SendState,
  };
}
