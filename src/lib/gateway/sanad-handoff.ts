import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp, type Firestore, type Query } from 'firebase-admin/firestore';
import { getAdminDb } from '../firebase-admin';
import { hasActiveHuman } from '../whatsapp/ai-policy';
import { canAccessBrand } from '../whatsapp/brand-access';
import { getCurrentShiftSlot, getOnShiftModerators, getShiftConfig } from '../shift-service';
import { sendPushToUsers } from '../push-fcm';
import { sendOwnerWhatsApp } from '../notify/staff-sender';
import { opsAlertId } from '../sanad/ops/alert';
import { gatewayLogRef } from '../sanad/gateway/ids';
import { decideHandoffRoute, SANAD_HANDOFF_SYNTHETIC_INBOUND, type SanadHandoffRoute } from '../sanad/gateway/handoff';
import { assignGatewayConversation } from './save';
import { gatewaySuggestionReason, generateAndSaveGatewaySuggestion, loadRuntimeGatewayBrands } from './gateway-ai';
import { gatewayAutoSendSwitches } from './gateway-autosend';
import { readSanadRuntimeFresh, type SanadRuntime } from '../sanad/config';
import { parseGatewaySessions, type SanadGatewaySessionDoc } from '../sanad/gateway/config';
import { PAYMENT_LOOK_MS } from '../sanad/gateway/ownership';
import { checkSanadPayment, type PaymentCheck } from './sanad-payment-check';

/** Claim held while the sales AI generates and sends (the routing claim itself is 60 s). */
const SALES_AI_LEASE_MS = 180_000;

export interface SanadHandoffDeps {
  db: Firestore;
  now: () => number;
  hasActiveHuman: typeof hasActiveHuman;
  salesAiSwitches: (brandId: string) => ReturnType<typeof gatewayAutoSendSwitches>;
  salesAi: typeof generateAndSaveGatewaySuggestion;
  alertHuman: (input: HandoffAlert) => Promise<void>;
  assignGatewayConversation: typeof assignGatewayConversation;
  env?: Record<string, string | undefined>;
  runtimeFresh: () => Promise<SanadRuntime>;
  readSession: (session: string) => Promise<SanadGatewaySessionDoc | null>;
  /** #156: looks for the money in the payment messages, and activates when it is proven. */
  checkPayment: (handoffId: string, entry: FirebaseFirestore.DocumentData, conversation: FirebaseFirestore.DocumentData) => Promise<PaymentCheck>;
}

interface HandoffAlert {
  gatewayId: string; handoffId: string; brandId: string; reason: string;
  /** Sanad keeps the chat; the owner only has to know. */
  stays?: boolean;
  /** Which reminder this is, for a payment nobody confirmed yet. */
  reminder?: number;
  /** What the payment messages say about their transfer (#156). */
  finding?: string;
  /** The money came and Sanad activated the subscription: nothing to do. */
  verified?: boolean;
  clientName?: string; assignedModerator?: string;
  /** Owner 2026-12-25: a CV or LinkedIn order reaches his WhatsApp whoever answers it. Nobody else is notified for that alone. */
  ownerOnly?: boolean;
  clientPhone?: string;
}

const STAYS_LABELS: Record<string, string> = {
  human_request: 'طلب يكلّم حد من الفريق', price: 'السعر غالي عليه ومحتاج رد منك', payment: 'عنده مشكلة في الدفع', subscribe: 'عايز يشترك',
  extraction_failed: 'سند معرفش يقرا الـ CV بتاعه', preview_failed: 'البحث ليه فشل', paywall_media: 'بعت مرفق سند مش بيقراه',
};
function handoffLabel(reason: string): string {
  switch (reason) {
    case 'payment': return 'بعت صورة أو قال إنه حوّل. راجع المحادثة، ولو التحويل وصل فعّل الاشتراك';
    case 'distress': return 'كلامه فيه أزمة نفسية. كلّمه بنفسك';
    case 'cv_request': return 'عايز يعمل CV';
    case 'linkedin_request': return 'عايز يظبط بروفايله على LinkedIn';
    case 'no_cv': return 'معندوش CV وعايز يعمل واحد';
    case 'price_cv': return 'بيسأل عن سعر الـ CV';
    case 'both': case 'mixed': return 'عايز CV وبيدوّر على شغل';
    default: return 'محتاج حد من الفريق';
  }
}

/** The text of the WhatsApp to the owner. `isOrder`: the number and the chat link, ready to be answered. */
export function ownerAlertText(input: HandoffAlert & { title: string; name: string; label: string; link: string }): string {
  const digits = (input.clientPhone ?? '').replace(/\D/gu, '');
  const phone = !isOrder(input.reason) ? null : /^\d{10,15}$/u.test(digits) ? `رقمه: +${digits}` : 'رقمه مش ظاهر في واتساب، كلّمه من لينك المحادثة';
  return [input.title, `العميل: ${input.name}`, phone, input.label, `https://dash.cveeez.net${input.link}`].filter(Boolean).join('\n');
}
const isOrder = (reason: string): boolean => Object.hasOwn(SANAD_HANDOFF_SYNTHETIC_INBOUND, reason);

async function alertHuman(db: Firestore, input: HandoffAlert): Promise<void> {
  const title = isOrder(input.reason) ? input.reason === 'linkedin_request' ? '📄 عميل محتاج LinkedIn' : '📄 عميل محتاج CV' : input.verified ? '✅ اشتراك جديد في سند' : input.stays ? '🔔 عميل في سند محتاج يوصلك'
    : input.reason === 'payment' ? input.reminder ? '💰 لسه مستني تأكيد الدفع' : '💰 تحويل محتاج مراجعة في سند' : '🚨 عميل من سند مستني رد';
  const name = input.clientName || 'عميل';
  const label = input.verified ? input.finding! : input.stays ? `${input.finding ?? STAYS_LABELS[input.reason] ?? (isOrder(input.reason) ? handoffLabel(input.reason) : null) ?? 'سند مفهمش رسالته'}. سند مكمّل معاه لحد ما ترد` : input.finding ?? handoffLabel(input.reason);
  const link = `/dashboard/whatsapp?conversation=${encodeURIComponent(input.gatewayId)}&channel=gateway`;
  const push = async () => {
    const recipients = new Set<string>();
    if (input.assignedModerator) recipients.add(input.assignedModerator);
    try {
      const { day, shift, ymd } = getCurrentShiftSlot(await getShiftConfig());
      const ids = shift ? await getOnShiftModerators(day, shift, ymd) : [];
      if (ids.length) {
        const users = await db.getAll(...ids.map(uid => db.collection('users').doc(uid)));
        for (const user of users) if (canAccessBrand(user.data(), input.brandId)) recipients.add(user.id);
      }
    } catch { console.error('[sanad-handoff] roster_failed'); }
    await sendPushToUsers({ event: 'whatsapp_escalation', includeAdmins: true, userIds: [...recipients],
      title, body: `${name} — ${label}.${input.stays || input.verified ? '' : ' محدش رد عليه لسه.'}`, link });
  };
  const whatsapp = async () => {
    const result = await sendOwnerWhatsApp(ownerAlertText({ ...input, title, name, label, link }),
      { kind: 'handoff_alert', ref: opsAlertId(input.handoffId + (input.verified ? '_ok' : input.reminder ? `_${input.reminder}` : '')) });
    if (!result.ok) console.error('[sanad-handoff] whatsapp_failed', result.reason);
  };
  await Promise.all([
    input.ownerOnly ? null : push().catch(() => console.error('[sanad-handoff] push_failed')),
    whatsapp().catch(() => console.error('[sanad-handoff] whatsapp_failed')),
  ]);
}

/** Money waits for one person: said again after half an hour, two hours and six, until somebody answers in the chat or activates the subscription. */
const PAYMENT_REMINDERS_MS = [30 * 60_000, 2 * 3_600_000, 6 * 3_600_000];
export async function remindUnconfirmedPayments(injected: Partial<Pick<SanadHandoffDeps, 'db' | 'now' | 'alertHuman'>> = {}): Promise<number> {
  const db = injected.db ?? getAdminDb(), now = (injected.now ?? Date.now)(), alert = injected.alertHuman ?? (input => alertHuman(db, input));
  let sent = 0;
  try {
    // One automatic single-field index; the field is removed with the last reminder.
    for (const doc of (await db.collection('sanad_handoffs').where('remindAtMs', '<=', now).limit(5).get()).docs) {
      const due = await db.runTransaction(async tx => {
        const entry = (await tx.get(doc.ref)).data();
        if (!entry || !(entry.remindAtMs <= now)) return null;
        const gatewayId = (await tx.get(db.collection('sanad_conversations').doc(entry.convId))).data()?.gateway?.conversationId;
        const g = gatewayId ? (await tx.get(db.collection('gateway_conversations').doc(gatewayId))).data() : undefined;
        const open = g?.sanad?.owner === 'human' && g.sanad.handoff?.atMs === entry.atMs && !((g.sanad.lastStaffMessageAtMs ?? 0) > entry.atMs);
        const reminder = (Number(entry.reminders) || 0) + 1, next = PAYMENT_REMINDERS_MS[reminder];
        tx.update(doc.ref, { reminders: open ? reminder : reminder - 1, remindAtMs: open && next ? now + next : FieldValue.delete() });
        return open ? { gatewayId: gatewayId as string, reminder, brandId: String(g!.brandId ?? 'unknown'), clientName: g!.clientName, assignedModerator: undefined,
          ...(entry.findingAr ? { finding: String(entry.findingAr) } : {}) } : null;
      });
      if (due) { await alert({ ...due, handoffId: doc.id, reason: 'payment' }); sent++; }
    }
  } catch { console.error('[sanad-handoff] payment_reminder_failed'); }
  return sent;
}
/** The message normally comes within seconds. When the phone that forwards the messages was off it comes later: looked for every two minutes at first,
 * then every quarter of an hour, for a day, unless somebody answered in the chat. */
const RECHECK_SOON_MS = 2 * 60_000, RECHECK_LATER_MS = 15 * 60_000;
const withRecheck = (check: PaymentCheck): string => check.again && !check.stuck ? `${check.findingAr}. سند هيفضل يراجع الرسايل، ولو التحويل اتأكد هيفعّله لوحده` : check.findingAr;
const verifiedPatch = (check: PaymentCheck, atMs: number) => ({ status: 'routed', route: 'verified', routedAtMs: atMs, humanAlertAtMs: atMs, lease: null,
  findingAr: check.findingAr, remindAtMs: FieldValue.delete(), recheckAtMs: FieldValue.delete() });
export async function recheckWaitingPayments(injected: Partial<Pick<SanadHandoffDeps, 'db' | 'now' | 'alertHuman' | 'checkPayment' | 'runtimeFresh' | 'env'>> = {}): Promise<{ settled: number }> {
  const db = injected.db ?? getAdminDb(), now = injected.now ?? Date.now, env = injected.env ?? process.env, counts = { settled: 0 };
  const check = injected.checkPayment ?? ((id, entry, g) => checkSanadPayment({ db, now, env, runtimeFresh: injected.runtimeFresh ?? (() => readSanadRuntimeFresh(env, db)) }, id, entry, g));
  const alert = injected.alertHuman ?? (input => alertHuman(db, input));
  try {
    for (const doc of (await db.collection('sanad_handoffs').where('recheckAtMs', '<=', now()).limit(5).get()).docs) {
      const due = await db.runTransaction(async tx => {
        const entry = (await tx.get(doc.ref)).data(), at = now();
        if (!entry || !(entry.recheckAtMs <= at)) return null;
        const gatewayId = (await tx.get(db.collection('sanad_conversations').doc(entry.convId))).data()?.gateway?.conversationId;
        const g = gatewayId ? (await tx.get(db.collection('gateway_conversations').doc(gatewayId))).data() : undefined, age = at - entry.atMs;
        const open = g?.sanad?.owner === 'human' && g.sanad.handoff?.atMs === entry.atMs && !((g.sanad.lastStaffMessageAtMs ?? 0) > entry.atMs) && !entry.purgedAtMs && age < PAYMENT_LOOK_MS;
        tx.update(doc.ref, { recheckAtMs: open ? at + (age < 30 * 60_000 ? RECHECK_SOON_MS : RECHECK_LATER_MS) : FieldValue.delete() });
        return open ? { entry, gatewayId: gatewayId as string, g: g! } : null;
      });
      if (!due) continue;
      try {
        const found = await check(doc.id, due.entry, due.g), finding = withRecheck(found);
        const who = { gatewayId: due.gatewayId, handoffId: doc.id, reason: 'payment', brandId: String(due.g.brandId ?? 'unknown'), clientName: due.g.clientName };
        if (found.settled) {
          await doc.ref.update(verifiedPatch(found, now())); counts.settled++;
          await alert({ ...who, finding, verified: true });
        } else if (finding !== due.entry.findingAr || !found.again) {
          await doc.ref.update({ findingAr: finding, ...(found.again ? {} : { recheckAtMs: FieldValue.delete() }) });
          // The money came after the first alert, and only the activation is stuck.
          if (found.stuck && finding !== due.entry.findingAr) await alert({ ...who, finding });
        }
      } catch (error) { console.error('[sanad-handoff] payment_recheck_failed', error instanceof Error ? error.name : 'UnknownError'); }
    }
  } catch { console.error('[sanad-handoff] payment_recheck_failed'); }
  return counts;
}
/** Gateway-side boundary: Sanad itself must never import the sales model ladder. */
export async function routeSanadHandoffs(opts: {
  gatewayConversationId?: string; limit?: number; budgetMs?: number;
} = {}, injected: Partial<SanadHandoffDeps> = {}) {
  const db = injected.db ?? getAdminDb();
  const deps: SanadHandoffDeps = { db, now: Date.now,
    hasActiveHuman, salesAi: generateAndSaveGatewaySuggestion, assignGatewayConversation,
    salesAiSwitches: async brandId => gatewayAutoSendSwitches({ brandId, runtimeBrands: await loadRuntimeGatewayBrands(brandId) }),
    alertHuman: input => alertHuman(db, input),
    runtimeFresh: () => readSanadRuntimeFresh(injected.env ?? process.env, db),
    checkPayment: (id, entry, g) => checkSanadPayment({ db, now: deps.now, env: deps.env, runtimeFresh: deps.runtimeFresh }, id, entry, g),
    readSession: async session => session ? (await db.collection('sanad_gateway_sessions').doc(session).get()).data() ?? null : null,
    ...injected };
  const started = Date.now(), clockStarted = deps.now(), budget = Math.max(0, opts.budgetMs ?? 10_000);
  const withinBudget = () => Math.max(Date.now() - started, deps.now() - clockStarted) < budget;
  const counts: { routed: number; failed: number; held: number; settled?: number } = { routed: 0, failed: 0, held: 0 };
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
      // Checking a payment may activate a subscription: the sale, the seat and the welcome turn.
      tx.update(doc.ref, { status: 'routing', lease: { owner: token, untilMs: deps.now() + (data.claim ? SALES_AI_LEASE_MS : 60_000) }, attempts: (Number(data.attempts) || 0) + 1 });
      return data;
    });
    if (!entry) continue;
    const owns = (data: FirebaseFirestore.DocumentData | undefined) => data?.status === 'routing'
      && data.lease?.owner === token && data.lease.untilMs > deps.now();
    try {
      const link = (await db.collection('sanad_conversations').doc(entry.convId).get()).data()?.gateway;
      const gatewayId = link?.conversationId;
      const release = async () => {
        await db.runTransaction(async tx => {
          if (owns((await tx.get(doc.ref)).data())) tx.update(doc.ref, { status: 'pending', lease: null });
        });
        counts.held++;
      };
      // A stale reverse link must not tie up the real conversation for the full lease.
      if (opts.gatewayConversationId && gatewayId && gatewayId !== opts.gatewayConversationId) {
        await release(); continue;
      }
      const gatewayRef = typeof gatewayId === 'string' && gatewayId ? db.collection('gateway_conversations').doc(gatewayId) : null;
      const conversation = gatewayRef ? (await gatewayRef.get()).data() : undefined;
      const cv = isOrder(entry.reason);
      let payment: PaymentCheck | null = null;
      const notify = async (fresh?: FirebaseFirestore.DocumentData, assignedModerator?: string, ownerOnly = false) => {
        try {
          await deps.alertHuman({ gatewayId, handoffId: doc.id, reason: entry.reason, assignedModerator, ...(entry.stays ? { stays: true } : {}),
            ...(payment ? { finding: withRecheck(payment), ...(payment.settled ? { verified: true } : {}) }
              : entry.stays && entry.receipt?.verdict === 'not_receipt' ? { finding: 'بعد طرق الدفع بعت أكتر من صورة، ومفيش فيهم إيصال تحويل' } : {}),
            brandId: fresh?.brandId ?? conversation?.brandId ?? 'unknown', clientName: fresh?.clientName,
            ...(cv && typeof (fresh ?? conversation)?.clientPhone === 'string' ? { clientPhone: (fresh ?? conversation)!.clientPhone } : {}), ...(ownerOnly ? { ownerOnly } : {}) });
        } catch { console.error('[sanad-handoff] alert_failed'); }
      };
      if (!gatewayRef || !conversation) {
        const claimed = await db.runTransaction(async tx => {
          const current = (await tx.get(doc.ref)).data();
          if (!owns(current)) return false;
          const alert = !!gatewayRef && current?.humanAlertAtMs == null;
          tx.update(doc.ref, { status: 'failed', failureReason: 'conversation_missing', lease: null,
            ...(alert ? { humanAlertAtMs: deps.now() } : {}) });
          return alert;
        });
        if (claimed) {
          if (cv) console.warn('[sanad-handoff] conversation_missing', gatewayLogRef(gatewayId));
          await notify();
        } else if (!gatewayRef) console.error('[sanad-handoff] conversation_missing');
        counts.failed++; continue;
      }
      const replies = await db.collection('sanad_outbox').where('convId', '==', entry.convId)
        .where('turnKey', '==', entry.inboundId ?? `evt${entry.atMs}`).get();
      if (replies.docs.some(reply => ['queued', 'sending'].includes(reply.data().status))) {
        await release(); continue;
      }
      const brandId = String(conversation.brandId ?? 'unknown');
      const session = String(conversation.channelNumberId ?? '');
      const sameHandoff = (data: FirebaseFirestore.DocumentData) => data.sanad?.handoff?.atMs === entry.atMs
        && data.sanad.handoff.reason === entry.reason && data.sanad.convId === entry.convId;
      const salesHandoff = (data: FirebaseFirestore.DocumentData) => sameHandoff(data)
        && data.sanad.owner === 'human' && data.sanad.handoff.priority !== 'high'
        && data.brandId === brandId && data.channelNumberId === session;
      const canRouteSales = async () => {
        const [runtime, sessionDoc] = await Promise.all([deps.runtimeFresh(), deps.readSession(session)]);
        return runtime.enabled && !runtime.killed && !runtime.dryRun && parseGatewaySessions(deps.env ?? process.env).has(session)
          && ['live', 'transfer_only'].includes(String(sessionDoc?.mode));
      };
      if (entry.claim === true && entry.reason === 'payment' && !entry.stays) {
        // A check that fails is no answer: a person looks, as before.
        try { payment = await deps.checkPayment(doc.id, entry, conversation); }
        catch (error) { console.error('[sanad-handoff] payment_check_failed', error instanceof Error ? error.name : 'UnknownError'); }
        if (payment?.settled) {
          const found = payment, noteRef = gatewayRef.collection('notes').doc(`sanad_${doc.id}`);
          const mine = await db.runTransaction(async tx => {
            const current = (await tx.get(doc.ref)).data(), note = await tx.get(noteRef);
            if (!owns(current)) return false;
            if (!note.exists) tx.create(noteRef, { text: `${entry.noteAr}\n${found.findingAr}`, createdBy: 'sanad-system', createdByName: 'سند',
              createdAt: Timestamp.fromMillis(deps.now()), isPinned: false });
            tx.update(doc.ref, verifiedPatch(found, deps.now()));
            return true;
          });
          if (mine) { counts.routed++; counts.settled = (counts.settled ?? 0) + 1; await notify(conversation); }
          continue;
        }
      }
      // Never replay a possibly sending invocation. A reclaimed lease only verifies the mirror.
      const startedAi = entry.salesAiStartedAtMs !== undefined;
      let route: SanadHandoffRoute;
      let outcome: string | undefined;
      try {
        if (startedAi) route = 'sales_ai';
        // Sanad still answers them: nobody is assigned, the owner is told.
        else if (entry.stays) route = 'queue';
        else if (entry.routingRoute === 'moderator' || entry.routingRoute === 'queue') route = entry.routingRoute;
        else route = decideHandoffRoute({ reason: entry.reason, priority: entry.priority,
          moderatorActive: await deps.hasActiveHuman(brandId, deps.now(), { fresh: true }) });
        if (route === 'sales_ai' && !startedAi) {
          if (!await canRouteSales()) outcome = 'runtime_gate_closed';
          else {
            const switches = await deps.salesAiSwitches(brandId);
            if (!switches.ok) outcome = gatewaySuggestionReason(switches.reason);
          }
          if (outcome) route = 'queue';
        }
      } catch {
        route = 'queue';
        outcome = 'policy_unavailable';
      }
      const noteRef = gatewayRef.collection('notes').doc(`sanad_${doc.id}`);
      const prepared = await db.runTransaction(async tx => {
        const current = (await tx.get(doc.ref)).data();
        const fresh = (await tx.get(gatewayRef)).data();
        const note = await tx.get(noteRef);
        if (!owns(current)) return null;
        if (!fresh) return 'queue';
        if (!note.exists) tx.create(noteRef, { text: payment ? `${entry.noteAr}\n${payment.findingAr}` : entry.noteAr, createdBy: 'sanad-system', createdByName: 'سند',
          createdAt: Timestamp.fromMillis(deps.now()), isPinned: false });
        const changed = route === 'sales_ai' && !startedAi && !salesHandoff(fresh);
        const chosen = changed ? 'queue' : route;
        tx.update(doc.ref, { routingRoute: chosen,
          ...(changed ? { salesAiOutcome: 'handoff_changed' } : outcome ? { salesAiOutcome: outcome } : {}),
          // A slow model ladder (Dec 18: 56 s of 429 rotation) must not outlive the 60 s claim and drop the reply.
          ...(chosen === 'sales_ai' && !startedAi ? { salesAiStartedAtMs: deps.now(),
            lease: { owner: token, untilMs: deps.now() + SALES_AI_LEASE_MS } } : {}) });
        if (chosen !== 'sales_ai' && sameHandoff(fresh)) tx.update(gatewayRef, { escalated: true,
          escalatedAt: Timestamp.fromMillis(deps.now()), escalationReason: 'sanad:' + entry.reason });
        return chosen;
      });
      if (!prepared) continue;
      if (prepared === 'moderator') await deps.assignGatewayConversation(gatewayId, brandId);
      if (prepared === 'sales_ai' && !startedAi) {
        const line = SANAD_HANDOFF_SYNTHETIC_INBOUND[entry.reason as keyof typeof SANAD_HANDOFF_SYNTHETIC_INBOUND];
        const result = await deps.salesAi(gatewayId, `sanad_${doc.id}`, brandId, session, undefined,
          { syntheticInbound: line, afterSanadHandoff: true },
          async fresh => salesHandoff(fresh) && await canRouteSales() && owns((await doc.ref.get()).data()));
        const reason = gatewaySuggestionReason(result.reason);
        await db.runTransaction(async tx => {
          if (owns((await tx.get(doc.ref)).data())) tx.update(doc.ref, {
            salesAiCompletedAtMs: deps.now(), salesAiOutcome: reason, salesAiSent: result.sent,
          });
        });
      }
      const finished = await db.runTransaction(async tx => {
        const current = (await tx.get(doc.ref)).data();
        const fresh = (await tx.get(gatewayRef)).data();
        if (!current || !owns(current)) return null;
        let finalRoute = prepared;
        let reason = current.salesAiOutcome === 'runtime_gate_closed' ? 'runtime_gate_closed'
          : current.salesAiOutcome ? gatewaySuggestionReason(current.salesAiOutcome)
          : entry.priority === 'high' ? 'high_priority' : 'queued';
        if (prepared === 'sales_ai') {
          const latest = (await tx.get(db.collection('gateway_messages').where('conversationId', '==', gatewayId)
            .orderBy('timestamp', 'desc').limit(1))).docs[0]?.data();
          if (current.salesAiSent === false || latest?.sentBy !== 'ai-gateway' || !(latest.timestamp?.toMillis?.() > entry.atMs)) {
            finalRoute = 'queue';
            if (!current.salesAiOutcome) reason = 'send_unconfirmed';
            else if (reason === 'sent') reason = 'answer_unverified';
          }
        }
        const uid = typeof fresh?.assignedModerator === 'string' ? fresh.assignedModerator.trim() : '';
        const assignedModerator = uid && uid !== 'AI' ? uid : undefined;
        if (finalRoute === 'moderator') reason = assignedModerator ? 'human_active' : 'moderator_unassigned';
        if (!fresh) reason = 'conversation_missing';
        const alert = current.humanAlertAtMs == null && (finalRoute === 'queue' || (finalRoute === 'moderator' && !assignedModerator));
        tx.update(doc.ref, { status: 'routed', route: finalRoute, routingRoute: finalRoute, routedAtMs: deps.now(), lease: null,
          ...(alert ? { humanAlertAtMs: deps.now() } : {}), ...(entry.reason === 'payment' && !entry.stays ? { remindAtMs: deps.now() + PAYMENT_REMINDERS_MS[0], reminders: 0 } : {}),
          ...(payment ? { findingAr: withRecheck(payment), ...(payment.again ? { recheckAtMs: deps.now() + RECHECK_SOON_MS } : {}) } : {}),
          ...(prepared === 'sales_ai' && !current.salesAiOutcome ? { salesAiOutcome: finalRoute === 'sales_ai' ? 'sent' : reason } : {}) });
        // Never overwrite a newer handoff or recreate a conversation deleted during routing.
        if (fresh && sameHandoff(fresh)) {
          if (finalRoute === 'queue') tx.update(gatewayRef, { escalated: true, escalatedAt: Timestamp.fromMillis(deps.now()),
            escalationReason: 'sanad:' + entry.reason });
          tx.set(gatewayRef, { sanad: { handoff: { status: 'routed', route: finalRoute } } }, { merge: true });
        }
        return { alert, tellOwner: cv && !alert && current.humanAlertAtMs == null, fresh, assignedModerator, reason, finalRoute };
      });
      if (!finished) continue;
      counts.routed++;
      if (cv && finished.finalRoute !== 'sales_ai') console.warn(`[sanad-handoff] ${finished.reason}`, gatewayLogRef(gatewayId));
      if (finished.alert || finished.tellOwner) await notify(finished.fresh, finished.assignedModerator, finished.tellOwner);
    } catch (error) {
      // Leave the lease in place; the next run retries once it expires. Error name only (no ids/text).
      console.error('[sanad-handoff] routing_failed', error instanceof Error ? error.name : 'UnknownError');
      counts.failed++;
    }
  }
  return counts;
}
