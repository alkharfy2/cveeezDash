import { erasureActive } from '../funnel/erasure';
import { dailySimScope } from './sim-scope';
import { randomUUID } from 'node:crypto';
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { cairoAt, isWorkingDay } from '../alloc/config';
import { ALLOC_COL, type Allocation } from '../alloc/types';
import { prepareApplication, type ApplicationDeps } from '../cv/application';
import { ensureMasterTranslation } from '../cv/translate';
import { runFunnelTurn, type FunnelTurnDeps } from '../funnel/runner';
import { DigestReadUnavailable } from '../funnel/engine';
import type { Conversation } from '../funnel/store';
import { readSanadRuntimeFresh } from '../config';
import { readCustomerKills } from '../safety/kill';
import { safeErrorDetail, sanadLog } from '../redact';
import { readDailyConfigWithStatus } from './config';
import { DIGESTS, digestIdFor, digestItem } from './store';
import type { Digest, DigestItem } from './types';
import { loadMatchPolicy } from '../match/policy';
import { autopilotEffective, autopilotItemEligible } from './autopilot-policy';
import { runMasterReminders } from './master-reminders';
import type { sendOwnerWhatsApp } from '@/lib/notify/staff-sender';
import { alertDailyStalled, alertMissingDailyDigests, isSystemDigestSkip, stalledCustomerRef } from './stalled-alerts';
import { runDailyWatchdogs } from './watchdogs';
import type { OpsAlertDeps } from '../ops/alert';
import { runGmailHealth, type GmailHealthDeps } from '../gmail/health';
import { claimableReconnect, prepareReconnect, writeReconnectClaim } from '../gmail/reconnect';
import { customerGmailConnected, readGmailToken } from '../gmail/oauth';
import { runReconnectDigests } from './gmail-notices';
import { returnForList, runSystemHandoffReturns } from '../gateway/auto-return';
import { listHold } from '../gateway/ownership';
import { releaseDigestExclusions } from './exclusions';

export interface DigestDeps extends ApplicationDeps, Pick<OpsAlertDeps, 'adminIds' | 'bell' | 'push'>, Pick<GmailHealthDeps, 'gmailConfig'> {
  runtime?: FunnelTurnDeps['runtime'];
  /** Test seams keep all providers, rendering and storage local. */
  prepare?: typeof prepareApplication;
  ensureTranslation?: typeof ensureMasterTranslation;
  alertOwner?: typeof sendOwnerWhatsApp;
}
export interface DigestRunResult {
  status: string; built: number; queued: number; skipped: number; prepared: number; failed: number;
  diagnostic?: string;
  masterReminders?: Awaited<ReturnType<typeof runMasterReminders>>;
}
/** Summary and digest share this fenced build-lease store and its single legal lease delete. */
export async function releaseDailyBuild(db: Firestore, id: string, token: string) {
  const buildRef = db.collection('sanad_digest_builds').doc(id);
  await db.runTransaction(async tx => {
    if ((await tx.get(buildRef)).data()?.token === token) tx.delete(buildRef);
  });
}
/** Ceiling for one digest run. The VPS cron (cron.sh: flock + curl -m 600) has no 60 s function limit; Dec 14 2026
 *  showed the old 28 s/45 s Vercel-era budgets needed 15 ticks for 4 subscribers. */
export const DIGEST_MAX_BUDGET_MS = 150_000;
/** Customer delivery uses the existing funnel/outbox; owner alerts use the staff sender. */
export async function runDigests(deps: DigestDeps, opts: { nowMs: number; budgetMs?: number; holidays?: ReadonlySet<string>;
  loadHolidays?: () => Promise<ReadonlySet<string>>; onlyConvId?: string }): Promise<DigestRunResult> {
  const started = Date.now(), { db } = deps, now = () => opts.nowMs + Date.now() - started;
  const withinBudget = () => Date.now() - started < Math.min(opts.budgetMs ?? 45_000, DIGEST_MAX_BUDGET_MS);
  const counts = { built: 0, queued: 0, skipped: 0, prepared: 0, failed: 0 };
  // Exactly one config read while daily is off; do not instantiate providers or storage here.
  const simOnly = await dailySimScope(db, opts.onlyConvId);
  const { config, valid } = await readDailyConfigWithStatus(db);
  if (!config.enabled && !simOnly) return { status: 'daily_disabled', ...counts,
    ...(!valid ? { diagnostic: 'invalid_daily_config' } : {}) };
  const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, db);
  if (!runtime.enabled) return { status: 'disabled', ...counts };
  if (!simOnly) await runSystemHandoffReturns({ db, blobStore: deps.blobStore, env: deps.env }, {
    nowMs: opts.nowMs, onlyConvId: opts.onlyConvId, budgetMs: Math.min(4000, opts.budgetMs ?? 4000),
  });
  const ymd = businessYmd(opts.nowMs);
  if (!simOnly && !isWorkingDay(ymd, new Set())) return { status: 'not_a_working_day', ...counts };
  // Holidays before the time gate: a holiday reports not_a_working_day all day, as before.
  const holidays = opts.holidays ?? await opts.loadHolidays?.();
  if (!simOnly && !isWorkingDay(ymd, holidays)) return { status: 'not_a_working_day', ...counts };
  if (!simOnly) await runGmailHealth({ ...deps, runtime }, { ...opts, holidays,
    budgetMs: Math.min(6000, Math.max(0, (opts.budgetMs ?? 45_000) - (Date.now() - started))) });
  if (!simOnly && opts.nowMs < cairoAt(ymd, config.digestAtLocal)) return { status: 'too_early', ...counts };
  const canAlert = config.enabled && !runtime.killed && !runtime.dryRun && !simOnly;
  if (canAlert) await runDailyWatchdogs({ ...deps, runtime }, { nowMs: opts.nowMs, holidays,
    onlyConvId: opts.onlyConvId, budgetMs: Math.min(5000, opts.budgetMs ?? 5000) });
  // Waiting masters have no allocations: remind them before the allocation-completion gate.
  const masterReminders = await runMasterReminders({ db, blobStore: deps.blobStore, env: deps.env, runtime }, {
    nowMs: opts.nowMs, config, holidays, onlyConvId: opts.onlyConvId,
    budgetMs: Math.min(5000, Math.max(0, (opts.budgetMs ?? 45_000) - (Date.now() - started))),
  });
  let allocationPending = false;
  if (!simOnly) {
    const allocationRun = (await db.doc(`sanad_alloc_runs/${ymd}`).get()).data();
    if (allocationRun?.state !== 'complete') {
      allocationPending = true;
      if (canAlert && opts.nowMs >= cairoAt(ymd, config.digestAtLocal) + 60 * 60_000) {
        await alertDailyStalled(deps, { ymd, atMs: now(), reason: 'allocation_pending',
          test: (allocationRun?.summary?.profiles?.test ?? 0) > 0 });
      }
      // Reuse today's bounded allocation pages for the subscriber watchdog even when allocation stalled.
      if (!canAlert || opts.nowMs < cairoAt(ymd, config.digestAtLocal) + 60 * 60_000)
        return { status: 'allocation_pending', ...counts, masterReminders };
    }
  }

  // Stable pagination lets later ticks advance beyond customers whose digest is already immutable.
  // Only today's allocations are read; bound reads as well as expensive preparations.
  const cursorRef = db.doc(`sanad_digest_runs/${ymd}`);
  const previous = opts.onlyConvId ? undefined : (await cursorRef.get()).data();
  let cursor: string | undefined = typeof previous?.after === 'string' ? previous.after : undefined;
  let scanned = 0, partial = false, pending = false;
  let matchPolicy: ReturnType<typeof loadMatchPolicy> | undefined;
  let preparationMs = 0;
  const visitedCustomers = new Set<string>(), translationTried = new Set<string>();
  const recoverable = (d: Digest | undefined): boolean => !!d && d.ymd === ymd && d.status === 'skipped'
    && d.reason === 'awaiting_translation' && d.deliveredAtMs === undefined && d.messageRef === undefined;
  const beforeRecoveryCutoff = (allocations: Allocation[]) => allocations.length > 0 && allocations.every(a =>
    a?.state === 'reserved' && a.digestDeliveredAtMs == null && a.ackDeadlineMs != null && a.ackDeadlineMs >= now() + 60 * 60_000);
  while (withinBudget() && scanned < 2000 && counts.prepared < 200) {
    let query = db.collection(ALLOC_COL.allocations).where('digestYmd', '==', ymd).orderBy(FieldPath.documentId()).limit(200);
    if (opts.onlyConvId) query = query.where('convId', '==', opts.onlyConvId);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) {
      if (!opts.onlyConvId) await cursorRef.set({ after: null });
      break;
    }
    scanned += page.size;
    const reserved = page.docs.map(d => d.data() as Allocation)
      .filter(a => a.state === 'reserved' && (a.scope === 'live' || config.testScope));
    const convIds = [...new Set(reserved.map(a => a.convId))];
    // K1: no digest (and no preparation spend) for a killed customer; lifting the kill lets a later tick build it.
    const killed = await readCustomerKills(db, convIds);
    for (const convId of allocationPending ? [] : convIds) {
      if (!withinBudget() || counts.prepared >= 200) { partial = true; break; }
      if (killed.has(convId)) { counts.skipped++; continue; }
      if (visitedCustomers.has(convId)) continue;
      visitedCustomers.add(convId);
      let testAllocations = reserved.some(a => a.convId === convId && a.scope === 'test');
      const ref = db.collection(DIGESTS).doc(digestIdFor(convId, ymd)), buildRef = db.collection('sanad_digest_builds').doc(ref.id);
      let digest = (await ref.get()).data() as Digest | undefined;
      const reopening = recoverable(digest);
      if (!reopening && (digest?.turnCommittedAtMs !== undefined || digest?.status === 'skipped')) {
        // Every tick passes here for customers still holding approvals; only pay for the
        // exclusion pass when this page shows a reservation the sealed digest left out.
        const sealed = digest!;
        if (reserved.some(a => a.convId === convId && !(sealed.status === 'built'
          && (sealed.items ?? []).some(i => i.allocId === a.allocId && i.applicationId === a.applicationId)))) {
          await releaseDigestExclusions(db, ref.id, now(), config.testScope);
        }
        continue;
      }
      if (!digest || reopening) {
        const token = randomUUID();
        const claim = await db.runTransaction(async tx => {
          const [old, lease] = await tx.getAll(ref, buildRef);
          if ((lease.data()?.untilMs ?? 0) > now() || (reopening ? !recoverable(old.data() as Digest | undefined) : old.exists)) return false;
          const conv = (await tx.get(db.doc(`sanad_conversations/${convId}`))).data();
          if (!conv) return false;
          if (reopening) {
            const rows = await tx.get(db.collection(ALLOC_COL.allocations).where('convId', '==', convId).where('digestYmd', '==', ymd).limit(100));
            const candidates = rows.docs.map(d => d.data() as Allocation).filter(a => a.scope === 'live' || config.testScope)
              .sort((a, b) => a.allocId.localeCompare(b.allocId)).slice(0, config.maxItems);
            const sent = await tx.get(db.collection('sanad_outbox').where('digestId', '==', ref.id).limit(1));
            if (!beforeRecoveryCutoff(candidates) || !sent.empty || old.data()?.subjectId !== conv.subjectId) return false;
          }
          tx.set(buildRef, { convId, subjectId: conv.subjectId, token, untilMs: now() + 5 * 60_000 }); return conv as Conversation;
        });
        if (!claim) { pending = true; continue; }
        let preparationConv = claim;
        try {
          const conv = (await db.doc(`sanad_conversations/${convId}`).get()).data() as Conversation | undefined;
          if (!conv || (simOnly && conv.transport !== 'sim')) continue;
          if (reopening && conv.subjectId !== claim.subjectId) continue;
          preparationConv = conv;
          const rows = await db.collection(ALLOC_COL.allocations).where('convId', '==', convId).where('digestYmd', '==', ymd).limit(100).get();
          const candidates = rows.docs.map(d => d.data() as Allocation).filter(a => (reopening || a.state === 'reserved') && (a.scope === 'live' || config.testScope))
            .sort((a, b) => a.allocId.localeCompare(b.allocId)).slice(0, config.maxItems);
          if (reopening && !beforeRecoveryCutoff(candidates)) continue;
          const grant = await readGmailToken(db, convId);
          // Reservations made before the morning check keep their #85 deadline, but cannot promise mail.
          const allocations = candidates.filter(a => a.state === 'reserved' && (a.channel === 'kit' || (grant ? customerGmailConnected(conv, grant) : !conv.gmailDisconnectPending)));
          testAllocations = allocations.some(a => a.scope === 'test');
          // Never publish a partial per-customer mapping because this run exhausted its item/time budget.
          if (counts.prepared + allocations.length > 200) { partial = true; break; }
          const items: DigestItem[] = [];
          const minScore = config.autopilotEnabled ? (await (matchPolicy ??= loadMatchPolicy(db))).autopilotMinScore : 80;
          const subscription = config.autopilotEnabled ? (await db.doc(`sanad_subscriptions/${convId}`).get()).data() : null;
          const activeSubscription = subscription?.status === 'active' && subscription.endsAtMs != null && subscription.endsAtMs > now() && subscription.expiredAtMs == null;
          let awaitingTranslation = false;
          for (const a of allocations) {
            if (!withinBudget()) { partial = true; break; }
            counts.prepared++;
            const preparationStarted = Date.now();
            let record: Awaited<ReturnType<typeof prepareApplication>>;
            try {
              const prepare = () => (deps.prepare ?? prepareApplication)(deps, { allocId: a.allocId, nowMs: now() });
              record = await prepare();
              // #75: an Arabic master + English post (or the reverse) gets its translation here, reviewed by Sanad,
              // once per customer per run; this item is then prepared again with it.
              if (record.status === 'needs_translation' && record.translationLang && !translationTried.has(convId) && withinBudget()) {
                translationTried.add(convId);
                const t = await (deps.ensureTranslation ?? ensureMasterTranslation)({ db, env: deps.env,
                  providers: deps.modelProviders ?? deps.providers, clock: now }, { convId, lang: record.translationLang });
                sanadLog.info('daily:digest', 'master translation', { lang: record.translationLang, outcome: t.outcome });
                if (t.approved && withinBudget()) record = await prepare();
              }
            } finally { preparationMs += Date.now() - preparationStarted; }
            if (record.status === 'needs_translation') awaitingTranslation = true;
            if (!['ready', 'needs_review'].includes(record.status) || record.applicationId !== a.applicationId) continue;
            const [post, vacancy] = await db.getAll(db.doc(`sanad_postings/${a.sourcePostingId}`), db.doc(`sanad_vacancies/${a.vacancyId}`));
            // S2#4: a source refresh can move the posting to another vacancy (another employer); never publish its link.
            const movedAway = typeof post.data()?.vacancyId === 'string' && post.data()!.vacancyId !== a.vacancyId;
            if (post.exists && !movedAway) items.push({ ...digestItem(a, post.data()!, items.length + 1, vacancy.data()?.confidential === true, record.contentHash ?? ''),
              ...(a.scope === 'test' ? { test: true } : {}),
              auto: activeSubscription && !erasureActive(conv.state, conv.purge) && autopilotEffective(conv.state, { ...config, enabled: config.enabled || simOnly })
                && autopilotItemEligible(a, record, vacancy.data()?.confidential === true || post.data()?.confidential === true, minScore) });
          }
          if (!withinBudget()) partial = true;
          if (partial) break;
          // Keep the original skip intact until at least one item is usable. Failed retries do not replay the turn/alert.
          if (reopening && !items.length) continue;
          digest = { convId, ymd, createdAtMs: digest?.createdAtMs ?? now(), subjectId: conv.subjectId, items, status: 'built',
            ...(reopening ? { translationRecovery: true as const } : {}),
            ...(awaitingTranslation ? { awaitingTranslation: true as const } : {}) };
          const reconnect = await prepareReconnect(db, conv, convId, { env: deps.env, nowMs: now(), morning: true });
          const created = await db.runTransaction(async tx => {
            const [old, lease, current] = await tx.getAll(ref, buildRef, db.doc(`sanad_conversations/${convId}`));
            if ((reopening ? !recoverable(old.data() as Digest | undefined) : old.exists)
              || lease.data()?.token !== token || lease.data()!.untilMs <= now()) return false;
            // Keep the old subject fence even when erasure raced preparation: the funnel will skip it.
            if (!current.exists) return false;
            if (reopening) {
              const candidatesNow = await tx.getAll(...candidates.map(a => db.doc(`sanad_allocations/${a.allocId}`)));
              if (current.data()?.subjectId !== claim.subjectId || old.data()?.subjectId !== claim.subjectId
                || !beforeRecoveryCutoff(candidatesNow.map(a => a.data() as Allocation))) return false;
            }
            const latest = items.length ? await tx.getAll(...items.map(i => db.doc(`sanad_allocations/${i.allocId}`))) : [];
            const notice = await claimableReconnect(db, tx, current.data() as Conversation, convId, reconnect);
            digest!.items = items.filter((item, index) => {
              const a = latest[index].data() as Allocation | undefined;
              return a?.state === 'reserved' && a.applicationId === item.applicationId && a.digestYmd === ymd
                && a.convId === convId && (a.scope === 'live' || config.testScope);
            }).map((item, index) => ({ ...item, n: index + 1 }));
            // Never let the connect line turn an empty awaiting-translation build into a sent list:
            // that would block the same-day recovery. The line rides the recovered list or the summary.
            if (notice && reconnect && (digest!.items.length > 0 || !digest!.awaitingTranslation)) {
              digest!.gmailReconnect = reconnect.text;
              writeReconnectClaim(db, tx, convId, notice, { digestId: ref.id });
            }
            if (reopening) {
              if (!digest!.items.length) return false;
              tx.set(ref, digest!);
              // The original turn committed only a skip, with no list outbox. Reuse its idempotency key.
              tx.delete(db.doc(`sanad_conversations/${convId}/inbound/${ref.id}`));
            } else tx.create(ref, digest!);
            return true;
          });
          if (created) counts.built++;
          else { digest = undefined; pending = true; }
        } catch (error) {
          counts.failed++; sanadLog.error('daily:digest', 'preparation failed', { convId, ...safeErrorDetail(error) });
          if (canAlert && preparationConv.transport !== 'sim') {
            await alertDailyStalled(deps, { ymd, convId, atMs: now(), reason: 'preparation_failed', test: testAllocations,
              customerRef: stalledCustomerRef(convId, preparationConv.gateway?.conversationId) });
          }
        }
        finally {
          await releaseDailyBuild(db, ref.id, token);
        }
      }
      if (!digest || !withinBudget()) continue;
      const conv = (await db.doc(`sanad_conversations/${convId}`).get()).data() as Conversation | undefined;
      if (!conv || (simOnly && conv.transport !== 'sim')) continue;
      // As late as possible: a colleague may have written while the list was being prepared (#180).
      let held = false;
      if (conv.gateway && digest.items.length) {
        const back = await returnForList({ db, blobStore: deps.blobStore, env: deps.env }, { convId, gatewayConversationId: conv.gateway.conversationId, nowMs: now() });
        if (back === 'busy' && now() < cairoAt(ymd, config.digestAtLocal) + 60 * 60_000) { pending = true; continue; }
        held = back !== 'ready';
      }
      let result: Awaited<ReturnType<typeof runFunnelTurn>>;
      try {
        result = await runFunnelTurn({ db, blobStore: deps.blobStore, env: deps.env, nowMs: now(), runtime }, {
          transport: conv.transport, existingConvId: convId, chatKey: '', numberKey: '',
          input: { kind: 'digest', digestId: ref.id, atMs: now() },
          ...(conv.gateway ? { gateway: { gatewayConversationId: conv.gateway.conversationId, session: conv.gateway.session,
            workId: null, messageDocId: null, storedFileId: null } } : {}),
        });
      } catch (error) {
        // S3#7: nothing committed; the built digest stays unsent and the next tick runs this turn again.
        if (!(error instanceof DigestReadUnavailable)) throw error;
        counts.failed++; sanadLog.warn('daily:digest', 'digest read failed; retrying next tick', { convId }); continue;
      }
      if (result.status === 'ok') {
        const committed = (await ref.get()).data() as Digest | undefined;
        // Also replayed for sealed digests on later ticks if a crash interrupted the releases.
        await releaseDigestExclusions(db, ref.id, now(), config.testScope);
        if (committed?.status === 'skipped') {
          counts.skipped++;
          // Also when the colleague wrote in the second between taking the chat back and saving the list.
          const team = held || ['handoff', 'gateway_control'].includes(committed.reason ?? '') && !!conv.gateway
            && listHold((await db.doc(`gateway_conversations/${conv.gateway.conversationId}`).get()).data()?.sanad) !== 'none';
          const why = isSystemDigestSkip(committed.reason) ? committed.reason : team ? 'held_by_team' as const : null;
          if (canAlert && conv.transport !== 'sim' && why) {
            await alertDailyStalled(deps, { ymd, convId, atMs: now(), reason: why, test: testAllocations,
              customerRef: stalledCustomerRef(convId, conv.gateway?.conversationId) });
          }
          // DECISIONS #85: the customer hears about a translation stall once, not silence.
          if (committed.reason === 'awaiting_translation') {
            await runFunnelTurn({ db, blobStore: deps.blobStore, env: deps.env, nowMs: now(), runtime }, {
              transport: conv.transport, existingConvId: convId, chatKey: '', numberKey: '',
              input: { kind: 'digest_delayed', digestId: ref.id, atMs: now() },
              ...(conv.gateway ? { gateway: { gatewayConversationId: conv.gateway.conversationId, session: conv.gateway.session,
                workId: null, messageDocId: null, storedFileId: null } } : {}),
            });
          }
        } else counts.queued++;
      }
    }
    if (canAlert) await alertMissingDailyDigests(deps, reserved.filter(a => !killed.has(a.convId)), {
      ymd, atMs: opts.nowMs, digestAtMs: cairoAt(ymd, config.digestAtLocal),
    });
    // Checkpoint only fully visited pages. Interrupted pages replay safely under the existing fences.
    if (!partial) {
      cursor = page.docs.at(-1)!.id;
      if (!opts.onlyConvId) await cursorRef.set({ after: page.size < 200 ? null : cursor });
    }
    if (partial || page.size < 200) break;
  }
  const budgetExhausted = !withinBudget();
  if (!simOnly && !allocationPending && !opts.onlyConvId && withinBudget()) await runReconnectDigests(deps, { nowMs: now(), ymd,
    digestAtMs: cairoAt(ymd, config.digestAtLocal), withinBudget });
  sanadLog.info('daily:digest', 'preparation run', { preparationMs, prepared: counts.prepared, budgetExhausted });
  return { status: allocationPending ? 'allocation_pending'
    : partial || pending || budgetExhausted || counts.prepared >= 200 || scanned >= 2000 ? 'partial' : 'complete', ...counts, masterReminders };
}
