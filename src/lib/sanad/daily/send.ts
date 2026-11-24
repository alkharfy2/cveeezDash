import { createHash, randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { inWorkingHours, readAllocConfig } from '../alloc/config';
import { authoriseSend, completeSend, releaseAllocation } from '../alloc/ledger';
import { inboxKeyFor } from '../alloc/keys';
import { ALLOC_COL, type Allocation } from '../alloc/types';
import { applicationContentHash, prepareApplication, type ApplicationDeps, type TailoredRecord } from '../cv/application';
import { readSanadRuntimeFresh, type SanadRuntime } from '../config';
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
export function buildMailMessage(record: TailoredRecord, to: string): SanadMailMessage {
  if (record.channel !== 'email' || !record.email || !record.cv || !parseMailbox(to)) throw new Error('Invalid prepared mail');
  return { applicationId: record.applicationId, to, subject: record.email.subject.text, body: record.email.body.text,
    attachment: { fileId: record.cv.fileId, fileName: 'CV.pdf', sha256: record.cv.sha256 } };
}
const stateFor = (db: Firestore, convId: string) => db.collection(SEND_STATE).doc(convId);
function paced(s: SendState | undefined, convId: string, now: number, c: DailyConfig): boolean {
  return !!s && ((s.ymd === businessYmd(now) && s.attemptsToday >= 5)
    || (s.lastAttemptAtMs != null && now - s.lastAttemptAtMs < sendGapMs(convId, s.attempts, c)));
}

/** Only this queue calls the mail boundary. No Gmail implementation exists until Phase C. */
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
  const counts = { candidates: 0, sent: 0, dryRun: 0, skipped: 0, released: 0, needsReview: 0, failed: 0 };
  const config = await readDailyConfig(db);
  if (!config.enabled || !config.sendEnabled) return { status: 'send_disabled', ...counts };
  const runtime = await runtimeFresh();
  if (!runtime.enabled || runtime.killed) return { status: 'disabled', ...counts };
  const allocConfig = await readAllocConfig(db);
  if (!inWorkingHours(now(), allocConfig, opts.holidays)) return { status: 'outside_hours', ...counts };
  const sender = selectMailSender(db, opts.sender, env, runtime.dryRun, now);
  const page = await db.collection(ALLOC_COL.allocations).where('state', '==', 'reserved').where('channel', '==', 'email')
    .where('approvedAtMs', '!=', null).orderBy('approvedAtMs').limit(config.maxPerRun).get();
  for (const snap of page.docs) {
    if (!withinBudget()) break;
    counts.candidates++;
    const a = snap.data() as Allocation, token = randomUUID(), stateRef = stateFor(db, a.convId);
    if (a.needsReview || (a.scope === 'test' && !config.testScope)) { counts.skipped++; continue; }
    // The customer lease serializes pacing and the second daily cap across overlapping cron ticks.
    const claimed = await db.runTransaction(async tx => {
      const s = (await tx.get(stateRef)).data() as SendState | undefined;
      if ((s?.lease?.untilMs ?? 0) > now() || paced(s, a.convId, now(), config)) return false;
      tx.set(stateRef, { attempts: 0, lastAttemptAtMs: null, ymd: businessYmd(now()), attemptsToday: 0, ...s,
        lease: { token, untilMs: now() + 5 * 60_000 } });
      return true;
    });
    if (!claimed) { counts.skipped++; continue; }
    let fence: number | undefined;
    try {
      // Idempotent dry records must not repeatedly occupy the head of this customer's queue.
      if (sender.kind === 'dry' && (await db.collection(DRY_SENDS).doc(a.applicationId).get()).exists) { counts.skipped++; continue; }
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
      if (record.status !== 'ready' || record.approval?.contentHash !== record.contentHash
        || applicationContentHash(record) !== record.contentHash) { counts.skipped++; continue; }
      const mailbox = a.applyInbox ? parseMailbox(a.applyInbox) : null;
      if (!mailbox || !a.inboxKey || a.inboxKey !== inboxKeyFor(mailbox)) { counts.skipped++; continue; }
      const suppressedRef = db.doc(`sanad_suppressed_inboxes/${a.inboxKey}`);
      const [mx, suppressed] = await Promise.all([checkMx(mailbox.split('@')[1], opts.mx), suppressedRef.get()]);
      if (suppressed.exists || ['no_mx', 'null_mx', 'nxdomain'].includes(mx.reason)) {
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
      const message = buildMailMessage(record, mailbox);
      if (sender.kind !== 'dry') {
        const auth = await authoriseSend(db, a.allocId, { owner: token, nowMs: now(), holidays: opts.holidays });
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
        tx.update(stateRef, { attempts: s.attempts + 1, lastAttemptAtMs: now(), ymd: businessYmd(now()),
          attemptsToday: (s.ymd === businessYmd(now()) ? s.attemptsToday : 0) + 1 });
        return true;
      });
      if (!attempt) { counts.skipped++; continue; }
      // All switches are uncached and read AFTER preparation, MX, blob I/O and authorization.
      const [currentConv, currentAlloc, currentRecord, suppressedNow, barrier, subscription] = await Promise.all([
        db.doc(`sanad_conversations/${a.convId}`).get(),
        snap.ref.get(), db.doc(`sanad_tailored/${a.applicationId}`).get(), suppressedRef.get(),
        db.doc(`sanad_file_subjects/${record.subjectId}`).get(), db.doc(`sanad_subscriptions/${a.convId}`).get(),
      ]);
      const c = currentConv.data() as Conversation | undefined, current = currentAlloc.data() as Allocation | undefined;
      const latest = currentRecord.data() as TailoredRecord | undefined;
      const gateway = c?.gateway ? (await db.doc(`gateway_conversations/${c.gateway.conversationId}`).get()).data() : null;
      const sub = subscription.data();
      const [daily, freshRuntime, hours] = await Promise.all([readDailyConfig(db), runtimeFresh(), readAllocConfig(db)]);
      if (!daily.enabled || !daily.sendEnabled || !freshRuntime.enabled || freshRuntime.killed
        || (sender.kind !== 'dry' && freshRuntime.dryRun) || !inWorkingHours(now(), hours, opts.holidays)
        || (a.scope === 'test' && !daily.testScope) || !c || c.subjectId !== record.subjectId || digestSkipReason(c.state)
        || c.state.applyConsent?.decision !== 'granted' || suppressedNow.exists || barrier.data()?.revoked
        || sub?.status !== 'active' || sub.endsAtMs == null || sub.endsAtMs <= now() || sub.expiredAtMs != null
        || (sub.test === true ? 'test' : 'live') !== a.scope
        || (c.gateway && (!gateway || gateway.sanad?.owner !== 'sanad' || gateway.optedOut || gateway.sanad.stopped
          || gateway.sanad.stopRequestedAtMs != null || gateway.sanad.stopInboundAtMs != null
          || gateway.sanad.erasureRequestedAtMs != null || gateway.sanad.erasureInboundAtMs != null))
        || current?.applicationId !== a.applicationId || current.needsReview || current.approvedAtMs == null
        || (current.approvalMode === 'autopilot' && (!autopilotEffective(c.state, daily)
          || c.state.autopilot?.onAtMs == null || digest.deliveredAtMs === undefined
          || c.state.autopilot.onAtMs >= digest.deliveredAtMs
          || (c.state.autopilot.offAtMs != null && c.state.autopilot.offAtMs >= digest.createdAtMs)))
        || current.state !== (sender.kind === 'dry' ? 'reserved' : 'authorised')
        || (fence !== undefined && (current.authFence !== fence || (current.authLeaseUntilMs ?? 0) <= now()))
        || latest?.status !== 'ready' || latest.subjectId !== record.subjectId || latest.cv?.fileId !== record.cv.fileId
        || latest.contentHash !== record.contentHash || latest.approval?.contentHash !== record.contentHash) {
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
