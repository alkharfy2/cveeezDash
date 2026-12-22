import { runFunnelTurn, type FunnelTurnDeps } from '../funnel/runner';
import { sanadLog } from '../redact';
import { readSanadPlans } from './config';
import { appendFreePeriod, expiryDecision, extensionCap, guaranteeExtensionsUsed } from './subscription';
import { releaseSeat, subscriptionRef, SANAD_SUBSCRIPTIONS_COLLECTION } from './store';
import { subscriptionTransport } from './transport';
import type { Subscription } from './types';

/** pending stays set until commitTurn succeeds. Activation reserves only after this fence clears. */
export async function deliverExpiryTurn(deps: FunnelTurnDeps, convId: string, nowMs: number): Promise<boolean> {
  const ref = subscriptionRef(deps.db, convId), sub = (await ref.get()).data() as Subscription | undefined;
  if (!sub?.expiryTurnPending || (sub.pendingActivationId && !sub.pendingActivationAwaiting) || (sub.status !== 'expired' && sub.status !== 'ended')) return false;
  const transport = await subscriptionTransport(deps.db, sub, deps.env ?? process.env, nowMs);
  if (!transport) return false;
  const turn = await runFunnelTurn({ ...deps, nowMs }, { ...transport, input: { kind: 'expired', atMs: sub.expiredAtMs ?? nowMs } });
  if (turn.status !== 'ok') return false;
  await deps.db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data() as Subscription | undefined;
    if (current?.expiryTurnPending && (!current.pendingActivationId || current.pendingActivationAwaiting) && current.status === sub.status && current.expiredAtMs === sub.expiredAtMs)
      tx.update(ref, { expiryTurnPending: false, updatedAtMs: nowMs });
  });
  return true;
}
export async function expireDueSubscriptions(deps: FunnelTurnDeps, opts: { nowMs: number; budgetMs: number; limit?: number }) {
  const started = Date.now(), limit = Math.min(500, Math.max(1, Math.floor(opts.limit ?? 50)));
  const collection = deps.db.collection(SANAD_SUBSCRIPTIONS_COLLECTION);
  const [pending, ended, due] = await Promise.all([
    collection.where('status', '==', 'expired').where('expiryTurnPending', '==', true).limit(limit).get(),
    collection.where('status', '==', 'ended').where('expiryTurnPending', '==', true).limit(limit).get(),
    collection.where('status', '==', 'active').where('endsAtMs', '<=', opts.nowMs).orderBy('endsAtMs').limit(limit).get(),
  ]);
  const counts = { expired: 0, extended: 0, turns: 0 };
  const docs = [...new Map([...pending.docs, ...ended.docs, ...due.docs].map(d => [d.id, d])).values()];
  for (const doc of docs) {
    if (Date.now() - started >= opts.budgetMs) break;
    try {
      const action = await deps.db.runTransaction(async tx => {
        const sub = (await tx.get(doc.ref)).data() as Subscription | undefined;
        if (!sub || (sub.pendingActivationId && !sub.pendingActivationAwaiting) || sub.status !== 'active' || sub.endsAtMs === null || sub.endsAtMs > opts.nowMs) return null;
        const config = await readSanadPlans(deps.db, tx);
        if (expiryDecision(sub, config) === 'extend_guarantee') {
          try {
            const next = appendFreePeriod(sub, { kind: 'extension_guarantee', days: config.guarantee.extendStepDays, by: 'system', nowMs: opts.nowMs });
            const used = guaranteeExtensionsUsed(sub) + 1;
            next.flags.guaranteeExtended = true; next.flags.guaranteeExtensions = used; tx.set(doc.ref, next);
            if (used >= extensionCap(sub, config))
              sanadLog.warn('plans', 'Guarantee extension cap reached; subscription will expire at the new end', { convId: doc.id, extensions: used });
            return 'extended';
          } catch (error) {
            // B1 defence in depth: if the extension cannot be recorded (e.g. period_limit), fall through
            // to a real expiry below — never leave the subscription active forever holding its seat.
            if (!(error instanceof Error) || error.message !== 'period_limit') throw error;
            sanadLog.warn('plans', 'Guarantee extension blocked by period limit; expiring instead', { convId: doc.id });
          }
        } else if (!sub.test && guaranteeExtensionsUsed(sub) >= extensionCap(sub, config)) {
          sanadLog.warn('plans', 'Subscription expiring after guarantee extension cap', { convId: doc.id, extensions: guaranteeExtensionsUsed(sub) });
        }
        await releaseSeat(deps.db, tx, sub);
        tx.update(doc.ref, { status: 'expired', expiredAtMs: opts.nowMs, seatHeld: false, expiryTurnPending: true, updatedAtMs: opts.nowMs });
        return 'expired';
      });
      if (action) counts[action]++;
      if (await deliverExpiryTurn(deps, doc.id, opts.nowMs)) counts.turns++;
    } catch { sanadLog.warn('plans', 'Expiry deferred', { convId: doc.id }); }
  }
  return counts;
}
export async function endSubscriptionNow(deps: FunnelTurnDeps, convId: string, opts: { by: string; nowMs: number }) {
  let reason: 'not_active' | 'activation_in_progress' | null = null;
  const ended = await deps.db.runTransaction(async tx => {
    const ref = subscriptionRef(deps.db, convId), sub = (await tx.get(ref)).data() as Subscription | undefined;
    reason = null;
    if (!sub || sub.status !== 'active') { reason = 'not_active'; return false; }
    if (sub.pendingActivationId && !sub.pendingActivationAwaiting) { reason = 'activation_in_progress'; return false; }
    await releaseSeat(deps.db, tx, sub);
    tx.update(ref, { status: 'ended', endsAtMs: opts.nowMs, expiredAtMs: opts.nowMs, seatHeld: false,
      periods: sub.periods.map(p => p.endMs > opts.nowMs && p.endedAtMs == null ? { ...p, endedAtMs: opts.nowMs } : p),
      flags: { ...sub.flags, endedBy: opts.by }, expiryTurnPending: true, updatedAtMs: opts.nowMs });
    return true;
  });
  const delivered = await deliverExpiryTurn(deps, convId, opts.nowMs);
  // Assigned inside the transaction callback, so spell the type out (flow analysis would say `null`).
  return { ended, delivered, reason: reason as 'not_active' | 'activation_in_progress' | null };
}
