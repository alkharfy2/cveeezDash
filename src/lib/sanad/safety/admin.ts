import type { Firestore } from 'firebase-admin/firestore';
import { liveDeliveryEnabled, readSanadRuntimeFresh, SANAD_RUNTIME_DOC } from '../config';
import { allocationCustomerLabel } from '../alloc/presentation';
import type { Conversation } from '../funnel/store';
import { CUSTOMER_KILLS, KILL_REASONS, type KillReason } from './kill';

type Env = Record<string, string | undefined>;
const LIST_CAP = 200;

/** Admin view for the «الأمان» page. Bounded reads; labels only (no names, phones, CVs or message bodies). */
export async function safetyAdminView(db: Firestore, env: Env = process.env) {
  const [runtime, doc, kills, subscriptions] = await Promise.all([
    readSanadRuntimeFresh(env, db), db.doc(SANAD_RUNTIME_DOC).get(),
    db.collection(CUSTOMER_KILLS).where('killed', '==', true).limit(LIST_CAP).get(),
    db.collection('sanad_subscriptions').where('status', '==', 'active').select('test', 'endsAtMs').limit(LIST_CAP).get(),
  ]);
  const killRows = new Map(kills.docs.map(row => [row.id, row.data()]));
  const ids = [...new Set([...subscriptions.docs.map(row => row.id), ...killRows.keys()])];
  const labels = new Map<string, ReturnType<typeof allocationCustomerLabel>>();
  for (let i = 0; i < ids.length; i += 100) {
    const rows = await db.getAll(...ids.slice(i, i + 100).map(id => db.doc(`sanad_conversations/${id}`)),
      { fieldMask: ['gateway.conversationId', 'gateway.session', 'sim.label'] });
    rows.forEach(row => labels.set(row.id, allocationCustomerLabel(row.data() as Partial<Conversation> | undefined)));
  }
  const reasonOf = (value: unknown): KillReason => KILL_REASONS.includes(value as KillReason) ? value as KillReason : 'other';
  const stored = doc.data() ?? {};
  const now = Date.now();
  const customers = ids.map(convId => {
    const sub = subscriptions.docs.find(row => row.id === convId)?.data(), kill = killRows.get(convId);
    return { convId, customer: labels.get(convId) ?? allocationCustomerLabel(undefined),
      subscribed: !!sub && typeof sub.endsAtMs === 'number' && sub.endsAtMs > now, test: sub?.test === true,
      killed: !!kill, reason: kill ? reasonOf(kill.reason) : null, killedAtMs: typeof kill?.atMs === 'number' ? kill.atMs : null };
  }).sort((a, b) => Number(b.killed) - Number(a.killed) || a.convId.localeCompare(b.convId));
  return {
    runtime: { enabled: runtime.enabled, killed: runtime.killed, dryRun: runtime.dryRun },
    // Runtime conditions and the separate opt-in for paying customers' daily deliveries.
    conditions: {
      enabled: (env.SANAD_ENABLED ?? '').trim().toLowerCase() === 'true',
      production: env.NODE_ENV === 'production',
      envDryRunOff: (env.SANAD_DRY_RUN ?? '').trim().toLowerCase() === 'false',
      docDryRunOff: stored.dryRun === false,
      liveDelivery: liveDeliveryEnabled(env),
      envKill: (env.SANAD_KILL ?? '').trim().toLowerCase() === 'true',
      docKill: stored.killed === true,
    },
    customers, truncated: subscriptions.size >= LIST_CAP || kills.size >= LIST_CAP,
  };
}
export type SafetyAdminView = Awaited<ReturnType<typeof safetyAdminView>>;
