import { randomUUID } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { loadMatchPolicy } from '../match/policy';
import { sanadLog } from '../redact';
import { digestYmdFor, readAllocConfig } from './config';
import { planAllocationBatch, type PlannedAssignment } from './batch';
import { reserveAllocation } from './ledger';
import { loadAllocationSnapshot } from './snapshot';
import { jobDisplay } from './presentation';

export interface AllocationRunSummary {
  profiles: { live: number; test: number }; vacancies: number; candidatePairs: number; planned: number;
  reserved: number; already: number; refused: Record<string, number>; reads: number; durationMs: number;
  refusedByCustomer?: Record<string, Record<string, number>>;
}
export interface AllocationRunDoc {
  state: 'leased' | 'complete' | 'partial' | 'failed'; fence: number; owner: string; leaseUntilMs: number;
  runs: number; startedAtMs: number; finishedAtMs: number | null; summary: AllocationRunSummary | null;
  by: string; trigger: 'cron' | 'admin';
}
export type DisplayAssignment = PlannedAssignment & { title: string; employerName: string | null };
export interface AllocationRunResult {
  mode: 'plan' | 'run'; digestYmd: string;
  status?: 'alloc_disabled' | 'busy' | 'done_today' | 'complete' | 'partial' | 'lost_lease';
  summary?: AllocationRunSummary; assignments?: DisplayAssignment[];
}

/** Include ledger transaction reads (and retries) without altering the ledger's decisions. */
function countedReservationDb(db: Firestore, count: (docs: number) => void): Firestore {
  return new Proxy(db, {
    get(target, key) {
      if (key === 'runTransaction') return (update: (tx: Transaction) => Promise<unknown>) => target.runTransaction(tx => update(new Proxy(tx, {
        get(transaction, method) {
          const value = Reflect.get(transaction, method);
          if (method === 'get' || method === 'getAll') return async (...args: unknown[]) => {
            const result = await Reflect.apply(value, transaction, args);
            count(Array.isArray(result) ? result.length : 1);
            return result;
          };
          return typeof value === 'function' ? value.bind(transaction) : value;
        },
      })));
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export async function runAllocation(db: Firestore, opts: {
  nowMs: number; by: string; mode: 'plan' | 'run'; trigger: 'cron' | 'admin'; budgetMs: number; holidays?: ReadonlySet<string>;
}): Promise<AllocationRunResult> {
  const started = Date.now(), config = await readAllocConfig(db);
  const digestYmd = digestYmdFor(opts.nowMs, config, opts.holidays), base = { mode: opts.mode, digestYmd };
  if (opts.mode === 'run' && !config.enabled) {
    sanadLog.info('alloc:run', 'allocation disabled');
    return { ...base, status: 'alloc_disabled' };
  }
  const ref = db.doc(`sanad_alloc_runs/${digestYmd}`), owner = randomUUID();
  let fence = 0, runReads = 0;
  const clockMs = () => opts.nowMs + Date.now() - started;
  if (opts.mode === 'run') {
    const claim = await db.runTransaction(async tx => {
      const old = (await tx.get(ref)).data() as AllocationRunDoc | undefined; runReads++;
      if (old?.state === 'leased' && old.leaseUntilMs > clockMs()) return { status: 'busy' } as const;
      if (opts.trigger === 'cron' && old?.state === 'complete') return { status: 'done_today' } as const;
      const next: AllocationRunDoc = { state: 'leased', fence: (old?.fence ?? 0) + 1, owner,
        leaseUntilMs: clockMs() + 5 * 60_000, runs: (old?.runs ?? 0) + 1, startedAtMs: clockMs(),
        finishedAtMs: null, summary: null, by: opts.by, trigger: opts.trigger };
      tx.set(ref, next);
      return { status: 'claimed', fence: next.fence } as const;
    });
    if (claim.status !== 'claimed') {
      sanadLog.info('alloc:run', claim.status);
      return { ...base, status: claim.status };
    }
    fence = claim.fence;
  }
  const summary: AllocationRunSummary = { profiles: { live: 0, test: 0 }, vacancies: 0, candidatePairs: 0,
    planned: 0, reserved: 0, already: 0, refused: {}, reads: 1, durationMs: 0 };
  async function finish(state: 'complete' | 'partial' | 'failed'): Promise<boolean> {
    return db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data() as AllocationRunDoc | undefined; runReads++;
      if (current?.fence !== fence || current.owner !== owner || current.state !== 'leased' || current.leaseUntilMs <= clockMs()) return false;
      summary.durationMs = Date.now() - started;
      tx.update(ref, { state, summary: { ...summary, reads: summary.reads + runReads }, leaseUntilMs: 0, finishedAtMs: clockMs() });
      return true;
    });
  }
  try {
    const policy = await loadMatchPolicy(db); summary.reads++;
    const snapshot = await loadAllocationSnapshot(db, { nowMs: opts.nowMs, config, policy, holidays: opts.holidays });
    summary.reads += snapshot.reads;
    for (const p of snapshot.profiles) summary.profiles[p.scope]++;
    summary.vacancies = snapshot.jobs.length;
    const refusals: Record<string, Record<string, number>> = {};
    const refuse = (convId: string, reason: string) => {
      const counts = refusals[convId] ??= {};
      counts[reason] = (counts[reason] ?? 0) + 1;
    };
    const planned = planAllocationBatch({ ...snapshot, policy, nowMs: opts.nowMs, holidays: opts.holidays, onRefusal: refuse });
    for (const p of snapshot.profiles) {
      if (!refusals[p.convId] && !planned.assignments.some(a => a.convId === p.convId)) refuse(p.convId, 'no_matching_jobs');
    }
    summary.refusedByCustomer = refusals;
    summary.candidatePairs = planned.candidatePairs; summary.planned = planned.assignments.length;
    const jobs = new Map(snapshot.jobs.map(j => [j.job.vacancyId, j.job]));
    const assignments = planned.assignments.map(a => ({ ...a, ...jobDisplay(jobs.get(a.vacancyId)!) }));
    if (opts.mode === 'plan') {
      summary.durationMs = Date.now() - started;
      sanadLog.info('alloc:plan', 'planned', summary);
      return { ...base, summary, assignments };
    }
    const reservationDb = countedReservationDb(db, docs => { summary.reads += docs; });
    let status: 'complete' | 'partial' | 'lost_lease' = 'complete';
    for (let i = 0; i < planned.assignments.length; i++) {
      if (Date.now() - started >= opts.budgetMs) { status = 'partial'; break; }
      if (i % 20 === 0) {
        const current = (await ref.get()).data() as AllocationRunDoc | undefined; runReads++;
        if (current?.fence !== fence || current.owner !== owner || current.state !== 'leased' || current.leaseUntilMs <= clockMs()) {
          status = 'lost_lease'; break;
        }
      }
      const result = await reserveAllocation(reservationDb, { ...planned.assignments[i], runId: `${digestYmd}#${fence}`,
        nowMs: clockMs(), holidays: opts.holidays, runFence: { runYmd: digestYmd, fence, owner } });
      if (result.status === 'refused') {
        summary.refused[result.reason] = (summary.refused[result.reason] ?? 0) + 1;
        refuse(planned.assignments[i].convId, result.reason);
      }
      else summary[result.status]++;
      if (result.status === 'refused' && result.reason === 'lost_lease') { status = 'lost_lease'; break; }
    }
    if (status !== 'lost_lease' && !(await finish(status))) status = 'lost_lease';
    summary.reads += runReads; summary.durationMs = Date.now() - started;
    sanadLog.info('alloc:run', status, summary);
    return { ...base, status, summary, assignments };
  } catch (error) {
    if (opts.mode === 'run') {
      try { await finish('failed'); } catch { sanadLog.error('alloc:run', 'failed to finish lease'); }
    }
    sanadLog.error('alloc:run', 'run failed', { planned: summary.planned, reserved: summary.reserved, already: summary.already });
    throw error;
  }
}
