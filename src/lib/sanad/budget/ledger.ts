/**
 * B0 — spend guard (PLAN.md v1.4 S7, B0; reviews R7, H3, X2, W10, W12).
 *
 * Every billable attempt — an LLM call or a page of job search — RESERVES its worst-case cost before
 * it runs and SETTLES once after. One ledger document per API per billing period; reservations are
 * sub-documents keyed by attempt id, so a retried settle is a no-op.
 *
 *   • hard cap per API per period (LLM: 30 USD/month, DECISIONS #14; search: the provider plan)
 *   • two pools inside the cap: `free` (the non-buyer funnel) and `paid` (subscribers + supply), so free
 *     previews can never starve paying customers
 *   • an ambiguous attempt keeps its reservation (settle without usage = spend the reserved amount)
 *   • unknown bounds fail closed — a reservation needs a finite positive amount
 *
 * Amounts are integers in the API's unit: micro-USD for LLMs and Apify, requests for JSearch/SerpAPI.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { DEFAULT_FREE_PREVIEW_LIMITS } from '../plans/types';
import { businessYmd } from '@/lib/tz';
import { sanadLog } from '../redact';
import { alertBudget } from '../ops/budget-alerts';
import type { OpsAlertDeps } from '../ops/alert';

export type BudgetApi = 'llm' | 'jsearch' | 'serpapi' | 'apify';
export type BudgetPool = 'free' | 'paid';

export interface BudgetCaps {
  /** Hard cap for the whole period. */
  total: number;
  /** Ceiling for the `free` pool inside the total. `paid` may use whatever remains of the total. */
  freePool: number;
  /** Billing period starts on this day of the month (Cairo). JSearch's free plan renews on the 21st. */
  anchorDay: number;
  /** Optional per-provider ceilings inside the total (DECISIONS #40, audit B7). A provider with no
   * entry is bounded only by the total; a reservation that names a capped provider is also checked
   * against that provider's own reserved+spent. */
  providerCaps?: Record<string, number>;
  /** Optional ceilings per task (the request's label) on its settled spend, so one cheap task that runs on every message cannot eat the balance the others need. */
  taskCaps?: Record<string, number>;
}

export const DEFAULT_CAPS: Record<BudgetApi, BudgetCaps> = {
  // DECISIONS #154: the owner raised Gemini to the whole $30 of #14; everything together still stops there. Anthropic stays at its prepaid $5.
  llm: { total: 30_000_000, freePool: DEFAULT_FREE_PREVIEW_LIMITS.llmMonthlyMicroUsd, anchorDay: 1,
    providerCaps: { anthropic: 5_000_000, 'gemini-paid': 30_000_000 },
    // DECISIONS #176: reading the messages stops here, and the rules read them again until the month ends.
    // #177: voice notes before the subscription, about nine hours of talk a month.
    taskCaps: { 'sanad.read-turn': 3_500_000, 'sanad.voice-free': 1_000_000 } }, // 30 USD, 10 USD for previews
  jsearch: { total: 200, freePool: DEFAULT_FREE_PREVIEW_LIMITS.jsearchMonthlyRequests, anchorDay: 21 }, // free plan; 30% for previews
  serpapi: { total: 250, freePool: 75, anchorDay: 1 },
  apify: { total: 0, freePool: 0, anchorDay: 28 }, // off by default; B8 supplies its explicit owner cap
};

export interface LedgerState {
  /** Reserved and not yet settled. */
  reserved: number;
  /** Settled spend. */
  spent: number;
  /** reserved + spent inside the free pool. */
  freeUsed: number;
  /** Per-provider reserved/spent, present only once a provider-capped reservation has been made. */
  providers?: Record<string, { reserved: number; spent: number }>;
  /** Settled spend and calls per task (the request's label), for the cost page and `taskCaps`. */
  tasks?: Record<string, { calls: number; spent: number }>;
}

export const EMPTY_LEDGER: LedgerState = { reserved: 0, spent: 0, freeUsed: 0 };

export type ReserveDenial = 'invalid_amount' | 'invalid_caps' | 'total_cap' | 'free_pool_cap' | 'provider_cap' | 'task_cap' | 'api_off' | 'store_error';

export interface ReserveDecision {
  ok: boolean;
  reason?: ReserveDenial;
  next?: LedgerState;
  /** Share of the total used after this reservation: 0.5 / 0.8 crossings trigger admin alerts. */
  usedShare?: number;
  crossed: (0.5 | 0.8)[];
}

/** Pure rule — tested without Firestore. */
export function evaluateReserve(state: LedgerState, amount: number, pool: BudgetPool, caps: BudgetCaps, provider?: string, task?: string): ReserveDecision {
  if (!validCaps(caps)) return { ok: false, reason: 'invalid_caps', crossed: [] };
  if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) return { ok: false, reason: 'invalid_amount', crossed: [] };
  if (caps.total <= 0) return { ok: false, reason: 'api_off', crossed: [] };
  const used = state.reserved + state.spent;
  if (used + amount > caps.total) return { ok: false, reason: 'total_cap', crossed: [] };
  if (pool === 'free' && state.freeUsed + amount > caps.freePool) return { ok: false, reason: 'free_pool_cap', crossed: [] };
  const providerCap = provider !== undefined ? caps.providerCaps?.[provider] : undefined;
  const providerUsed = provider !== undefined ? (state.providers?.[provider]?.reserved ?? 0) + (state.providers?.[provider]?.spent ?? 0) : 0;
  if (providerCap !== undefined && providerUsed + amount > providerCap) return { ok: false, reason: 'provider_cap', crossed: [] };
  const taskCap = task !== undefined ? caps.taskCaps?.[task] : undefined;
  if (taskCap !== undefined && (state.tasks?.[task!]?.spent ?? 0) + amount > taskCap) return { ok: false, reason: 'task_cap', crossed: [] };
  const next: LedgerState = {
    reserved: state.reserved + amount,
    spent: state.spent,
    freeUsed: state.freeUsed + (pool === 'free' ? amount : 0),
    ...(provider !== undefined && (providerCap !== undefined || state.providers !== undefined) ? {
      providers: { ...(state.providers ?? {}),
        [provider]: { reserved: (state.providers?.[provider]?.reserved ?? 0) + amount, spent: state.providers?.[provider]?.spent ?? 0 } },
    } : {}),
    ...(state.tasks !== undefined ? { tasks: state.tasks } : {}),
  };
  const usedShare = (next.reserved + next.spent) / caps.total;
  const previousShare = used / caps.total;
  const crossed = ([0.5, 0.8] as const).filter((threshold) => previousShare < threshold && usedShare >= threshold);
  return { ok: true, next, usedShare, crossed };
}

function validCaps(caps: BudgetCaps): boolean {
  return Number.isSafeInteger(caps.total) && caps.total >= 0
    && Number.isSafeInteger(caps.freePool) && caps.freePool >= 0 && caps.freePool <= caps.total
    && Number.isInteger(caps.anchorDay) && caps.anchorDay >= 1 && caps.anchorDay <= 28
    && [caps.providerCaps, caps.taskCaps].every(group => group === undefined || Object.values(group).every((v) => Number.isSafeInteger(v) && v >= 0));
}

/**
 * Pure settle: move a reservation to spent. `actual` null = ambiguous → the whole reservation is spent.
 * Actual spend above the reservation is recorded as-is (the cap was the worst case we could know).
 */
export function evaluateSettle(state: LedgerState, reservedAmount: number, pool: BudgetPool, actual: number | null, provider?: string, task?: string): LedgerState {
  const spentNow = actual === null || !Number.isFinite(actual) || actual < 0 ? reservedAmount : Math.round(actual);
  return {
    reserved: Math.max(0, state.reserved - reservedAmount),
    spent: state.spent + spentNow,
    freeUsed: pool === 'free' ? Math.max(0, state.freeUsed - reservedAmount + spentNow) : state.freeUsed,
    ...(provider !== undefined && state.providers?.[provider] !== undefined ? {
      providers: { ...state.providers,
        [provider]: { reserved: Math.max(0, state.providers[provider].reserved - reservedAmount), spent: state.providers[provider].spent + spentNow } },
    } : (state.providers !== undefined ? { providers: state.providers } : {})),
    ...(task !== undefined ? { tasks: { ...state.tasks, [task]: { calls: (state.tasks?.[task]?.calls ?? 0) + 1, spent: (state.tasks?.[task]?.spent ?? 0) + spentNow } } }
      : state.tasks !== undefined ? { tasks: state.tasks } : {}),
  };
}

/** Billing period id like "2026-11-21" (the anchor day of the period containing `nowMs`, Cairo). */
export function periodKey(nowMs: number, anchorDay: number): string {
  const [y, m, d] = businessYmd(nowMs).split('-').map(Number);
  let py = y;
  let pm = m;
  if (d < anchorDay) {
    pm -= 1;
    if (pm === 0) { pm = 12; py -= 1; }
  }
  return `${py}-${String(pm).padStart(2, '0')}-${String(anchorDay).padStart(2, '0')}`;
}

export const LEDGER_COLLECTION = 'sanad_budget';

export interface ReserveRequest {
  api: BudgetApi;
  pool: BudgetPool;
  amount: number;
  /** Unique per attempt — a retry or fallback is a NEW attempt and reserves again. */
  attemptId: string;
  caps?: BudgetCaps;
  nowMs?: number;
  /** Provider id (e.g. 'anthropic', 'gemini-paid') for the per-provider caps of DECISIONS #40. */
  provider?: string;
  /** What the money was for: the request's label, a fixed code. */
  task?: string;
  /** Local test transports; production uses the normal owner/admin channels. */
  alertDeps?: Omit<OpsAlertDeps, 'db'>;
}

type OpsCrossing = { cap: string; threshold: 70 | 90 };
function opsCrossings(before: LedgerState, after: LedgerState, caps: BudgetCaps): OpsCrossing[] {
  const entries: [string, number, number, number][] = [
    ['total', before.reserved + before.spent, after.reserved + after.spent, caps.total],
    ['free', before.freeUsed, after.freeUsed, caps.freePool],
    ...Object.entries(caps.providerCaps ?? {}).map(([id, cap]): [string, number, number, number] => [id,
      (before.providers?.[id]?.reserved ?? 0) + (before.providers?.[id]?.spent ?? 0),
      (after.providers?.[id]?.reserved ?? 0) + (after.providers?.[id]?.spent ?? 0), cap]),
  ];
  return entries.flatMap(([cap, old, next, max]) => ([70, 90] as const)
    .filter(t => max > 0 && old / max < t / 100 && next / max >= t / 100).map(threshold => ({ cap, threshold })));
}

/** Retry only aborted/conflicting transactions; each attempt still reads the one hard-cap ledger.
 * Keep the SDK's own retries inside each call: a retried transaction carries its previous id and so
 * gains lock priority under Firestore's pessimistic locking. Fresh single-attempt transactions lose
 * that priority and, in a 20-way burst, all time out together until the deadline (emulator-proven).
 * The outer loop only engages after the SDK's attempts are exhausted. */
async function budgetTransaction<T>(db: Firestore, ledgerPath: string, work: Parameters<Firestore['runTransaction']>[0]): Promise<T> {
  return inLedgerQueue(db, ledgerPath, () => retryAborted<T>(db, work));
}

/** Callers in this process take turns on one ledger document instead of aborting each other: the
 * server serialises writes to that document anyway, so queueing costs no throughput, and a burst of
 * 20 never turns into lock-timeout denials. A turn that hangs is skipped after QUEUE_WAIT_MS, so one
 * stuck transaction cannot stall every later caller. Other processes (blue/green overlap) still
 * contend and fall back to retryAborted. */
const QUEUE_WAIT_MS = 10_000;
const ledgerQueues = new WeakMap<Firestore, Map<string, Promise<void>>>();
function inLedgerQueue<T>(db: Firestore, key: string, run: () => Promise<T>): Promise<T> {
  let byPath = ledgerQueues.get(db);
  if (!byPath) ledgerQueues.set(db, byPath = new Map());
  const previous = byPath.get(key) ?? Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<void>(resolve => { timer = setTimeout(resolve, QUEUE_WAIT_MS); });
  const turn = Promise.race([previous, wait]).finally(() => clearTimeout(timer)).then(run);
  const tail = turn.then(() => undefined, () => undefined);
  byPath.set(key, tail);
  void tail.then(() => { if (byPath!.get(key) === tail) byPath!.delete(key); });
  return turn;
}

async function retryAborted<T>(db: Firestore, work: Parameters<Firestore['runTransaction']>[0]): Promise<T> {
  const deadline = Date.now() + 8000;
  for (let attempt = 0; ; attempt++) {
    try { return await db.runTransaction(work) as T; }
    catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      const remaining = deadline - Date.now();
      if (![10, '10', 'ABORTED', 'aborted'].includes(code as string | number) || attempt >= 15 || remaining <= 0) throw error;
      const delay = Math.min(remaining, (25 + Math.random() * 75) * Math.min(8, 2 ** attempt));
      await new Promise(resolve => setTimeout(resolve, delay));
      if (Date.now() >= deadline) throw error;
    }
  }
}

/** Atomically reserve. Never throws: a Firestore failure is a denial (fail closed). */
export async function reserveBudget(db: Firestore, req: ReserveRequest): Promise<ReserveDecision & { period?: string }> {
  const caps = req.caps ?? DEFAULT_CAPS[req.api];
  if (!validCaps(caps)) {
    await alertBudget({ db, ...req.alertDeps }, { api: req.api,
      period: periodKey(req.nowMs ?? Date.now(), DEFAULT_CAPS[req.api].anchorDay), reason: 'invalid_caps' });
    return { ok: false, reason: 'invalid_caps', crossed: [] };
  }
  const period = periodKey(req.nowMs ?? Date.now(), caps.anchorDay);
  try {
    const ref = db.doc(`${LEDGER_COLLECTION}/${req.api}_${period}`);
    const resRef = ref.collection('reservations').doc(req.attemptId);
    const result = await budgetTransaction<ReserveDecision & { period: string; opsCrossed?: OpsCrossing[] }>(db, ref.path, async (tx) => {
      const [snap, existing] = await Promise.all([tx.get(ref), tx.get(resRef)]);
      if (existing.exists) return { ok: false, reason: 'invalid_amount' as const, crossed: [], period }; // attempt ids are single-use
      const state: LedgerState = snap.exists ? { ...EMPTY_LEDGER, ...(snap.data() as Partial<LedgerState>) } : EMPTY_LEDGER;
      const decision = evaluateReserve(state, req.amount, req.pool, caps, req.provider, req.task);
      if (!decision.ok || !decision.next) return { ...decision, period };
      tx.set(ref, { ...decision.next, total: caps.total, freePool: caps.freePool,
        providerCaps: caps.providerCaps ?? {}, updatedAt: new Date() }, { merge: true });
      tx.set(resRef, { amount: req.amount, pool: req.pool, state: 'reserved', at: new Date(),
        ...(req.provider !== undefined ? { provider: req.provider } : {}), ...(req.task !== undefined ? { task: req.task } : {}) });
      for (const threshold of decision.crossed) {
        tx.set(db.doc(`sanad_alerts/budget_${req.api}_${period}_${threshold * 100}`), {
          api: req.api, period, threshold, usedShare: decision.usedShare, at: new Date(),
        }, { merge: true });
      }
      return { ...decision, period, opsCrossed: opsCrossings(state, decision.next, caps) };
    });
    for (const threshold of result.crossed) sanadLog.warn('budget', 'budget threshold crossed', { api: req.api, period, threshold, usedShare: result.usedShare });
    if (!result.ok) await alertBudget({ db, ...req.alertDeps }, { api: req.api, period, reason: result.reason,
      ...(result.reason === 'provider_cap' ? { cap: req.provider } : result.reason === 'task_cap' ? { cap: req.task } : {}) });
    for (const crossing of result.opsCrossed ?? []) await alertBudget({ db, ...req.alertDeps }, { api: req.api, period, ...crossing });
    const { opsCrossed: _, ...decision } = result;
    return decision;
  } catch {
    sanadLog.error('budget', 'reserve failed — denying', { api: req.api, errorClass: 'store_error' });
    await alertBudget({ db, ...req.alertDeps }, { api: req.api, period, reason: 'store_error' });
    return { ok: false, reason: 'store_error', crossed: [], period };
  }
}

/** Settle once. Repeating it is a no-op. `actual` null = ambiguous (keep the whole reservation as spent). */
export async function settleBudget(
  db: Firestore,
  req: { api: BudgetApi; period: string; attemptId: string; actual: number | null; alertDeps?: Omit<OpsAlertDeps, 'db'> },
): Promise<boolean> {
  const ref = db.doc(`${LEDGER_COLLECTION}/${req.api}_${req.period}`);
  const resRef = ref.collection('reservations').doc(req.attemptId);
  try {
    const result = await budgetTransaction<{ settled: boolean; crossings: OpsCrossing[] }>(db, ref.path, async (tx) => {
      const [snap, res] = await Promise.all([tx.get(ref), tx.get(resRef)]);
      if (!res.exists || res.data()!.state !== 'reserved') return { settled: false, crossings: [] };
      const { amount, pool, provider, task } = res.data() as { amount: number; pool: BudgetPool; provider?: string; task?: string };
      const state: LedgerState = snap.exists ? { ...EMPTY_LEDGER, ...(snap.data() as Partial<LedgerState>) } : EMPTY_LEDGER;
      const next = evaluateSettle(state, amount, pool, req.actual, provider, task);
      tx.set(ref, { ...next, updatedAt: new Date() }, { merge: true });
      tx.update(resRef, { state: 'settled', actual: req.actual, settledAt: new Date() });
      const data = snap.data();
      return { settled: true, crossings: opsCrossings(state, next, { total: data?.total ?? 0,
        freePool: data?.freePool ?? 0, providerCaps: data?.providerCaps, anchorDay: 1 }) };
    });
    for (const crossing of result.crossings) await alertBudget({ db, ...req.alertDeps }, { api: req.api, period: req.period, ...crossing });
    return result.settled;
  } catch {
    sanadLog.error('budget', 'settle failed', { api: req.api, errorClass: 'store_error' });
    return false;
  }
}
