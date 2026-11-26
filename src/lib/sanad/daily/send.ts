import { createHash, randomUUID } from 'node:crypto';
import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { inWorkingHours, readAllocConfig, readSanadHolidays } from '../alloc/config';
import { authoriseSend, completeSend, releaseAllocation } from '../alloc/ledger';
import { inboxKeyFor, suppressionReadIds } from '../alloc/keys';
import { ALLOC_COL, type Allocation } from '../alloc/types';
import { applicationContentHash, prepareApplication, type ApplicationDeps, type TailoredRecord } from '../cv/application';
import { readSanadRuntimeFresh, type SanadRuntime } from '../config';
import { readCustomerKill } from '../safety/kill';
import type { Conversation } from '../funnel/store';
import { checkMx, parseMailbox, type MxDeps } from '../jobs/verify';
import { readFileForSubject } from '../storage/files';
import { sanadLog } from '../redact';
import { readDailyConfig, type DailyConfig } from './config';
import { autopilotEffective } from './autopilot-policy';
import { DIGESTS, digestIdFor, digestSkipReason } from './store';
import type { Digest } from './types';
import { DRY_SENDS, mailHash, selectMailSender, type SanadMailMessage, type SanadMailSender, type SanadSendOutcome } from './sender';

export const SEND_STATE = 'sanad_send_state';
/** Rows read per tick while looking for sendable items; maxPerRun bounds the items actually worked on. */
export const SEND_SCAN_CAP = 400;
export interface SendState {
  attempts: number; lastAttemptAtMs: number | null; ymd: string; attemptsToday: number;
  lease: { token: string; untilMs: number } | null;
}
export interface SendQueueDeps extends ApplicationDeps {
  prepare?: typeof prepareApplication;
  /** Tests inject a fake runtime as well as a fake mail sender; production still forces dry. */
  runtimeFresh?: () => Promise<SanadRuntime>;
}
/** Stable across retries and processes. A completed attempt selects the next gap. */
export function sendGapMs(convId: string, attempts: number, config: Pick<DailyConfig, 'minGapMinutes' | 'maxGapMinutes'>): number {
  const min = config.minGapMinutes * 60_000, max = config.maxGapMinutes * 60_000;
  const draw = createHash('sha256').update(JSON.stringify([convId, attempts])).digest().readUInt32BE(0);
  return min + draw % (max - min + 1);
}
export function buildMailMessage(record: TailoredRecord, to: string,
  opts: { scope: 'live' | 'test'; bytes?: Uint8Array } = { scope: 'live' }): SanadMailMessage {
  if (record.channel !== 'email' || !record.email || !record.cv || !parseMailbox(to)) throw new Error('Invalid prepared mail');
  return { applicationId: record.applicationId, to, subject: record.email.subject.text, body: record.email.body.text, scope: opts.scope,
    attachment: { fileId: record.cv.fileId, fileName: 'CV.pdf', sha256: record.cv.sha256, ...(opts.bytes ? { bytes: opts.bytes } : {}) } };
}
const stateFor = (db: Firestore, convId: string) => db.collection(SEND_STATE).doc(convId);
/** Counters are per Cairo business day: yesterday's attempts neither pace nor seed today's gaps. */
function today(s: SendState | undefined, now: number): SendState | undefined {
  return s && s.ymd !== businessYmd(now) ? { ...s, attempts: 0, attemptsToday: 0, ymd: businessYmd(now) } : s;
}
function paced(stored: SendState | undefined, convId: string, now: number, c: DailyConfig): boolean {
  const s = today(stored, now);
  return !!s && (s.attemptsToday >= 5
    || (s.lastAttemptAtMs != null && now - s.lastAttemptAtMs < sendGapMs(convId, s.attempts, c)));
}

/** Only this queue calls the mail boundary (the dry recorder, or the Gmail sender of Phase C). */
export async function runSendQueue(deps: SendQueueDeps, opts: {
  nowMs: number; sender: SanadMailSender;
  /** Required resolver: this queue never falls back to a real DNS lookup. */
  mx: MxDeps & Required<Pick<MxDeps, 'resolveMx'>>;
  holidays?: ReadonlySet<string>; budgetMs?: number;
}) {
  const { db } = deps, env = deps.env ?? process.env, started = Date.now();
  const now = deps.clock ?? (() => opts.nowMs + Date.now() - started);
  const withinBudget = () => Date.now() - started < Math.min(opts.budgetMs ?? 40_000, 40_000);
  const runtimeFresh = deps.runtimeFresh ?? (() => readSanadRuntimeFresh(env, db));
  const counts = { candidates: 0, sent: 0, dryRun: 0, skipped: 0, released: 0, needsReview: 0, failed: 0, gmailHeld: 0 };
  const config = await readDailyConfig(db);
  if (!config.enabled || !config.sendEnabled) return { status: 'send_disabled', ...counts };
  const runtime = await runtimeFresh();
  if (!runtime.enabled || runtime.killed) return { status: 'disabled', ...counts };
  const allocConfig = await readAllocConfig(db), holidays = opts.holidays ?? await readSanadHolidays(db);
  if (!inWorkingHours(now(), allocConfig, holidays)) return { status: 'outside_hours', ...counts };
  const sender = selectMailSender(db, opts.sender, runtime.dryRun, now);
  const base = db.collection(ALLOC_COL.allocations).where('state', '==', 'reserved').where('channel', '==', 'email')
    .where('approvedAtMs', '!=', null).orderBy('approvedAtMs');
  // Page past rows this tick cannot use (needs review, paced, over the day cap, already dry-sent): they keep the oldest
  // approvedAtMs, so a single first page of them would otherwise starve every later customer indefinitely.
  async function* candidates() {
    let cursor: QueryDocumentSnapshot | undefined, scanned = 0;
    while (scanned < SEND_SCAN_CAP && withinBudget()) {
      const page = await (cursor ? base.startAfter(cursor) : base).limit(100).get();
      for (const doc of page.docs) { scanned++; yield doc; }
      if (page.size < 100) return;
      cursor = page.docs[page.size - 1];
    }
  }
  let attempted = 0;
  for await (const snap of candidates()) {
    if (!withinBudget() || attempted >= config.maxPerRun) break;
    counts.candidates++;
    const a = snap.data() as Allocation, token = randomUUID(), stateRef = stateFor(db, a.convId);
    if (a.needsReview || (a.scope === 'test' && !config.testScope)) { counts.skipped++; continue; }
    // Early and cheap: a killed customer's item is not even prepared (no model spend). blocked() re-checks at the boundary.
    if (await readCustomerKill(db, a.convId)) { counts.skipped++; continue; }
    // Idempotent dry records must not repeatedly occupy the head of this customer's queue.
    if (sender.kind === 'dry' && (await db.collection(DRY_SENDS).doc(a.applicationId).get()).exists) { counts.skipped++; continue; }
    // The customer lease serializes pacing and the second daily cap across overlapping cron ticks.
    const claimed = await db.runTransaction(async tx => {
      const s = (await tx.get(stateRef)).data() as SendState | undefined;
      if ((s?.lease?.untilMs ?? 0) > now() || paced(s, a.convId, now(), config)) return false;
      tx.set(stateRef, { attempts: 0, lastAttemptAtMs: null, ymd: businessYmd(now()), attemptsToday: 0, ...today(s, now()),
        lease: { token, untilMs: now() + 5 * 60_000 } });
      return true;
    });
    if (!claimed) { counts.skipped++; continue; }
    attempted++;
    let fence: number | undefined;
    try {
      const record = await (deps.prepare ?? prepareApplication)(deps, { allocId: a.allocId, nowMs: now() });
      const digest = (await db.collection(DIGESTS).doc(digestIdFor(a.convId, a.digestYmd)).get()).data() as Digest | undefined;
      const item = digest?.items.find(i => i.applicationId === a.applicationId && i.allocId === a.allocId);
      if (!item?.contentHash || digest?.status !== 'built' || digest.convId !== a.convId
        || digest.subjectId !== record.subjectId || record.applicationId !== a.applicationId || record.convId !== a.convId) {
        counts.skipped++; continue;
      }
      if (record.contentHash !== item.contentHash) {
        await db.runTransaction(async tx => {
          const current = (await tx.get(snap.ref)).data() as Allocation | undefined;
          if (current?.state === 'reserved' && current.applicationId === a.applicationId) tx.update(snap.ref, {
            needsReview: true, reviewReason: 'content_changed_after_approval', updatedAtMs: now(),
          });
        });
        counts.needsReview++; continue;
      }
      if (record.status === 'blocked' && record.reasons.includes('review_rejected')) {
        // K3: finish a reviewer's rejection whose allocation release did not land (approved emails never expire).
        const released = await releaseAllocation(db, a.allocId, { reason: 'review_rejected', by: 'daily-send', atMs: now(), applicationId: a.applicationId });
        if (released.status === 'updated') counts.released++; else counts.skipped++;
        continue;
      }
      if (record.status !== 'ready' || record.approval?.contentHash !== record.contentHash
        || applicationContentHash(record) !== record.contentHash) { counts.skipped++; continue; }
      const mailbox = a.applyInbox ? parseMailbox(a.applyInbox) : null;
      if (!mailbox || !a.inboxKey || a.inboxKey !== inboxKeyFor(mailbox)) { counts.skipped++; continue; }
      const suppressedRefs = suppressionReadIds(a.scope, a.inboxKey).map(id => db.doc(`sanad_suppressed_inboxes/${id}`));
      const suppressedNowFn = async () => (await db.getAll(...suppressedRefs)).some(d => d.exists);
      const [mx, suppressed] = await Promise.all([checkMx(mailbox.split('@')[1], opts.mx), suppressedNowFn()]);
      if (suppressed || ['no_mx', 'null_mx', 'nxdomain'].includes(mx.reason)) {
        const released = await releaseAllocation(db, a.allocId, { reason: 'vacancy_changed', by: 'daily-send', atMs: now(), applicationId: a.applicationId });
        if (released.status === 'updated') counts.released++; else counts.skipped++;
        continue;
      }
      if (!mx.ok || !withinBudget()) { counts.skipped++; continue; }
      const conv = (await db.doc(`sanad_conversations/${a.convId}`).get()).data() as Conversation | undefined;
      if (!conv || conv.subjectId !== record.subjectId || conv.subjectId !== digest.subjectId || !record.cv) { counts.skipped++; continue; }
      const pdf = await readFileForSubject({ db, store: deps.blobStore }, record.cv.fileId, conv.subjectId);
      if (!pdf || pdf.contentType !== 'application/pdf' || mailHash(pdf.bytes) !== record.cv.sha256 || !withinBudget()) {
        counts.skipped++; continue;
      }
      const message = buildMailMessage(record, mailbox, { scope: a.scope, bytes: pdf.bytes });
      // Every switch and customer state, read uncached. Run BEFORE authoriseSend too: a failure after authorisation
      // leaves the slot authorised (day/inbox counters spent) for review, so only a flip inside that last window may.
      // 'pre' leaves STOP / erasure / consent / subscription to authoriseSend, which RELEASES the item for good.
      const blocked = async (expected: 'reserved' | 'authorised', phase: 'pre' | 'final' = 'final'): Promise<boolean> => {
        const [currentConv, currentAlloc, currentRecord, suppressedNow, barrier, subscription] = await Promise.all([
          db.doc(`sanad_conversations/${a.convId}`).get(),
          snap.ref.get(), db.doc(`sanad_tailored/${a.applicationId}`).get(), suppressedNowFn(),
          db.doc(`sanad_file_subjects/${record.subjectId}`).get(), db.doc(`sanad_subscriptions/${a.convId}`).get(),
        ]);
        const c = currentConv.data() as Conversation | undefined, current = currentAlloc.data() as Allocation | undefined;
        const latest = currentRecord.data() as TailoredRecord | undefined;
        const gateway = c?.gateway ? (await db.doc(`gateway_conversations/${c.gateway.conversationId}`).get()).data() : null;
        const sub = subscription.data();
        const [daily, freshRuntime, hours, customerKilled] = await Promise.all([readDailyConfig(db), runtimeFresh(), readAllocConfig(db),
          readCustomerKill(db, a.convId)]);
        const systemBlocked = !daily.enabled || !daily.sendEnabled || !freshRuntime.enabled || freshRuntime.killed || customerKilled
          || (sender.kind !== 'dry' && freshRuntime.dryRun) || !inWorkingHours(now(), hours, holidays)
          || (a.scope === 'test' && !daily.testScope) || !c || c.subjectId !== record.subjectId
          || suppressedNow || !!barrier.data()?.revoked
          || current?.applicationId !== a.applicationId || current.needsReview || current.approvedAtMs == null
          || (current.approvalMode === 'autopilot' && (!autopilotEffective(c.state, daily)
            || c.state.autopilot?.onAtMs == null || digest.deliveredAtMs === undefined
            || c.state.autopilot.onAtMs >= digest.deliveredAtMs
            || (c.state.autopilot.offAtMs != null && c.state.autopilot.offAtMs >= digest.createdAtMs)))
          || current.state !== expected
          || (expected === 'authorised' && (current.authFence !== fence || (current.authLeaseUntilMs ?? 0) <= now()))
          || latest?.status !== 'ready' || latest.subjectId !== record.subjectId || latest.cv?.fileId !== record.cv!.fileId
          || latest.contentHash !== record.contentHash || latest.approval?.contentHash !== record.contentHash;
        if (systemBlocked || phase === 'pre') return systemBlocked;
        return !!digestSkipReason(c!.state) || c!.state.applyConsent?.decision !== 'granted'
          || sub?.status !== 'active' || sub.endsAtMs == null || sub.endsAtMs <= now() || sub.expiredAtMs != null
          || (sub.test === true ? 'test' : 'live') !== a.scope
          || !!(c!.gateway && (!gateway || gateway.sanad?.owner !== 'sanad' || gateway.optedOut || gateway.sanad.stopped
            || gateway.sanad.stopRequestedAtMs != null || gateway.sanad.stopInboundAtMs != null
            || gateway.sanad.erasureRequestedAtMs != null || gateway.sanad.erasureInboundAtMs != null));
      };
      if (sender.kind !== 'dry') {
        if (await blocked('reserved', 'pre')) { counts.skipped++; continue; }
        // No live Gmail (never connected, disconnected, KMS or Google down): the item waits, nothing is spent.
        const ready = sender.preflight ? await sender.preflight(a.convId, a.scope) : { ok: true as const };
        if (!ready.ok) { counts.gmailHeld++; continue; }
        const auth = await authoriseSend(db, a.allocId, { owner: token, nowMs: now(), holidays });
        if (auth.status !== 'authorised') { counts.skipped++; continue; }
        fence = auth.fence;
        if (auth.applicationId !== a.applicationId || auth.applyInbox !== mailbox) { counts.skipped++; continue; }
      }
      // Persist an attempt before crossing the boundary: a crash cannot bypass pacing or the daily guard.
      const attempt = await db.runTransaction(async tx => {
        const s = (await tx.get(stateRef)).data() as SendState | undefined;
        const freshConfig = await readDailyConfig(db, tx);
        if (s?.lease?.token !== token || s.lease.untilMs <= now() || !freshConfig.enabled || !freshConfig.sendEnabled
          || paced(s, a.convId, now(), freshConfig)) return false;
        const day = today(s, now())!;
        tx.update(stateRef, { attempts: day.attempts + 1, lastAttemptAtMs: now(), ymd: day.ymd, attemptsToday: day.attemptsToday + 1 });
        return true;
      });
      if (!attempt) { counts.skipped++; continue; }
      // All switches are uncached and read again AFTER preparation, MX, blob I/O and authorization.
      if (await blocked(sender.kind === 'dry' ? 'reserved' : 'authorised')) {
        // Authorised but the transport was never called: definitely not sent, so close it now instead of leaving the
        // lease to expire into a manual review (and the day/inbox counters held until then).
        if (fence !== undefined) { await completeSend(db, a.allocId, { fence, result: 'failed_definite', nowMs: now() }); fence = undefined; }
        counts.skipped++; continue;
      }
      let outcome: SanadSendOutcome;
      try { outcome = await sender.send(a.convId, message); }
      catch { outcome = { result: 'ambiguous', code: 'sender_exception' }; }
      if (sender.kind === 'dry') {
        if (outcome.result === 'sent') counts.dryRun++; else counts.failed++;
        continue; // Dry runs never authorise, complete, consume or release a ledger slot.
      }
      await completeSend(db, a.allocId, { fence: fence!, result: outcome.result,
        ...(outcome.result === 'sent' ? { sendRef: outcome.providerRef } : {}), nowMs: now() });
      fence = undefined;
      if (outcome.result === 'sent') counts.sent++;
      else if (outcome.result === 'ambiguous') counts.needsReview++;
      else counts.failed++;
    } catch {
      counts.failed++;
      sanadLog.error('daily:send', 'queue item failed');
    } finally {
      // An interrupted authorization stays fenced for the ledger's expired-lease review.
      // Never guess about acceptance or blindly release an in-flight allocation here.
      await db.runTransaction(async tx => {
        if ((await tx.get(stateRef)).data()?.lease?.token === token) tx.update(stateRef, { lease: null });
      });
    }
  }
  return { status: withinBudget() ? 'complete' : 'partial', ...counts };
}
