import { erasureActive } from '../funnel/erasure';
import { dailySimScope } from './sim-scope';
import { randomUUID } from 'node:crypto';
import { FieldPath, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import { cairoAt, isWorkingDay, nextCairoYmd } from '../alloc/config';
import type { Allocation } from '../alloc/types';
import { prepareApplication } from '../cv/application';
import { runFunnelTurn } from '../funnel/runner';
import { DigestReadUnavailable } from '../funnel/engine';
import { kitPostText } from '../funnel/copy';
import { prepareReconnect, claimableReconnect, writeReconnectClaim } from '../gmail/reconnect';
import type { Conversation } from '../funnel/store';
import { readSanadRuntimeFresh } from '../config';
import { readCustomerKills } from '../safety/kill';
import { safeErrorDetail, sanadLog } from '../redact';
import { readDailyConfig } from './config';
import { releaseDailyBuild, type DigestDeps } from './digest';
import { digestIdFor, digestItem, digestSkipReason, kitAlreadyQueued } from './store';
import type { Digest, Summary, SummaryKit, SummarySent } from './types';
import { SUMMARIES, lastWorkingDayOfWeek, summaryHasContent, summaryIdFor, weekStartYmd } from './summary-store';
import { finishSuppressedInboxes } from './bounce';
import { retryKitDeliveries } from './summary-delivery';
import { autopilotExtras } from './autopilot-policy';

export interface SummaryDeps extends DigestDeps {
  /** J-T3 adds its offer/held-items block before this immutable record is published. */
  extras?: (convId: string, ymd: string) => Promise<string[] | { extras: string[]; offers: ('autopilot')[] }>;
}
export async function runSummaries(deps: SummaryDeps, opts: { nowMs: number; budgetMs?: number; holidays?: ReadonlySet<string>; onlyConvId?: string }) {
  const started = Date.now(), { db } = deps, now = () => opts.nowMs + Date.now() - started;
  const withinBudget = () => Date.now() - started < Math.min(opts.budgetMs ?? 45_000, 45_000);
  const counts = { built: 0, queued: 0, skipped: 0, prepared: 0, failed: 0 };
  const simOnly = await dailySimScope(db, opts.onlyConvId);
  const config = await readDailyConfig(db);
  if (!config.enabled && !simOnly) return { status: 'daily_disabled', ...counts };
  const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, db);
  if (!runtime.enabled || runtime.killed) return { status: 'disabled', ...counts };
  // Recovery work runs on every enabled tick, including mornings/weekends, without starting a summary.
  if (!simOnly && withinBudget()) await retryKitDeliveries(db, { withinBudget });
  if (!simOnly && withinBudget()) await finishSuppressedInboxes(db, { nowMs: now(), withinBudget });
  const ymd = businessYmd(opts.nowMs);
  if (!simOnly && !isWorkingDay(ymd, opts.holidays)) return { status: 'not_a_working_day', ...counts };
  if (!simOnly && now() < cairoAt(ymd, config.summaryAtLocal)) return { status: 'too_early', ...counts };
  const until = cairoAt(ymd, config.summaryUntilLocal);
  if (!simOnly && now() >= until) return { status: 'too_late', ...counts };
  const canStart = () => withinBudget() && (simOnly || now() < until);
  let cursor: QueryDocumentSnapshot | undefined, scanned = 0;
  while (canStart() && scanned < 2000 && counts.prepared < 200) {
    // Only paying customers can get a summary (digestSkipReason): page active subscriptions (doc id = convId), not every
    // conversation, so the 19:00–21:00 ticks cost reads per subscriber rather than per conversation ever opened.
    let query = opts.onlyConvId
      ? db.collection('sanad_conversations').where(FieldPath.documentId(), '==', opts.onlyConvId).limit(1)
      : db.collection('sanad_subscriptions').where('status', '==', 'active').orderBy(FieldPath.documentId()).limit(100);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;
    cursor = page.docs.at(-1); scanned += page.size;
    // Finished immutable summaries need no customer kill or conversation reads.
    const summaries = await db.getAll(...page.docs.map(row => db.collection(SUMMARIES).doc(summaryIdFor(row.id, ymd))));
    const pending = page.docs.filter((_, index) => {
      const summary = summaries[index].data() as Summary | undefined;
      return summary?.turnCommittedAtMs === undefined && summary?.status !== 'skipped';
    });
    const existing = new Map(summaries.map(row => [row.id, row.data() as Summary | undefined]));
    const killed = await readCustomerKills(db, pending.map(row => row.id));
    for (const row of pending) {
      if (!canStart() || counts.prepared >= 200) break;
      if (killed.has(row.id)) continue; // K1: no summary while killed; a lift before 21:00 lets a later tick build it.
      const convId = row.id, convRef = db.doc(`sanad_conversations/${convId}`);
      const conv = (opts.onlyConvId ? row.data() : (await convRef.get()).data()) as Conversation | undefined;
      if (!conv) continue;
      if (simOnly && conv.transport !== 'sim') continue;
      const ref = db.collection(SUMMARIES).doc(summaryIdFor(convId, ymd));
      const buildRef = db.collection('sanad_digest_builds').doc(`summary_${ref.id}`);
      let summary = existing.get(ref.id);
      if (!summary) {
        const token = randomUUID();
        const claimed = await db.runTransaction(async tx => {
          const [old, lease] = await tx.getAll(ref, buildRef);
          if (old.exists || (lease.data()?.untilMs ?? 0) > now() || !canStart()) return false;
          tx.set(buildRef, { convId, subjectId: conv.subjectId, token, untilMs: now() + 300_000 }); return true;
        });
        if (!claimed) continue;
        try {
          summary = { convId, subjectId: conv.subjectId, ymd, createdAtMs: now(), status: 'built',
            sent: [], unanswered: 0, kits: [], weekly: null, extras: [], offers: [] };
          const skip = digestSkipReason(conv.state) ?? (erasureActive(conv.state, conv.purge) ? 'erased' : null);
          if (skip) { summary.status = 'skipped'; summary.reason = skip; }
          else {
            const from = businessStartOfDayMsForYmd(weekStartYmd(ymd));
            const end = businessStartOfDayMsForYmd(nextCairoYmd(ymd));
            const today = businessStartOfDayMsForYmd(ymd);
            const [sentRows, deliveredRows, todayRows, digestSnap, heldRows] = await Promise.all([
              db.collection('sanad_allocations').where('convId', '==', convId).where('consumedAtMs', '>=', from).where('consumedAtMs', '<', end).limit(200).get(),
              db.collection('sanad_allocations').where('convId', '==', convId).where('deliveredAtMs', '>=', from).where('deliveredAtMs', '<', end).limit(200).get(),
              db.collection('sanad_allocations').where('convId', '==', convId).where('digestYmd', '==', ymd).limit(100).get(),
              db.doc(`sanad_digests/${digestIdFor(convId, ymd)}`).get(),
              // K3: kits an earlier summary held for review get one more summary, today (DECISIONS #70).
              db.collection('sanad_allocations').where('convId', '==', convId).where('kitHeldForYmd', '==', ymd).limit(20).get(),
            ]);
            const allowed = (a: Allocation) => a.scope === 'live' || config.testScope;
            // Allocations survive erasure; tailored records carry the subject fence, including re-offered versions.
            const eventRows = [...sentRows.docs, ...deliveredRows.docs];
            const eventRecords = eventRows.length ? await db.getAll(...eventRows.map(d => db.doc(`sanad_tailored/${d.data().applicationId}`))) : [];
            const currentApplications = new Set(eventRecords.filter(r => r.data()?.subjectId === conv.subjectId && r.data()?.convId === convId).map(r => r.id));
            const emails = sentRows.docs.map(d => d.data() as Allocation).filter(a => allowed(a) && currentApplications.has(a.applicationId) && a.state === 'consumed' && a.channel === 'email');
            const delivered = deliveredRows.docs.map(d => d.data() as Allocation).filter(a => allowed(a) && currentApplications.has(a.applicationId) && a.state === 'delivered' && a.channel === 'kit');
            const allocations = todayRows.docs.map(d => d.data() as Allocation).filter(allowed).sort((a, b) => a.allocId.localeCompare(b.allocId));
            const digest = digestSnap.data() as Digest | undefined;
            const heldDigests = new Map<string, Digest | undefined>(), listedBefore = new Set<string>();
            const heldDays = new Set(heldRows.docs.map(d => (d.data() as Allocation).digestYmd).filter(day => day !== ymd));
            for (const day of heldDays) {
              const [d, s] = await db.getAll(db.doc(`sanad_digests/${digestIdFor(convId, day)}`), db.doc(`sanad_summaries/${summaryIdFor(convId, day)}`));
              heldDigests.set(day, d.data() as Digest | undefined);
              // A kit approved just in time may have gone in that day's (rebuilt) summary after the hold was written.
              for (const k of (s.data() as Summary | undefined)?.kits ?? []) listedBefore.add(k.applicationId);
            }
            const held = heldRows.docs.map(d => d.data() as Allocation)
              .filter(a => allowed(a) && a.digestYmd !== ymd && !listedBefore.has(a.applicationId));
            const digestFor = (a: Allocation) => a.digestYmd === ymd ? digest : heldDigests.get(a.digestYmd);
            const nextWorkingYmd = () => { let d = nextCairoYmd(ymd); while (!isWorkingDay(d, opts.holidays)) d = nextCairoYmd(d); return d; };
            let reviewing = 0;
            const display = async (a: Allocation, n: number): Promise<SummarySent> => {
              const [post, vacancy] = await db.getAll(db.doc(`sanad_postings/${a.sourcePostingId}`), db.doc(`sanad_vacancies/${a.vacancyId}`));
              const item = digestItem(a, post.data() ?? {}, n, vacancy.data()?.confidential === true);
              return { n, allocId: a.allocId, applicationId: a.applicationId, title: item.title, employerLabel: item.employerLabel,
                ...(a.scope === 'test' ? { test: true } : {}) };
            };
            for (const a of emails.filter(a => a.consumedAtMs! >= today).sort((a, b) => a.allocId.localeCompare(b.allocId))) summary.sent.push(await display(a, summary.sent.length + 1));
            summary.unanswered = allocations.filter(a => a.channel === 'email' && a.state === 'released' && a.releaseReason === 'unapproved'
              && digest?.subjectId === conv.subjectId && digest.items.some(i => i.applicationId === a.applicationId)).length;
            let incompleteKits = false;
            const kitCandidates = [...allocations, ...held].filter(a => a.channel === 'kit' && a.state === 'reserved' && a.approvedAtMs != null);
            for (const a of kitCandidates) {
              if (!canStart() || counts.prepared >= 200) { incompleteKits = true; break; }
              if (await kitAlreadyQueued(db, convId, a.applicationId)) continue;
              counts.prepared++;
              const record = await (deps.prepare ?? prepareApplication)(deps, { allocId: a.allocId, nowMs: now() });
              const kitDigest = digestFor(a);
              const listed = kitDigest?.subjectId === conv.subjectId ? kitDigest.items.find(i => i.applicationId === a.applicationId) : undefined;
              if (listed && record.contentHash && (record.contentHash !== listed.contentHash
                || (record.approval && record.approval.contentHash !== record.contentHash))) {
                await db.runTransaction(async tx => {
                  const current = (await tx.get(db.doc(`sanad_allocations/${a.allocId}`))).data();
                  if (current?.applicationId === a.applicationId && current.state === 'reserved') tx.update(db.doc(`sanad_allocations/${a.allocId}`),
                    { needsReview: true, reviewReason: 'content_changed_after_approval' });
                });
                continue;
              }
              if (listed?.contentHash && record.status === 'needs_review' && record.applicationId === a.applicationId && record.contentHash === listed.contentHash) {
                // Still with the reviewers (10:00–18:00): keep the slot for one more business day, once, and say so.
                reviewing++;
                if (!a.kitHeldForYmd) {
                  const heldFor = nextWorkingYmd();
                  await db.runTransaction(async tx => {
                    const ref = db.doc(`sanad_allocations/${a.allocId}`), current = (await tx.get(ref)).data() as Allocation | undefined;
                    if (current?.applicationId === a.applicationId && current.state === 'reserved' && !current.kitHeldForYmd) tx.update(ref, {
                      kitHeldForYmd: heldFor, deliverDeadlineMs: businessStartOfDayMsForYmd(nextCairoYmd(heldFor)), updatedAtMs: now() });
                  });
                }
                continue;
              }
              if (!listed?.contentHash || record.applicationId !== a.applicationId || record.status !== 'ready'
                || record.convId !== convId || record.channel !== 'kit' || record.subjectId !== conv.subjectId
                || record.approval?.contentHash !== record.contentHash || !record.cv || !record.kit) continue;
              const postText = kitPostText((await db.doc(`sanad_postings/${a.sourcePostingId}`).get()).data());
              summary.kits.push({ ...await display(a, summary.kits.length + 1), fileId: record.cv.fileId, contentHash: record.contentHash,
                coverText: record.kit.cover.text, applyUrl: record.kit.applyUrl,
                ...(postText ? { postText } : {}) });
            }
            if (!canStart() || incompleteKits) continue; // Never publish partial kit content.
            // Approved emails still with the reviewers, and items the reviewers took out (K3).
            const waitingEmails = allocations.filter(a => a.channel === 'email' && a.state === 'reserved' && a.approvedAtMs != null);
            const waitingRecords = waitingEmails.length ? await db.getAll(...waitingEmails.map(a => db.doc(`sanad_tailored/${a.applicationId}`)), { fieldMask: ['status'] }) : [];
            reviewing += waitingRecords.filter(r => r.data()?.status === 'needs_review').length;
            if (reviewing) summary.reviewing = reviewing;
            const rejected = [...allocations, ...heldRows.docs.map(d => d.data() as Allocation).filter(a => allowed(a) && a.digestYmd !== ymd)]
              .filter(a => a.state === 'released' && a.releaseReason === 'review_rejected').length;
            if (rejected) summary.rejected = rejected;
            // S3#16: an approved email Gmail refused is reported, never silence (the approval promised this summary).
            const failed = allocations.filter(a => a.channel === 'email' && a.state === 'released' && a.releaseReason === 'send_failed').length;
            if (failed) summary.failed = failed;
            if (lastWorkingDayOfWeek(ymd, opts.holidays)) {
              const asked = [];
              for (const a of [...emails, ...delivered].sort((a, b) => a.allocId.localeCompare(b.allocId))) {
                const { applicationId: _id, ...item } = await display(a, asked.length + 1); asked.push(item);
              }
              // These kits arrive with this report; recordOutcome refuses them until their document ack lands.
              for (const kit of summary.kits) {
                asked.push({ n: asked.length + 1, allocId: kit.allocId, title: kit.title, employerLabel: kit.employerLabel });
              }
              summary.weekly = { emailsSent: emails.length, kitsDelivered: delivered.length, asked };
            }
            const extra = await (deps.extras ? deps.extras(convId, ymd) : autopilotExtras(db, convId, conv,
              { enabled: config.autopilotEnabled, weekly: summary.weekly !== null, nowMs: now() }));
            summary.extras = Array.isArray(extra) ? extra : extra.extras;
            summary.offers = !Array.isArray(extra) && config.autopilotEnabled && !summary.weekly ? extra.offers : [];
          }
          const built = summary;
          const reconnectText = await prepareReconnect(db, conv, convId, { env: deps.env, nowMs: now() });
          const created = await db.runTransaction(async tx => {
            const [old, lease, current] = await tx.getAll(ref, buildRef, convRef);
            if (old.exists || lease.data()?.token !== token || lease.data()!.untilMs <= now() || !canStart() || !current.exists) return false;
            const publish: Summary = { ...built, extras: [...built.extras] };
            const latest = current.data() as Conversation;
            const reason = latest.subjectId !== built.subjectId || erasureActive(latest.state, latest.purge) ? 'erased' : digestSkipReason(latest.state);
            if (reason) { publish.status = 'skipped'; publish.reason = reason; publish.kits = []; }
            const gmail = publish.status === 'built' ? await claimableReconnect(db, tx, latest, convId, reconnectText) : null;
            const kitRows = publish.kits.length ? await tx.getAll(...publish.kits.map(k => db.doc(`sanad_allocations/${k.allocId}`))) : [];
            const kitRecords = publish.kits.length ? await tx.getAll(...publish.kits.map(k => db.doc(`sanad_tailored/${k.applicationId}`))) : [];
            const valid = publish.kits.every((k: SummaryKit, i) => kitRows[i].data()?.state === 'reserved'
              && kitRows[i].data()?.applicationId === k.applicationId && kitRows[i].data()?.approvedAtMs != null
              && kitRecords[i].data()?.status === 'ready' && kitRecords[i].data()?.contentHash === k.contentHash
              && kitRecords[i].data()?.approval?.contentHash === k.contentHash && kitRecords[i].data()?.cv?.fileId === k.fileId);
            if (!valid) return false; // Rebuild next tick rather than change immutable numbering.
            if (gmail && reconnectText) {
              publish.extras.push(reconnectText.text);
              writeReconnectClaim(db, tx, convId, gmail, { summaryId: ref.id });
            }
            if (publish.status === 'built' && !summaryHasContent(publish)) { publish.status = 'skipped'; publish.reason = 'nothing_to_say'; }
            tx.create(ref, publish); return publish;
          });
          if (!created) continue;
          summary = created;
          counts.built++; if (summary.status === 'skipped') counts.skipped++;
        } catch (error) { counts.failed++; summary = undefined; sanadLog.error('daily:summary', 'build failed', { convId, ...safeErrorDetail(error) }); }
        finally { await releaseDailyBuild(db, buildRef.id, token); }
      }
      if (!summary || summary.status === 'skipped' || !canStart()) continue;
      let result: Awaited<ReturnType<typeof runFunnelTurn>>;
      try {
        result = await runFunnelTurn({ db, blobStore: deps.blobStore, env: deps.env, nowMs: now(), runtime }, {
          transport: conv.transport, existingConvId: convId, chatKey: '', numberKey: '', input: { kind: 'summary', summaryId: ref.id, atMs: now() },
          ...(conv.gateway ? { gateway: { gatewayConversationId: conv.gateway.conversationId, session: conv.gateway.session,
            workId: null, messageDocId: null, storedFileId: null } } : {}),
        });
      } catch (error) {
        // Audit #13: nothing committed; the built summary stays pending (no turnCommittedAtMs) and the next tick retries.
        if (!(error instanceof DigestReadUnavailable)) throw error;
        counts.failed++; sanadLog.warn('daily:summary', 'summary read failed; retrying next tick', { convId }); continue;
      }
      if (result.status === 'ok') counts.queued++;
    }
    if (page.size < 100) break;
  }
  return { status: !canStart() || scanned >= 2000 || counts.prepared >= 200 ? 'partial' : 'complete', ...counts };
}
