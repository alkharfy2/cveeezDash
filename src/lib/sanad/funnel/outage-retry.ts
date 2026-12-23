import { runFunnelTurn, type FunnelTurnDeps } from './runner';
import type { Conversation } from './store';
import { gatewayErasureActive, type GatewaySanadField } from '../gateway/ownership';
import { safeErrorDetail, sanadLog } from '../redact';
import { FUNNEL_LIMITS } from './types';

/** Owner 5-أ (Dec 21): an outage while building a subscriber's CV is retried by Sanad itself (FUNNEL_LIMITS.outageRetry*). */
const PAGE = 10;

/** Stable per scheduled attempt, so a crashed tick that retries the same attempt is deduplicated by the runner. */
export const outageRetryId = (r: { kind: string; attempt: number; dueAtMs: number }): string =>
  `${r.kind}_${r.attempt}_${r.dueAtMs}`;

/**
 * Called from the 2-minute gateway tick. One bounded range query on `state.outageRetry.dueAtMs` (Firestore's
 * automatic single-field index; no composite index). Rows exist only while a retry is pending, so an idle system
 * reads nothing but an empty page. The engine re-checks everything under the conversation lease.
 */
export async function runOutageRetries(deps: FunnelTurnDeps, opts: { nowMs: number; budgetMs?: number }): Promise<{ attempted: number }> {
  const counts = { attempted: 0 }, started = Date.now(), runtime = deps.runtime;
  if (!runtime?.enabled || runtime.killed || (opts.budgetMs ?? 8000) <= 0) return counts;
  let rows;
  try {
    const col = deps.db.collection('sanad_conversations');
    // Audit Dec 21: the same tick lapses STOP/erasure questions unanswered for 24 h (the engine clears them on any
    // input), so `confirming_control` cannot pause daily lists forever. Both are single-field range queries.
    const [due, lapsed] = await Promise.all([
      col.where('state.outageRetry.dueAtMs', '<=', opts.nowMs).orderBy('state.outageRetry.dueAtMs').limit(PAGE).get(),
      col.where('state.pendingControl.atMs', '<=', opts.nowMs - FUNNEL_LIMITS.controlConfirmTtlMs).orderBy('state.pendingControl.atMs').limit(PAGE).get(),
    ]);
    rows = [...new Map([...due.docs, ...lapsed.docs].map(d => [d.id, d])).values()];
  } catch (error) { sanadLog.error('funnel:outage-retry', 'query failed', safeErrorDetail(error)); return counts; }
  for (const row of rows) {
    if (Date.now() - started >= (opts.budgetMs ?? 8000)) break;
    const conv = row.data() as Conversation;
    const retry = conv.state?.outageRetry ?? (conv.state?.pendingControl
      ? { kind: 'control', attempt: 0, dueAtMs: conv.state.pendingControl.atMs } : null);
    if (!retry || (conv.transport === 'gateway' && !conv.gateway)) continue;
    counts.attempted++;
    try {
      const sanad = conv.gateway ? (await deps.db.collection('gateway_conversations').doc(conv.gateway.conversationId).get()).data()?.sanad as GatewaySanadField | undefined : undefined;
      const blocked = gatewayErasureActive(sanad) || sanad?.stopRequestedAtMs != null || sanad?.stopInboundAtMs != null;
      await runFunnelTurn({ ...deps, nowMs: opts.nowMs }, {
        transport: conv.transport, existingConvId: row.id, chatKey: '', numberKey: '',
        input: { kind: 'retry_due', retryId: outageRetryId(retry), atMs: opts.nowMs, ...(blocked ? { blocked } : {}) },
        ...(conv.gateway ? { gateway: { gatewayConversationId: conv.gateway.conversationId, session: conv.gateway.session,
          workId: null, messageDocId: null, storedFileId: null } } : {}),
      });
    } catch (error) {
      sanadLog.error('funnel:outage-retry', 'turn failed', { convId: row.id, ...safeErrorDetail(error) });
    }
  }
  return counts;
}
