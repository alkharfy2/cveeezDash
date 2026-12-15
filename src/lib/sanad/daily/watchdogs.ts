import { erasureActive } from '../funnel/erasure';
import { randomUUID } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { cairoAt, isWorkingDay, readAllocConfig } from '../alloc/config';
import { readSanadRuntimeFresh, liveDeliveryEnabled, type SanadRuntime } from '../config';
import type { Conversation } from '../funnel/store';
import { readCustomerKills } from '../safety/kill';
import { sanadLog } from '../redact';
import { alertOps, type OpsAlertDeps } from '../ops/alert';
import { readDailyConfig } from './config';
import { digestIdFor, digestSkipReason } from './store';
import { summaryIdFor } from './summary-store';
import { runUnstickWatchdogs } from './unstick-watchdogs';

type Kind = 'zero_allocations' | 'missing_summary';
interface Pass { after: string | null; count: number; reasons: Record<string, number>; complete: boolean; token: string; untilMs: number }
export interface WatchdogDeps extends OpsAlertDeps {
  env?: Record<string, string | undefined>;
  runtime?: SanadRuntime;
}

/** Same daily cron as #78. Each kind claims BEFORE subscription queries. At most 500 subscribers
 * per tick in pages of 25; cursor and aggregate checkpoint atomically. Crashes replay one page.
 * No customer message, no per-customer rows, no new customer collection. */
export async function runDailyWatchdogs(deps: WatchdogDeps, opts: {
  nowMs: number; holidays?: ReadonlySet<string>; budgetMs?: number; onlyConvId?: string;
}): Promise<void> {
  try {
    if (opts.onlyConvId) return; // manual/simulator work never claims a live daily pass
    const config = await readDailyConfig(deps.db);
    if (!config.enabled) return;
    const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, deps.db);
    if (!runtime.enabled || runtime.killed || runtime.dryRun || !liveDeliveryEnabled(deps.env)) return;
    const ymd = businessYmd(opts.nowMs);
    if (!isWorkingDay(ymd, opts.holidays)) return;
    await runUnstickWatchdogs(deps, { ...opts, budgetMs: Math.min(8000, opts.budgetMs ?? 3000) });
    const started = Date.now(), within = () => Date.now() - started < (opts.budgetMs ?? 8000);
    if (opts.nowMs >= cairoAt(ymd, config.digestAtLocal) + 60 * 60_000 && (await readAllocConfig(deps.db)).enabled) {
      await pass('zero_allocations');
    }
    if (within() && opts.nowMs >= cairoAt(ymd, config.summaryAtLocal) + 30 * 60_000) await pass('missing_summary');

    async function pass(kind: Kind) {
      const ref = deps.db.doc(`sanad_digest_runs/watchdog_${kind}_${ymd}`), token = randomUUID();
      const claimed = await deps.db.runTransaction(async tx => {
        const old = (await tx.get(ref)).data() as Pass | undefined;
        if (old?.complete || (old?.untilMs ?? 0) > opts.nowMs) return null;
        const next: Pass = { after: old?.after ?? null, count: old?.count ?? 0, reasons: old?.reasons ?? {},
          complete: false, token, untilMs: opts.nowMs + 60_000 };
        tx.set(ref, next); return next;
      });
      if (!claimed) return;
      let state: Pass = claimed;
      try {
        // One existing result document, only needed on a zero-allocation pass.
        const run = kind === 'zero_allocations' ? (await deps.db.doc(`sanad_alloc_runs/${ymd}`).get()).data() : undefined;
        for (let scanned = 0; within() && scanned < 500;) {
          let q = deps.db.collection('sanad_subscriptions').where('status', '==', 'active')
            .orderBy(FieldPath.documentId()).limit(25);
          if (state.after) q = q.startAfter(state.after);
          const page = await q.get(); scanned += page.size;
          const active = page.docs.filter(row => {
            const s = row.data();
            return s.test !== true && s.transport !== 'sim' && s.endsAtMs > opts.nowMs && s.expiredAtMs == null;
          });
          const conversations = active.length ? await deps.db.getAll(...active.map(row => deps.db.doc(`sanad_conversations/${row.id}`)), {
            fieldMask: ['transport', 'purge', 'subjectId', 'state.owner', 'state.stage', 'state.master.status',
              'state.erasureRequestedAtMs', 'state.freshStartAtMs', 'state.stoppedAtMs', 'state.expiredAtMs', 'state.handoff', 'state.paid', 'state.consent'],
          }) : [];
          const killed = await readCustomerKills(deps.db, active.map(row => row.id));
          const next: Pass = { ...state, reasons: { ...state.reasons }, after: page.docs.at(-1)?.id ?? state.after };
          // Bound both page reads and outstanding queries, so monitoring leaves time for builders.
          for (let start = 0; start < active.length; start += 5) await Promise.all(active.slice(start, start + 5).map(async (row, offset) => {
            const i = start + offset;
            const c = conversations[i].data() as Conversation | undefined;
            if (!c || c.transport === 'sim' || erasureActive(c.state, c.purge) || killed.has(row.id) || digestSkipReason(c.state)) return;
            if (kind === 'zero_allocations') {
              if (c.state.master?.status !== 'approved') return;
              const allocations = await deps.db.collection('sanad_allocations').where('convId', '==', row.id)
                .where('digestYmd', '==', ymd).limit(1).get();
              if (!allocations.empty) return; // includes released/consumed allocations: ZERO means zero
              next.count++;
              const counts = run?.summary?.refusedByCustomer?.[row.id] ?? { not_recorded: 1 };
              for (const [reason, n] of Object.entries(counts)) {
                if (/^[a-z_]{1,64}$/.test(reason) && typeof n === 'number' && Number.isFinite(n) && n > 0)
                  next.reasons[reason] = (next.reasons[reason] ?? 0) + n;
              }
            } else {
              const [digest, summary] = await deps.db.getAll(deps.db.doc(`sanad_digests/${digestIdFor(row.id, ymd)}`),
                deps.db.doc(`sanad_summaries/${summaryIdFor(row.id, ymd)}`));
              const d = digest.data(), s = summary.data();
              // S3#16: a summary skipped because the day left nothing to say (an immediate-kit-only day) is not missing.
              const nothingToSay = s?.subjectId === c.subjectId && s?.status === 'skipped' && s.reason === 'nothing_to_say';
              if (d?.subjectId === c.subjectId && d?.status === 'built' && d.deliveredAtMs != null && !nothingToSay
                && !(s?.subjectId === c.subjectId && s?.status === 'built' && s.deliveredAtMs != null)) next.count++;
            }
          }));
          const last = page.size < 25;
          // Alert before completing: a crash after delivery retries under the helper's durable dedupe.
          if (last && next.count) {
            const reasons = Object.entries(next.reasons).sort((a, b) => b[1] - a[1]).slice(0, 5)
              .map(([reason, count]) => `${reason}: ${count}`).join('، ');
            await alertOps(deps, { key: `${kind}_${ymd}`, titleAr: kind === 'zero_allocations'
              ? '⚠️ سند: مشتركون بلا توزيع اليوم' : '⚠️ سند: الملخص المسائي متأخر',
              bodyAr: kind === 'zero_allocations'
                ? `عدد المشتركين: ${next.count}. لا تُرسل لهم رسالة بسبب غياب التوزيع اليوم.${reasons ? ` أسباب الرفض: ${reasons}` : ''}`
                : `عدد المشتركين الذين وصلتهم قائمة اليوم ولم يصلهم ملخص مكتمل: ${next.count}.`, link: '/dashboard/sanad/daily' });
          }
          const saved = await deps.db.runTransaction(async tx => {
            if ((await tx.get(ref)).data()?.token !== token) return false;
            tx.set(ref, { ...next, complete: last, untilMs: last ? 0 : opts.nowMs + Date.now() - started + 60_000 }); return true;
          });
          if (!saved || last) return;
          state = next;
        }
      } finally {
        await deps.db.runTransaction(async tx => {
          if ((await tx.get(ref)).data()?.token === token) tx.update(ref, { untilMs: 0 });
        });
      }
    }
  } catch { sanadLog.error('daily:watchdog', 'pass_failed'); }
}
