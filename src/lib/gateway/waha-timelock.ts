import type { DocumentData, Firestore, Transaction } from 'firebase-admin/firestore';

const persistedTimelocks = new Map<string, string>();
const MAX_PERSISTED_TIMELOCKS = 200;

type ProviderLock = { isActive: boolean; endsAtMs: number | null };
const record = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
function deadline(end: unknown): number | null {
  const numeric = typeof end === 'number' ? end : typeof end === 'string' && /^\d+(?:\.\d+)?$/.test(end) ? Number(end) : NaN;
  const ms = Number.isFinite(numeric) ? (numeric < 1e12 ? numeric * 1000 : numeric)
    : typeof end === 'string' ? Date.parse(end) : NaN;
  return Number.isFinite(ms) && ms > 0 && ms <= 8.64e15 ? ms : null;
}
/** Bounded traversal of documented envelopes, /me and rejection bodies; retain enforcement state only. */
export function normalizeReachoutTimelock(value: unknown, providerCode?: 463 | 475): ProviderLock | undefined {
  const locks: ProviderLock[] = [];
  function visit(v: unknown, depth: number) {
    const obj = record(v); if (!obj || depth > 5) return;
    const lock = record(obj.reachoutTimelock);
    if (lock && typeof lock.isActive === 'boolean')
      locks.push({ isActive: lock.isActive, endsAtMs: deadline(lock.timeEnforcementEnds) });
    const cap = record(obj.messageCapping) ?? (('cycleEnd' in obj || 'cappingStatus' in obj) ? obj : undefined);
    if (cap && (typeof cap.cappingStatus === 'string' || providerCode === 475))
      locks.push({ isActive: providerCode === 475 || cap.cappingStatus === 'CAPPED', endsAtMs: deadline(cap.cycleEnd) });
    for (const key of ['payload', 'data', 'me', 'error', 'response']) visit(obj[key], depth + 1);
  }
  visit(value, 0);
  const active = locks.filter(l => l.isActive), selected = active.length ? active : locks;
  if (!selected.length) return providerCode ? { isActive: true, endsAtMs: null } : undefined;
  const ends = selected.flatMap(l => l.endsAtMs === null ? [] : [l.endsAtMs]);
  return { isActive: !!active.length, endsAtMs: ends.length ? Math.max(...ends) : null };
}
export function reachoutHoldUntil(lock: { isActive?: boolean; endsAtMs?: number | null } | undefined, now: number): number | null {
  if (!lock?.isActive) return null;
  return typeof lock.endsAtMs !== 'number' || !Number.isFinite(lock.endsAtMs)
    ? now + 5 * 60_000 : lock.endsAtMs > now ? lock.endsAtMs : null;
}

/** Only a positively identified provider halt may be scoped to proactive traffic. Unknown,
 * legacy, manual and changed failure halts remain closed. The shared health document is never edited. */
export function replyHealthUntil(health: DocumentData | null | undefined): number {
  const proof = health?.reachoutHold;
  if (proof && proof.untilMs === health?.haltedUntilMs && Number.isFinite(proof.priorUntilMs)
    && proof.lastFailureAtMs === (health?.lastFailureAtMs ?? null) && proof.haltedByKind === (health?.haltedByKind ?? null)
    && (health?.consecutiveFailures ?? 0) < 3) return proof.priorUntilMs;
  return health?.haltedUntilMs ?? 0;
}
/** A provider hold applies to this number across all users of the shared send slot. */
export async function persistReachoutTimelock(db: Firestore, session: string,
  lock: NonNullable<ReturnType<typeof normalizeReachoutTimelock>>, now: number, transaction?: Transaction): Promise<void> {
  const serialized = JSON.stringify({ isActive: lock.isActive, endsAtMs: lock.endsAtMs });
  if (!transaction && persistedTimelocks.get(session) === serialized) return;
  const write = async (tx: Transaction) => {
    const sessionRef = db.collection('gateway_sessions').doc(session);
    const prior = (await tx.get(sessionRef)).data()?.reachoutTimelock;
    const effective = lock.isActive && prior?.isActive && typeof prior.endsAtMs === 'number'
      && Number.isFinite(prior.endsAtMs) && prior.endsAtMs > (lock.endsAtMs ?? now)
      ? { ...lock, endsAtMs: prior.endsAtMs } : lock;
    const until = reachoutHoldUntil(effective, now);
    const healthRef = db.collection('gateway_number_health').doc(session);
    const health = until === null ? undefined : (await tx.get(healthRef)).data();
    tx.set(sessionRef, { reachoutTimelock: effective }, { merge: true });
    if (until !== null) tx.set(healthRef, {
      haltedUntilMs: Math.max(health?.haltedUntilMs ?? 0, until), haltedAtMs: now,
      // Sales AI and Sanad replies read this provenance to distinguish a provider reach-out
      // pause from an independent halt; campaigns, follow-ups and Sanad proactive messages do not.
      reachoutHold: { untilMs: Math.max(health?.haltedUntilMs ?? 0, until),
        priorUntilMs: health?.reachoutHold?.untilMs === health?.haltedUntilMs
          && health?.reachoutHold?.lastFailureAtMs === (health?.lastFailureAtMs ?? null)
          && health?.reachoutHold?.haltedByKind === (health?.haltedByKind ?? null)
          ? health?.reachoutHold?.priorUntilMs ?? 0 : health?.haltedUntilMs ?? 0,
        lastFailureAtMs: health?.lastFailureAtMs ?? null, haltedByKind: health?.haltedByKind ?? null },
    }, { merge: true });
  };
  if (transaction) {
    // Invalidate before the outer commit; never memoise an uncommitted transaction.
    persistedTimelocks.delete(session);
    await write(transaction); return;
  }
  await db.runTransaction(write);
  // Only successful writes are memoised, including an active hold being lifted.
  persistedTimelocks.delete(session);
  persistedTimelocks.set(session, serialized);
  if (persistedTimelocks.size > MAX_PERSISTED_TIMELOCKS) {
    persistedTimelocks.delete(persistedTimelocks.keys().next().value!);
  }
}

export function wahaSendError(endpoint: string, status: number, detail: string): Error {
  let body: Record<string, unknown> | undefined;
  try { body = JSON.parse(detail); } catch { /* non-JSON rejection */ }
  const values: unknown[] = [status];
  const messages: string[] = [detail];
  function visit(value: unknown, depth: number) {
    const obj = record(value); if (!obj || depth > 5) return;
    values.push(obj.code, obj.status, obj.statusCode, typeof obj.error !== 'object' ? obj.error : undefined);
    if (typeof obj.message === 'string') messages.push(obj.message);
    for (const key of ['payload', 'data', 'error', 'response']) visit(obj[key], depth + 1);
  }
  visit(body, 0);
  const hasCode = (n: number) => values.some(c => String(c) === String(n))
    || messages.some(m => new RegExp(`(?:^|\\b(?:error|code)\\s*[:=]?\\s*)${n}\\b`, 'i').test(m));
  const code = hasCode(463), capped = hasCode(475);
  return Object.assign(new Error(`${endpoint} failed: HTTP ${status}${code || capped ? ` — provider ${code ? 463 : 475}` : detail ? ` — ${detail.slice(0, 300)}` : ''}`), {
    status, ...(code || capped ? { providerCode: code ? 463 : 475,
      reachoutTimelock: normalizeReachoutTimelock(body, code ? 463 : 475) } : {}),
  });
}

/** Apply a parsed send rejection to the existing shared number-health hold. */
export async function persistSendEnforcement(db: Firestore, session: string, error: Error, now: number): Promise<void> {
  if (!('providerCode' in error) || (error.providerCode !== 463 && error.providerCode !== 475)) return;
  const lock = 'reachoutTimelock' in error ? error.reachoutTimelock as { endsAtMs: number | null } : undefined;
  const end = lock?.endsAtMs;
  await persistReachoutTimelock(db, session, { isActive: true,
    endsAtMs: typeof end === 'number' && Number.isFinite(end) && end > now ? end : now + 6 * 60 * 60_000 }, now);
}
