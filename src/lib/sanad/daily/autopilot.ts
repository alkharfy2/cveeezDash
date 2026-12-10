import { erasureActive } from '../funnel/erasure';
import { dailySimScope } from './sim-scope';
import { FieldPath, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { cairoAt, inWorkingHours, isWorkingDay, readAllocConfig } from '../alloc/config';
import { markApproved, releaseAllocation } from '../alloc/ledger';
import type { Allocation } from '../alloc/types';
import { prepareApplication } from '../cv/application';
import { readSanadRuntimeFresh } from '../config';
import { readCustomerKills } from '../safety/kill';
import type { Conversation } from '../funnel/store';
import { sanadLog } from '../redact';
import type { DigestDeps } from './digest';
import { readDailyConfig } from './config';
import { autopilotEffective } from './autopilot-policy';
import { shiftYmd } from './summary-store';
import { digestIdFor } from './store';
import type { Digest } from './types';
import { alertOps } from '../ops/alert';
import { stalledCustomerRef } from './stalled-alerts';

/** Run after a committed off turn; retry on later ticks if the process stopped partway through. */
export async function releaseAutopilotReservations(db: Firestore, convId: string, atMs: number) {
  const rows = await db.collection('sanad_allocations').where('convId', '==', convId).where('state', '==', 'reserved').get();
  for (const row of rows.docs) {
    const a = row.data() as Allocation;
    if (a.approvalMode === 'autopilot') await releaseAllocation(db, a.allocId,
      { reason: 'declined', by: 'customer', atMs, applicationId: a.applicationId });
  }
}
export function previousWorkingDays(ymd: string, holidays?: ReadonlySet<string>): [string, string] {
  const days: string[] = [];
  for (let day = shiftYmd(ymd, -1); days.length < 2; day = shiftYmd(day, -1)) if (isWorkingDay(day, holidays)) days.push(day);
  return days as [string, string];
}
export async function runAutopilot(deps: DigestDeps, opts: { nowMs: number; budgetMs?: number; holidays?: ReadonlySet<string>; onlyConvId?: string }) {
  const { db } = deps, started = Date.now(), now = () => opts.nowMs + Date.now() - started;
  const withinBudget = () => Date.now() - started < Math.min(opts.budgetMs ?? 20_000, 40_000);
  const counts = { approved: 0, needsReview: 0, alerts: 0, failed: 0 };
  const simOnly = await dailySimScope(db, opts.onlyConvId);
  const config = await readDailyConfig(db);
  if ((!config.enabled && !simOnly) || !config.autopilotEnabled) return { status: 'autopilot_disabled', ...counts };
  const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, db);
  if (!runtime.enabled || runtime.killed) return { status: 'disabled', ...counts };
  const allocConfig = await readAllocConfig(db);
  if (!simOnly && !inWorkingHours(now(), allocConfig, opts.holidays)) return { status: 'outside_hours', ...counts };
  const ymd = businessYmd(opts.nowMs), prior = previousWorkingDays(ymd, opts.holidays);
  // Today's missing ack is evidence only after the ledger's ack deadline.
  const days = now() >= cairoAt(ymd, allocConfig.ackDeadlineLocal) ? [ymd, prior[0]] : prior;
  // Retry the off-turn release (the turn already released; this covers a crash) for customers switched off in the last
  // day only. Bounded query: never a scan of every conversation on every 5-minute tick.
  if (!opts.onlyConvId && withinBudget()) {
    const offs = await db.collection('sanad_conversations').where('state.autopilot.status', '==', 'off')
      .where('state.autopilot.offAtMs', '>=', now() - 86_400_000).limit(100).get();
    for (const row of offs.docs) { if (!withinBudget()) break; await releaseAutopilotReservations(db, row.id, now()); }
  }
  let cursor: QueryDocumentSnapshot | undefined, scanned = 0;
  while (withinBudget() && scanned < 2000) {
    // Only customers whose autopilot is on (no-ack alerts included: they matter only for them).
    let q = opts.onlyConvId
      ? db.collection('sanad_conversations').where(FieldPath.documentId(), '==', opts.onlyConvId).limit(1)
      : db.collection('sanad_conversations').where('state.autopilot.status', '==', 'on').orderBy(FieldPath.documentId()).limit(100);
    if (cursor) q = q.startAfter(cursor);
    const page = await q.get();
    if (page.empty) break;
    cursor = page.docs.at(-1); scanned += page.size;
    const killed = await readCustomerKills(db, page.docs.map(row => row.id));
    for (const row of page.docs) {
      if (!withinBudget()) break;
      if (killed.has(row.id)) continue; // K1: autopilot approves nothing for a killed customer.
      const convId = row.id, conv = row.data() as Conversation;
      if (simOnly && conv.transport !== 'sim') continue;
      const off = conv.state.autopilot;
      if (off?.status === 'off') { if (opts.onlyConvId && off.offAtMs != null && now() - off.offAtMs < 86_400_000) await releaseAutopilotReservations(db, convId, now()); continue; }
      if (erasureActive(conv.state, conv.purge) || !autopilotEffective(conv.state, { ...config, enabled: config.enabled || simOnly })) continue;
      try {
        const sub = (await db.doc(`sanad_subscriptions/${convId}`).get()).data();
        if (sub?.status !== 'active' || sub.endsAtMs == null || sub.endsAtMs <= now() || sub.expiredAtMs != null
          || (sub.test && !config.testScope)) continue;
        const previous = await db.getAll(...days.map(day => db.doc(`sanad_digests/${digestIdFor(convId, day)}`)));
        if (previous.every(s => { const d = s.data() as Digest | undefined;
          return d?.subjectId === conv.subjectId && d.status === 'built' && d.items.length && d.deliveredAtMs === undefined; })) {
          const ref = db.doc(`sanad_alerts/daily_noack_${convId}_${ymd}`);
          if (await db.runTransaction(async tx => {
            if ((await tx.get(ref)).exists) return false;
            tx.create(ref, { kind: 'daily_noack', convId, ymd, at: now() }); return true;
          })) {
            counts.alerts++;
            if (!runtime.dryRun && conv.transport !== 'sim') await alertOps(deps, {
              key: `daily_noack_${convId}_${ymd}`, titleAr: '⚠️ سند: قائمة يومية لم تصل',
              bodyAr: `لم يتأكد وصول قائمتين يوميتين للمشترك (${stalledCustomerRef(convId, conv.gateway?.conversationId)}).`,
              link: '/dashboard/sanad/daily' });
          }
        }
        const digestId = digestIdFor(convId, ymd), digest = (await db.doc(`sanad_digests/${digestId}`).get()).data() as Digest | undefined;
        if (digest?.status !== 'built' || digest.subjectId !== conv.subjectId || digest.deliveredAtMs === undefined
          || now() < digest.deliveredAtMs + 2 * 60 * 60_000 || conv.state.autopilot?.onAtMs == null
          || conv.state.autopilot.onAtMs >= digest.deliveredAtMs
          || (conv.state.autopilot.offAtMs != null && conv.state.autopilot.offAtMs >= digest.createdAtMs)) continue;
        for (const item of digest.items) {
          if (!withinBudget()) break;
          if (!item.auto) continue;
          const ref = db.doc(`sanad_allocations/${item.allocId}`), a = (await ref.get()).data() as Allocation | undefined;
          if (!a || a.convId !== convId || a.applicationId !== item.applicationId || a.state !== 'reserved' || a.approvedAtMs != null
            || a.needsReview || a.approvalDeadlineMs == null || now() >= a.approvalDeadlineMs) continue;
          const record = await (deps.prepare ?? prepareApplication)(deps, { allocId: a.allocId, nowMs: now() });
          if (record.status !== 'ready' || record.contentHash !== item.contentHash) {
            await db.runTransaction(async tx => {
              const current = (await tx.get(ref)).data() as Allocation | undefined;
              if (current?.applicationId === item.applicationId && current.state === 'reserved' && current.approvedAtMs == null) {
                tx.update(ref, { needsReview: true, reviewReason: 'content_changed_after_approval', updatedAtMs: now() });
              }
            }); counts.needsReview++; continue;
          }
          if (!withinBudget()) continue;
          const fresh = deps.runtime ?? await readSanadRuntimeFresh(deps.env, db);
          if (!fresh.enabled || fresh.killed) continue;
          const result = await markApproved(db, a.applicationId, { mode: 'autopilot', by: 'autopilot', atMs: now(),
            convId, subjectId: digest.subjectId, autopilotDigestId: digestId, simOnly });
          if (result.status === 'updated') counts.approved++;
        }
      } catch { counts.failed++; sanadLog.error('daily:autopilot', 'approval tick failed', { convId }); }
    }
    if (page.size < 100) break;
  }
  return { status: withinBudget() && scanned < 2000 ? 'complete' : 'partial', ...counts };
}
