import { erasureActive } from '../funnel/erasure';
import { randomUUID } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { liveDeliveryEnabled, readSanadRuntimeFresh } from '../config';
import { readDailyConfig } from '../daily/config';
import { conversationIdFor } from '../funnel/ids';
import { readCustomerKill } from '../safety/kill';
import { sanadLog } from '../redact';
import { GatewayActionError, performGatewayAction, type GatewayActionDeps } from './actions';
import { listHold, systemReturnDue, type GatewaySanadField } from './ownership';
import { gatewayIdentity } from './identity';
import { waitingSince } from './action-rules';
import { uncappedReplies } from '@/lib/gateway/sanad-reply-limit';

/** #180: on Dec 28 a colleague's question at 09:05 cancelled the first list of the only paying customer. The chat now comes back to Sanad, without a word of
 * its own, right before the list goes out. `busy`: something else is at work in the chat, try again. `held`: money or a crisis, a person finishes first. */
export async function returnForList(deps: Omit<GatewayActionDeps, 'runtimeFresh' | 'authorize'>, input: {
  convId: string; gatewayConversationId: string; nowMs: number;
}): Promise<'ready' | 'busy' | 'held'> {
  const { db } = deps, id = input.gatewayConversationId;
  const g = (await db.collection('gateway_conversations').doc(id).get()).data(), s = g?.sanad as GatewaySanadField | undefined;
  const hold = g && !g.optedOut ? listHold(s) : 'none';
  if (hold !== 'return') return hold === 'hold' ? 'held' : 'ready';
  if (conversationIdFor('gateway', gatewayIdentity(id, g!).chatKey, deps.env ?? process.env) !== input.convId) return 'held';
  try {
    await performGatewayAction({ ...deps, runtimeFresh: () => readSanadRuntimeFresh(deps.env, db) }, { conversationId: id, action: 'return',
      uid: 'sanad-daily-list', role: 'system', atMs: input.nowMs, automatic: true, quiet: true, listDue: true, expectedSeq: s!.seq });
    return 'ready';
  } catch (error) {
    sanadLog.warn('gateway:list-return', 'return_deferred', { convId: input.convId, reason: error instanceof GatewayActionError ? error.message : 'error' });
    return 'busy';
  }
}

/** Existing daily tick, including before digest time. Bounded rotating scan; a global lease
 * prevents overlapping ticks from reading the same page. No per-customer monitoring rows. */
export async function runSystemHandoffReturns(deps: Omit<GatewayActionDeps, 'runtimeFresh'>, opts: {
  nowMs: number; budgetMs?: number; onlyConvId?: string;
}): Promise<void> {
  if (opts.onlyConvId || !liveDeliveryEnabled(deps.env)) return;
  const runtime = await readSanadRuntimeFresh(deps.env, deps.db);
  if (!runtime.enabled || runtime.killed || runtime.dryRun || !(await readDailyConfig(deps.db)).enabled) return;
  const ref = deps.db.doc('sanad_digest_runs/system_handoff_returns'), token = randomUUID(), started = Date.now();
  try {
    const pass = await deps.db.runTransaction(async tx => {
      const old = (await tx.get(ref)).data();
      if ((old?.untilMs ?? 0) > opts.nowMs) return null;
      const next = { after: old?.after ?? null, token, untilMs: opts.nowMs + 60_000 };
      tx.set(ref, next); return next;
    });
    if (!pass) return;
    try {
      let q = deps.db.collection('gateway_conversations').where('sanad.owner', '==', 'human')
        .orderBy(FieldPath.documentId()).limit(25);
      // Filter protected inside this bounded page: one equality + __name__ uses
      // the built-in single-field index, without a composite index dependency.
      if (pass.after) q = q.startAfter(pass.after);
      const page = await q.get();
      let after = pass.after;
      for (const row of page.docs) {
        if (Date.now() - started >= (opts.budgetMs ?? 4000)) break;
        after = row.id;
        const g = row.data(), s = g.sanad as GatewaySanadField;
        if (!systemReturnDue(s, opts.nowMs, uncappedReplies(g.channelNumberId), waitingSince(g)) || g.optedOut) continue;
        if (!s.convId) continue; // Legacy/unbound inventory is never claimed automatically.
        const c = (await deps.db.doc(`sanad_conversations/${s.convId}`).get()).data();
        const sub = (await deps.db.doc(`sanad_subscriptions/${s.convId}`).get()).data();
        if (!c || c.transport !== 'gateway' || erasureActive(c.state, c.purge) || c.gateway?.conversationId !== row.id || sub?.test === true
          || c.state?.stoppedAtMs != null
          || await readCustomerKill(deps.db, s.convId)) continue;
        try {
          await performGatewayAction({ ...deps, runtimeFresh: () => readSanadRuntimeFresh(deps.env, deps.db) }, {
            conversationId: row.id, action: 'return', uid: 'sanad-auto-return', role: 'system',
            atMs: opts.nowMs, automatic: true, expectedSeq: s.seq,
          });
        } catch { sanadLog.warn('gateway:auto-return', 'return_deferred'); }
      }
      await deps.db.runTransaction(async tx => {
        if ((await tx.get(ref)).data()?.token === token) tx.update(ref, {
          after: page.size < 25 && (page.empty || after === page.docs.at(-1)?.id) ? null : after,
        });
      });
    } finally {
      await deps.db.runTransaction(async tx => {
        if ((await tx.get(ref)).data()?.token === token) tx.update(ref, { untilMs: 0 });
      });
    }
  } catch { sanadLog.error('gateway:auto-return', 'pass_failed'); }
}
