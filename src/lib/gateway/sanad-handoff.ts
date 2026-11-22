import { randomUUID } from 'node:crypto';
import { Timestamp, type Firestore, type Query } from 'firebase-admin/firestore';
import { getAdminDb } from '../firebase-admin';
import { hasActiveHuman, isAiNightWindow } from '../whatsapp/ai-policy';
import { decideHandoffRoute, SANAD_HANDOFF_SYNTHETIC_INBOUND, type SanadHandoffRoute } from '../sanad/gateway/handoff';
import { assignGatewayConversation } from './save';
import { generateAndSaveGatewaySuggestion } from './gateway-ai';
import { readSanadRuntimeFresh, type SanadRuntime } from '../sanad/config';
import { parseGatewaySessions, type SanadGatewaySessionDoc } from '../sanad/gateway/config';

export interface SanadHandoffDeps {
  db: Firestore;
  now: () => number;
  hasActiveHuman: typeof hasActiveHuman;
  isAiNightWindow: typeof isAiNightWindow;
  salesAi: typeof generateAndSaveGatewaySuggestion;
  assignGatewayConversation: typeof assignGatewayConversation;
  env?: Record<string, string | undefined>;
  runtimeFresh: () => Promise<SanadRuntime>;
  readSession: (session: string) => Promise<SanadGatewaySessionDoc | null>;
}

/** Gateway-side boundary: Sanad itself must never import the sales model ladder. */
export async function routeSanadHandoffs(opts: {
  gatewayConversationId?: string; limit?: number; budgetMs?: number;
} = {}, injected: Partial<SanadHandoffDeps> = {}) {
  const db = injected.db ?? getAdminDb();
  const deps: SanadHandoffDeps = { db, now: Date.now,
    hasActiveHuman, isAiNightWindow, salesAi: generateAndSaveGatewaySuggestion, assignGatewayConversation,
    runtimeFresh: () => readSanadRuntimeFresh(injected.env ?? process.env, db),
    readSession: async session => session ? (await db.collection('sanad_gateway_sessions').doc(session).get()).data() ?? null : null,
    ...injected };
  const started = Date.now(), clockStarted = deps.now(), budget = Math.max(0, opts.budgetMs ?? 10_000);
  const withinBudget = () => Math.max(Date.now() - started, deps.now() - clockStarted) < budget;
  const counts = { routed: 0, failed: 0, held: 0 };
  if (!withinBudget()) return counts;
  // Handoff convId is the Sanad id, not the gateway id. Resolve through the durable link.
  let linked = opts.gatewayConversationId
    ? (await db.collection('gateway_conversations').doc(opts.gatewayConversationId).get()).data()?.sanad?.convId : null;
  if (opts.gatewayConversationId && !linked) {
    const source = await db.collection('sanad_conversations').where('transport', '==', 'gateway')
      .where('gateway.conversationId', '==', opts.gatewayConversationId).limit(1).get();
    linked = source.docs[0]?.id;
  }
  if (opts.gatewayConversationId && !linked) return counts;
  const scope = (query: Query) => linked ? query.where('convId', '==', linked) : query;
  const limit = Math.max(1, Math.min(100, opts.limit ?? 25));
  const handoffs = db.collection('sanad_handoffs');
  // Equality filters only. Expiry is tested in memory and again inside the claim transaction.
  const pages = await Promise.all(['pending', 'routing'].map(status => scope(handoffs
    .where('transport', '==', 'gateway').where('status', '==', status)).limit(limit).get()));
  const candidates = [...pages[1].docs.filter(doc => Number(doc.data().lease?.untilMs ?? 0) <= deps.now()), ...pages[0].docs].slice(0, limit);
  for (const doc of candidates) {
    if (!withinBudget()) break;
    const token = randomUUID();
    const entry = await db.runTransaction(async tx => {
      const data = (await tx.get(doc.ref)).data();
      if (!data || data.transport !== 'gateway' || (data.status !== 'pending' && data.status !== 'routing')) return null;
      if (data.status === 'routing' && Number(data.lease?.untilMs) > deps.now()) return null;
      tx.update(doc.ref, { status: 'routing', lease: { owner: token, untilMs: deps.now() + 60_000 }, attempts: (Number(data.attempts) || 0) + 1 });
      return data;
    });
    if (!entry) continue;
    const owns = (data: FirebaseFirestore.DocumentData | undefined) => data?.status === 'routing'
      && data.lease?.owner === token && data.lease.untilMs > deps.now();
    try {
      const link = (await db.collection('sanad_conversations').doc(entry.convId).get()).data()?.gateway;
      const gatewayId = link?.conversationId;
      const gatewayRef = typeof gatewayId === 'string' && gatewayId ? db.collection('gateway_conversations').doc(gatewayId) : null;
      const conversation = gatewayRef ? (await gatewayRef.get()).data() : undefined;
      if (!gatewayRef || !conversation) {
        await db.runTransaction(async tx => {
          if (owns((await tx.get(doc.ref)).data())) tx.update(doc.ref, { status: 'failed', failureReason: 'conversation_missing', lease: null });
        });
        counts.failed++; continue;
      }
      if (opts.gatewayConversationId && gatewayId !== opts.gatewayConversationId) { counts.held++; continue; }
      const replies = await db.collection('sanad_outbox').where('convId', '==', entry.convId)
        .where('turnKey', '==', entry.inboundId ?? `evt${entry.atMs}`).get();
      if (replies.docs.some(reply => ['queued', 'sending'].includes(reply.data().status))) {
        await db.runTransaction(async tx => {
          if (owns((await tx.get(doc.ref)).data())) tx.update(doc.ref, { status: 'pending', lease: null });
        });
        counts.held++; continue;
      }
      const brandId = String(conversation.brandId ?? 'unknown');
      const session = String(conversation.channelNumberId ?? '');
      const [runtime, sessionDoc] = await Promise.all([deps.runtimeFresh(), deps.readSession(session)]);
      let route: SanadHandoffRoute = entry.salesAiStartedAtMs !== undefined && entry.salesAiCompletedAtMs === undefined
        ? 'queue' : (entry.routingRoute as SanadHandoffRoute | undefined) ?? decideHandoffRoute({
        reason: entry.reason, priority: entry.priority, moderatorActive: await deps.hasActiveHuman(brandId),
        aiWindow: deps.isAiNightWindow(deps.now()),
      });
      if (route === 'sales_ai' && (!runtime.enabled || runtime.killed || runtime.dryRun
        || !parseGatewaySessions(deps.env ?? process.env).has(session) || !['live', 'transfer_only'].includes(String(sessionDoc?.mode)))) route = 'queue';
      const noteRef = gatewayRef.collection('notes').doc(`sanad_${doc.id}`);
      const prepared = await db.runTransaction(async tx => {
        const current = (await tx.get(doc.ref)).data();
        const fresh = (await tx.get(gatewayRef)).data();
        const note = await tx.get(noteRef);
        if (!owns(current) || !fresh) return false;
        if (!note.exists) tx.create(noteRef, { text: entry.noteAr, createdBy: 'sanad-system', createdByName: 'سند',
          createdAt: Timestamp.fromMillis(deps.now()), isPinned: false });
        tx.update(doc.ref, { routingRoute: route });
        if (route !== 'sales_ai') tx.set(gatewayRef, { escalated: true, escalatedAt: Timestamp.fromMillis(deps.now()),
          escalationReason: 'sanad:' + entry.reason }, { merge: true });
        return true;
      });
      if (!prepared) continue;
      if (route === 'moderator') await deps.assignGatewayConversation(gatewayId, brandId);
      if (route === 'sales_ai') {
        // Checkpoint a possibly sending call before entering it. A crashed/ambiguous call must never auto-send twice.
        const call = await db.runTransaction(async tx => {
          const current = (await tx.get(doc.ref)).data();
          if (!owns(current) || current?.salesAiStartedAtMs !== undefined) return false;
          tx.update(doc.ref, { salesAiStartedAtMs: deps.now() });
          return true;
        });
        if (call) {
          const line = SANAD_HANDOFF_SYNTHETIC_INBOUND[entry.reason as keyof typeof SANAD_HANDOFF_SYNTHETIC_INBOUND];
          await deps.salesAi(gatewayId, `sanad_${doc.id}`, brandId, String(conversation.channelNumberId ?? ''), undefined,
            { syntheticInbound: line, afterSanadHandoff: true });
          await db.runTransaction(async tx => {
            if (owns((await tx.get(doc.ref)).data())) tx.update(doc.ref, { salesAiCompletedAtMs: deps.now() });
          });
        }
        const latest = (await db.collection('gateway_messages').where('conversationId', '==', gatewayId)
          .orderBy('timestamp', 'desc').limit(1).get()).docs[0]?.data();
        if (latest?.sentBy !== 'ai-gateway' || !(latest.timestamp?.toMillis?.() > entry.atMs)) route = 'queue';
      }
      const finished = await db.runTransaction(async tx => {
        const current = (await tx.get(doc.ref)).data();
        const fresh = (await tx.get(gatewayRef)).data();
        if (!owns(current)) return false;
        tx.update(doc.ref, { status: 'routed', route, routingRoute: route, routedAtMs: deps.now(), lease: null });
        if (fresh && route === 'queue') tx.set(gatewayRef, { escalated: true, escalatedAt: Timestamp.fromMillis(deps.now()),
          escalationReason: 'sanad:' + entry.reason }, { merge: true });
        // Never overwrite a newer handoff or recreate a conversation deleted during routing.
        if (fresh && fresh.sanad?.handoff?.atMs === entry.atMs && fresh.sanad.handoff.reason === entry.reason) {
          tx.set(gatewayRef, { sanad: { handoff: { status: 'routed', route } } }, { merge: true });
        }
        return true;
      });
      if (finished) counts.routed++;
    } catch (error) {
      // Leave the lease in place; the next run retries once it expires.
      console.error('[sanad-handoff] routing failed', error instanceof Error ? error.name : 'UnknownError');
      counts.failed++;
    }
  }
  return counts;
}
