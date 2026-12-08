import type { Firestore } from 'firebase-admin/firestore';

const persistedTimelocks = new Map<string, string>();
const MAX_PERSISTED_TIMELOCKS = 200;

/** Only provider enforcement state is retained; never retain arbitrary provider bodies. */
export function normalizeReachoutTimelock(value: unknown): { isActive: boolean; endsAtMs: number | null } | undefined {
  if (!value || typeof value !== 'object') return;
  const obj = value as Record<string, unknown>;
  const raw = obj.reachoutTimelock ?? (obj.me as Record<string, unknown> | undefined)?.reachoutTimelock;
  if (!raw || typeof raw !== 'object') return;
  const lock = raw as Record<string, unknown>;
  if (typeof lock.isActive !== 'boolean') return;
  const end = lock.timeEnforcementEnds;
  const numeric = typeof end === 'number' ? end : typeof end === 'string' && /^\d+(?:\.\d+)?$/.test(end) ? Number(end) : NaN;
  const ms = Number.isFinite(numeric) ? (numeric < 1e12 ? numeric * 1000 : numeric)
    : typeof end === 'string' ? Date.parse(end) : NaN;
  return { isActive: lock.isActive, endsAtMs: Number.isFinite(ms) && ms > 0 && ms <= 8.64e15 ? ms : null };
}
export function reachoutHoldUntil(lock: { isActive?: boolean; endsAtMs?: number | null } | undefined, now: number): number | null {
  if (!lock?.isActive) return null;
  return typeof lock.endsAtMs !== 'number' || !Number.isFinite(lock.endsAtMs)
    ? now + 5 * 60_000 : lock.endsAtMs > now ? lock.endsAtMs : null;
}

/** A provider hold applies to this number across all users of the shared send slot. */
export async function persistReachoutTimelock(db: Firestore, session: string,
  lock: NonNullable<ReturnType<typeof normalizeReachoutTimelock>>, now: number): Promise<void> {
  const serialized = JSON.stringify({ isActive: lock.isActive, endsAtMs: lock.endsAtMs });
  if (persistedTimelocks.get(session) === serialized) return;
  const until = reachoutHoldUntil(lock, now);
  await db.runTransaction(async tx => {
    const healthRef = db.collection('gateway_number_health').doc(session);
    const health = until === null ? undefined : (await tx.get(healthRef)).data();
    tx.set(db.collection('gateway_sessions').doc(session), { reachoutTimelock: lock }, { merge: true });
    if (until !== null) tx.set(healthRef, {
      haltedUntilMs: Math.max(health?.haltedUntilMs ?? 0, until), haltedAtMs: now,
      // Additive provenance only: shared gateway callers keep the exact same halt. Sanad can
      // distinguish this provider reach-out pause from an independent manual/failure halt.
      reachoutHold: { untilMs: Math.max(health?.haltedUntilMs ?? 0, until),
        priorUntilMs: health?.reachoutHold?.untilMs === health?.haltedUntilMs
          && health?.reachoutHold?.lastFailureAtMs === (health?.lastFailureAtMs ?? null)
          && health?.reachoutHold?.haltedByKind === (health?.haltedByKind ?? null)
          ? health?.reachoutHold?.priorUntilMs ?? 0 : health?.haltedUntilMs ?? 0,
        lastFailureAtMs: health?.lastFailureAtMs ?? null, haltedByKind: health?.haltedByKind ?? null },
    }, { merge: true });
  });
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
  const nested = body?.error && typeof body.error === 'object' ? body.error as Record<string, unknown> : undefined;
  const code = status === 463 || [body?.code, body?.error, body?.statusCode, body?.status,
    nested?.code, nested?.statusCode, nested?.status].some(c => String(c) === '463')
    || /(?:^|\b(?:error|code)\s*[:=]?\s*)463\b/i.test(String(body?.message ?? nested?.message ?? detail));
  const capped = status === 475 || [body?.code, body?.error, body?.statusCode, body?.status,
    nested?.code, nested?.statusCode, nested?.status].some(c => String(c) === '475')
    || /(?:^|\b(?:error|code)\s*[:=]?\s*)475\b/i.test(String(body?.message ?? nested?.message ?? detail));
  return Object.assign(new Error(`${endpoint} failed: HTTP ${status}${detail ? ` — ${detail.slice(0, 300)}` : ''}`), {
    status, ...(code || capped ? { providerCode: code ? 463 : 475,
      reachoutTimelock: normalizeReachoutTimelock(body) ?? normalizeReachoutTimelock(nested) } : {}),
  });
}

