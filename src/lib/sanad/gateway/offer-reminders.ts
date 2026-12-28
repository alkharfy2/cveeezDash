import { liveDeliveryEnabled, readSanadRuntimeFresh } from '../config';
import { runFunnelTurn } from '../funnel/runner';
import { conversationRef, type Conversation } from '../funnel/store';
import { customerTrack } from '../funnel/guided-state';
import type { JobSearch } from '../funnel/types';
import type { Subscription } from '../plans/types';
import { offerTerms, paymentMethodsFor, readSanadPlans } from '../plans/config';
import { sanadLog } from '../redact';
import { mobilesIn, OFFER_REMINDER } from '../funnel/copy';
import { performGatewayAction, type GatewayActionDeps } from './actions';
import { timestampMs } from './action-rules';
import { SANAD_GATEWAY_SESSIONS_COLLECTION } from './config';
import { gatewayIdentity } from './identity';
import { gatewayInboundId } from './ids';
import { listHold, textHash, type GatewaySanadField } from './ownership';

export const OFFER_REMINDERS_DOC = 'sanad_digest_runs/offer_reminders';
/** One list, approved by the owner customer by customer. It empties itself, so nobody is ever written to twice. */
export interface OfferReminderList {
  listId: string; listedAtMs: number; fromMs: number; untilMs: number; gapMs: number; nextAtMs?: number;
  /** `answer`: their last message was never answered (a STOP they took back): read it now instead of sending the offer. */
  /** `text`: the owner approved these exact words for this one customer (#147); without it everybody gets `OFFER_REMINDER`.
   * `field`: with that text, the field they asked for first and which opened since. */
  /** `back`: a chat the staff hold goes back to Sanad (#148). `answer` reads what they wrote and nobody answered; `quiet` says nothing until they write again. */
  /** `subscriber`: with `text`, for one paying customer after their first list has reached them (#184). It waits for the list, and names no price and no number. */
  items: { id: string; answer?: boolean; text?: string; field?: JobSearch['field']; back?: 'answer' | 'quiet'; subscriber?: true }[];
  results?: string[];
}

/** The gateway tick calls this every two minutes; one customer per call. */
export async function runOfferReminders(deps: Omit<GatewayActionDeps, 'runtimeFresh' | 'authorize'>, opts: { nowMs: number; sessions: ReadonlySet<string> }): Promise<string | null> {
  const { db } = deps, { nowMs } = opts, ref = db.doc(OFFER_REMINDERS_DOC);
  if (!liveDeliveryEnabled(deps.env)) return null;
  try {
    // Off the list first: a crash costs one customer the message, never a second copy.
    const due = await db.runTransaction(async tx => {
      const list = (await tx.get(ref)).data() as OfferReminderList | undefined;
      if (!list?.items?.length || nowMs < list.fromMs || nowMs < (list.nextAtMs ?? 0)) return null;
      if (nowMs > list.untilMs) { tx.update(ref, { items: [], results: [...(list.results ?? []), `expired:${list.items.length}`] }); return null; }
      const [item, ...items] = list.items;
      tx.update(ref, { items, nextAtMs: nowMs + list.gapMs });
      return { item, list };
    });
    if (!due) return null;
    let outcome: string;
    try { outcome = await remindOne(deps, due.item, due.list, opts); }
    catch { outcome = 'failed'; sanadLog.warn('gateway:offer-reminder', 'turn_failed'); }
    await db.runTransaction(async tx => {
      const now = (await tx.get(ref)).data() as OfferReminderList | undefined;
      // Nothing was sent: they keep their place until the list is over.
      if (outcome.startsWith('waiting:')) tx.update(ref, { items: [...(now?.items ?? []), due.item] });
      else tx.update(ref, { results: [...(now?.results ?? []), outcome] });
    });
    return outcome;
  } catch { sanadLog.error('gateway:offer-reminder', 'pass_failed'); return null; }
}

async function remindOne(deps: Omit<GatewayActionDeps, 'runtimeFresh' | 'authorize'>, item: OfferReminderList['items'][number], list: OfferReminderList,
  { nowMs, sessions }: { nowMs: number; sessions: ReadonlySet<string> }): Promise<string> {
  const { db } = deps, runtime = await readSanadRuntimeFresh(deps.env, db);
  if (!runtime.enabled || runtime.killed || runtime.dryRun) return 'skipped:runtime';
  const g = (await db.collection('gateway_conversations').doc(item.id).get()).data(), s = g?.sanad as GatewaySanadField | undefined;
  const session = String(g?.channelNumberId ?? '');
  if (!g || !s?.convId || !sessions.has(session)) return 'skipped:chat';
  if ((await db.collection(SANAD_GATEWAY_SESSIONS_COLLECTION).doc(session).get()).data()?.mode !== 'live') return 'skipped:session';
  const wroteAtMs = timestampMs(g.lastInboundAt);
  if (wroteAtMs === null || !item.subscriber && wroteAtMs > list.listedAtMs) return 'skipped:wrote';
  if ((s.lastStaffMessageAtMs ?? 0) > list.listedAtMs) return 'skipped:staff';
  const conv = (await conversationRef(db, s.convId).get()).data() as Conversation | undefined;
  if (!conv || conv.gateway?.conversationId !== item.id) return 'skipped:chat';
  if (item.subscriber) return tellSubscriber(deps, item, { nowMs, g, s, conv, runtime, wroteAtMs });
  // Nothing is sold to a subscriber; their chat can still come back to Sanad (#180).
  if (!item.back && (conv.state.paid || (await db.doc(`sanad_subscriptions/${s.convId}`).get()).exists)) return 'skipped:subscribed';
  const { chatKey, numberKey } = gatewayIdentity(item.id, g), turn = deps.turn ?? runFunnelTurn;
  // «1» and «2» in the general reminder are the plans; in the guided chat they are the jobs on their screen.
  if (conv.state.guided && !item.back && !item.answer && item.text === undefined) return 'skipped:guided';
  if (item.back) {
    if (s.owner !== 'human') return 'skipped:owner';
    if (g.optedOut || s.stopped || conv.state.payment?.screenshotAsked) return 'skipped:opted_out_or_paid';
    if (conv.state.paid && listHold(s) !== 'return') return 'skipped:held';
    const quiet = item.back === 'quiet';
    // Marked as read first: the waiting-customers pass would answer a fresh «لا شكرا» two minutes later.
    if (quiet) await db.collection('gateway_conversations').doc(item.id).update({ 'sanad.waitingHandledAtMs': wroteAtMs });
    const back = await performGatewayAction({ ...deps, runtimeFresh: () => readSanadRuntimeFresh(deps.env, db) },
      { conversationId: item.id, action: 'return', uid: 'sanad-return-list', role: 'system', atMs: nowMs, quiet });
    return back.waitingQueued || back.queuedReplies ? 'back:answering' : 'back:quiet';
  }
  const request = { transport: 'gateway' as const, chatKey, numberKey,
    gateway: { gatewayConversationId: item.id, session, workId: null, messageDocId: null, storedFileId: null } };
  if (item.answer) {
    if (s.owner !== 'sanad') return 'skipped:owner';
    const last = (await db.collection('gateway_messages').where('conversationId', '==', item.id).orderBy('timestamp', 'desc').limit(1).get()).docs[0], m = last?.data();
    if (m?.direction !== 'inbound' || m.type !== 'text' || typeof m.content?.text !== 'string') return 'skipped:nothing_to_answer';
    const done = await turn({ ...deps, runtime, nowMs }, { ...request, input: { kind: 'inbound', adLead: false,
      message: { id: gatewayInboundId(session, `${last.id}:again`, deps.env), kind: 'text', text: m.content.text, file: null, atMs: timestampMs(m.timestamp)! } } });
    return done.status === 'ok' ? done.replies.length ? 'answered' : 'skipped:silent' : `failed:${done.status}`;
  }
  // The prices and the number are written in the message: a changed one must never go out as the old one.
  const plans = await readSanadPlans(db), track = item.field?.track ?? customerTrack(conv.state), terms = offerTerms(plans, track), text = item.text ?? OFFER_REMINDER;
  if (!text.trim()) return 'skipped:empty';
  const said = [...text.matchAll(/(\d+) جنيه/gu)].map(m => Number(m[1])), prices = [terms?.trial.priceEgp, terms?.month?.priceEgp];
  if (!terms || said.some(price => !prices.includes(price)) || item.text === undefined && prices.some(price => !text.includes(`بـ${price} جنيه`))) return 'skipped:prices';
  const numbers = mobilesIn(text), current = (paymentMethodsFor(plans, track)?.methods ?? []).flatMap(m => mobilesIn(m.textAr));
  if (numbers.some(number => !current.includes(number))) return 'skipped:number';
  if (g.optedOut || g.campaignOptedOut || s.stopped || conv.state.payment?.screenshotAsked) return 'skipped:opted_out_or_paid';
  if (s.owner === 'human') await performGatewayAction({ ...deps, runtimeFresh: () => readSanadRuntimeFresh(deps.env, db) },
    { conversationId: item.id, action: 'return', uid: 'sanad-offer-reminder', role: 'system', atMs: nowMs, quiet: true });
  const done = await turn({ ...deps, runtime, nowMs: nowMs + 1 }, { ...request, input: { kind: 'offer_reminder', reminderId: list.listId, atMs: nowMs + 1, ...(item.text === undefined ? {} : { text, ...(item.field ? { field: item.field } : {}) }) } });
  return done.status === 'ok' ? done.replies.length ? 'sent' : 'skipped:state' : `failed:${done.status}`;
}

/** Their list was late and the owner approved what to tell them. Right after a message of theirs, the reply to that one goes first. */
async function tellSubscriber(deps: Omit<GatewayActionDeps, 'runtimeFresh' | 'authorize'>, item: OfferReminderList['items'][number],
  { nowMs, g, s, conv, runtime, wroteAtMs }: { nowMs: number; g: FirebaseFirestore.DocumentData; s: GatewaySanadField; conv: Conversation; runtime: Awaited<ReturnType<typeof readSanadRuntimeFresh>>; wroteAtMs: number }): Promise<string> {
  const text = item.text ?? '', sub = (await deps.db.doc(`sanad_subscriptions/${s.convId}`).get()).data() as Subscription | undefined;
  if (!text.trim() || /جنيه/u.test(text) || mobilesIn(text).length) return 'skipped:text';
  if (!conv.state.paid || sub?.status !== 'active' || (sub.endsAtMs ?? 0) <= nowMs) return 'skipped:no_subscription';
  if (g.optedOut || s.stopped || s.owner !== 'sanad') return 'skipped:owner';
  // A list with jobs on it that really went out in this subscription, whatever its plan.
  const listed = (await deps.db.collection('sanad_digests').where('convId', '==', s.convId).get()).docs.map(d => d.data())
    .some(d => typeof d.sentAtMs === 'number' && d.sentAtMs >= (sub.startedAtMs ?? 0) && d.items?.length > 0);
  if (!listed || nowMs - wroteAtMs < 5 * 60_000) return 'waiting:list';
  const { chatKey, numberKey } = gatewayIdentity(item.id, g);
  const done = await (deps.turn ?? runFunnelTurn)({ ...deps, runtime, nowMs }, { transport: 'gateway', chatKey, numberKey,
    gateway: { gatewayConversationId: item.id, session: String(g.channelNumberId), workId: null, messageDocId: null, storedFileId: null },
    input: { kind: 'offer_reminder', reminderId: `subscriber_${textHash(text)}`, atMs: nowMs, text, subscriber: true } });
  // The same words are one turn for this customer, on whatever list they stand.
  if (done.status === 'duplicate') return 'skipped:told';
  if (done.status === 'busy') return 'waiting:busy';
  return done.status === 'ok' ? done.replies.length ? 'sent' : 'skipped:state' : `failed:${done.status}`;
}
