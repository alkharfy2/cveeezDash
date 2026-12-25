/**
 * A customer says the money is sent (DECISIONS #156): Sanad looks for it itself in the payment messages and, when a message is proven to be this
 * customer's, activates the plan that costs that much. Everything else goes to a person, with what was found. A picture alone never activates anything.
 */
import { createHash } from 'node:crypto';
import type { DocumentData, Firestore } from 'firebase-admin/firestore';
import type { Operator } from '@/lib/api-auth';
import { formatBusinessTime } from '@/lib/tz';
import type { SanadRuntime } from '../sanad/config';
import { dogfoodMode } from '../sanad/dogfood';
import { conversationIdFor } from '../sanad/funnel/ids';
import { customerTrack } from '../sanad/funnel/guided-state';
import type { FunnelTurnDeps } from '../sanad/funnel/runner';
import { activationEligibility } from '../sanad/gateway/action-rules';
import { parseGatewaySessions } from '../sanad/gateway/config';
import { gatewayIdentity } from '../sanad/gateway/identity';
import { activateSanad, type ActivationDeps } from '../sanad/plans/activate';
import { readSanadPlansWithStatus } from '../sanad/plans/config';
import { activePlans } from '../sanad/plans/presentation';
import { matchPayment, unclaimedPayments, type ArrivedPayment, type PaymentMatch, type ReceiptFacts } from '../sanad/plans/receipt';
import { returningBuyerEligible } from '../sanad/plans/returning';
import { subscriptionRef } from '../sanad/plans/store';
import type { Subscription } from '../sanad/plans/types';
import { sanadPlanDeps } from './sanad-plan-deps';
import { recordSanadSale } from './sanad-sale';

/** The seller of what Sanad sold alone. No person: no commission, and the chat is locked to nobody (register-sale-core). */
export const SANAD_SELLER: Operator = { uid: 'sanad-system', name: 'سند', role: 'admin' };

export interface PaymentCheck {
  settled: boolean;
  /** What was found, for the owner. No full stop at the end. */
  findingAr: string;
  /** The money is here, and only the activation is stuck: a person is needed now. */
  stuck?: true;
  /** Look again later: the message may still come. */
  again: boolean;
}
export interface PaymentCheckDeps {
  db: Firestore; now: () => number; env?: Record<string, string | undefined>;
  runtimeFresh: () => Promise<SanadRuntime>;
  /** Test seams: the blob store of the welcome turn, and the sale. */
  plan?: (runtime: SanadRuntime, brandId: string) => FunnelTurnDeps;
  recordSale?: ActivationDeps['recordSale'];
}
/** Chosen once and kept on the hand-off: a second try continues the same activation instead of binding another payment. */
interface Settle { paymentId: string; planId: string; amountEgp: number; atMs: number; provider: string | null }

const REFUSED_AR: Record<string, string> = {
  no_seat: 'مفيش مكان فاضي في مجاله', other_activation_pending: 'فيه تفعيل تاني مفتوح لنفس العميل', trial_used: 'العميل جرّب الأسبوع قبل كده',
  track_change: 'العميل مشترك في مجال تاني', busy: 'التفعيل لسه بيكمّل',
  opted_out: 'العميل وقّف الرسايل', sanad_stopped: 'العميل وقّف الرسايل', erased: 'العميل مسح بياناته', inbound_too_old: 'آخر رسالة منه قديمة',
  session_off: 'سند مقفول على الرقم ده', session_not_allowed: 'سند مقفول على الرقم ده', runtime_disabled: 'سند واقف دلوقتي',
};
const cameAr = (p: { amountEgp: number; atMs: number }): string => `${p.amountEgp} جنيه الساعة ${formatBusinessTime(p.atMs)}`;
/** Words for the owner. Says «وصل» only about a payment message, never about a picture. */
export function paymentFindingAr(receipt: ReceiptFacts | null | undefined, match: PaymentMatch, prices: ReadonlySet<number>, otherAmount: ArrivedPayment | null): string {
  if (otherAmount) return `تحويله وصل (${cameAr(otherAmount)})، بس المبلغ ده مش سعر أي باقة في مجاله`;
  const near = match.kind === 'unproven' && match.near ? `وصلت رسالة تحويل بـ${cameAr(match.near)}، بس مفيش حاجة تأكد إنها بتاعته` : null;
  if (receipt === undefined) return `قال إنه حوّل من غير صورة إيصال. ${near ?? 'مفيش رسالة تحويل من رقمه'}`;
  if (receipt?.verdict === 'not_receipt') return `الصورة اللي بعتها مش إيصال تحويل. ${near ?? 'مفيش رسالة تحويل من رقمه'}`;
  if (!receipt || receipt.verdict === 'unsure') return `سند معرفش يقرا الصورة اللي بعتها. ${near ?? 'مفيش رسالة تحويل من رقمه'}`;
  if (receipt.failed) return 'الإيصال اللي بعته مكتوب فيه إن التحويل ما تمّش';
  const sum = receipt.amountEgp === null ? 'بعت إيصال تحويل والمبلغ مش واضح فيه' : `بعت إيصال تحويل بـ${receipt.amountEgp} جنيه`;
  if (receipt.amountEgp !== null && !prices.has(receipt.amountEgp)) return `${sum}، وده مش سعر أي باقة في مجاله، ومفيش رسالة وصلت بيه`;
  return `${sum}. ${near ?? 'مفيش رسالة تحويل وصلت بالمبلغ ده لحد دلوقتي'}`;
}

export async function checkSanadPayment(deps: PaymentCheckDeps, handoffId: string, entry: DocumentData, conversation: DocumentData): Promise<PaymentCheck> {
  const { db } = deps, env = deps.env ?? process.env, nowMs = deps.now(), convId = String(entry.convId);
  const chat = (await db.doc(`sanad_conversations/${convId}`).get()).data(), state = chat?.state, gatewayId = String(chat?.gateway?.conversationId ?? '');
  const receipt = entry.receipt as ReceiptFacts | null | undefined, track = customerTrack(state);
  const [{ config, valid }, sub] = await Promise.all([readSanadPlansWithStatus(db), subscriptionRef(db, convId).get()]);
  const paidBefore = await returningBuyerEligible(db, sub.data() as Subscription | undefined, gatewayId, nowMs);
  const plans = valid ? activePlans(config, false, paidBefore).filter(p => p.track === track && p.priceEgp !== null) : [];
  // Two plans at one price: the money does not say which one.
  const byPrice = new Map(plans.filter(p => plans.filter(other => other.priceEgp === p.priceEgp).length === 1).map(p => [p.priceEgp!, p]));
  const identity = gatewayIdentity(gatewayId, conversation), session = String(conversation.channelNumberId ?? '');

  const ref = db.collection('sanad_handoffs').doc(handoffId);
  let settle = (entry.settle ?? null) as Settle | null, by = '';
  if (!settle) {
    const payments = await unclaimedPayments(db, Number(state?.startedAtMs) || nowMs, nowMs);
    const who = { phone: identity.phone || null, prices: new Set(byPrice.keys()), sentAtMs: receipt ? Number(entry.atMs) : null };
    const match = matchPayment(receipt ?? null, payments, who);
    if (match.kind === 'unproven') {
      const amount = receipt?.verdict === 'receipt' ? receipt.amountEgp : null;
      const other = amount !== null && !who.prices.has(amount) ? matchPayment(receipt ?? null, payments, { ...who, prices: new Set([amount]) }) : null;
      const theirs = other?.kind === 'confirmed' ? other.payment : null;
      return { settled: false, findingAr: paymentFindingAr(receipt, match, who.prices, theirs), again: !theirs && !receipt?.failed };
    }
    by = match.by;
    settle = { paymentId: match.payment.id, planId: byPrice.get(match.payment.amountEgp)!.id, amountEgp: match.payment.amountEgp, atMs: match.payment.atMs, provider: match.payment.provider };
  }
  const stuck = (why: string, again = true): PaymentCheck => ({ settled: false, stuck: true, again,
    findingAr: `التحويل وصل فعلًا (${cameAr(settle!)})، بس سند معرفش يفعّل الاشتراك: ${why}. فعّله إنت من «تفعيل سند» في المحادثة` });
  // «عايز فلوسي» while they waited is for a person, whatever the messages say. (After an activation that got through there is no hand-off left.)
  if (state?.handoff && state.handoff.claim !== true) return stuck('العميل بعدها كتب إنه عايز يلغي أو ياخد فلوسه', false);
  const [runtime, sessionDoc] = await Promise.all([deps.runtimeFresh(), session ? db.doc(`sanad_gateway_sessions/${session}`).get() : null]);
  const { eligible, reasonIfNot } = activationEligibility({ conversation, allowlisted: parseGatewaySessions(env).has(session), mode: sessionDoc?.data()?.mode, runtime, nowMs, role: SANAD_SELLER.role, env });
  // A dry or dogfood run never binds real money.
  if (runtime.dryRun || dogfoodMode(env)) return stuck('سند شغال تجربة', false);
  if (!eligible) return stuck(REFUSED_AR[reasonIfNot ?? ''] ?? reasonIfNot ?? 'المحادثة مش متاحة');
  // Not from `plans`: after a first try that got through, the trial is no longer offered to them.
  const plan = config.plans.find(p => p.id === settle!.planId);
  if (!plan || conversationIdFor('gateway', identity.chatKey, env) !== convId || !identity.phone && !identity.lid) return stuck('الباقة أو بيانات العميل اتغيرت', false);
  if (!entry.settle) await ref.update({ settle: { ...settle, by } });
  const brandId = String(conversation.brandId ?? 'cveeez');
  const result = await activateSanad({ ...(deps.plan ?? ((r, brand) => sanadPlanDeps(db, r, brand)))(runtime, brandId), env, recordSale: deps.recordSale ?? recordSanadSale.bind(null, SANAD_SELLER) }, {
    transport: 'gateway', convId, gateway: { conversationId: gatewayId, session, chatKey: identity.chatKey, numberKey: identity.numberKey },
    planId: settle.planId, paymentId: settle.paymentId, paymentMethod: settle.provider === 'vodafone' ? 'vodafone_cash' : settle.provider === 'instapay' ? 'instapay' : 'other',
    // One payment, one activation: whoever asks again continues this one.
    activationKey: 'sms_' + createHash('sha256').update(settle.paymentId).digest('hex').slice(0, 40),
    test: false, nowMs, isAdmin: true, by: { uid: SANAD_SELLER.uid, name: SANAD_SELLER.name },
    expected: { priceEgp: plan.priceEgp, durationDays: plan.durationDays, test: false } });
  // `pending`: the subscription runs, and the cron finishes the welcome.
  if (result.status === 'done' || result.status === 'pending' && result.step === 'subscribed') {
    return { settled: true, again: false, findingAr: `التحويل وصل (${cameAr(settle)})، وسند راجعه بنفسه وفعّل الاشتراك: ${plan.labelAr}` };
  }
  const reason = result.status === 'refused' ? result.reason : result.status;
  // Somebody linked this money to an order in the meantime: it is not this customer's any more.
  if (reason.startsWith('payment_')) {
    await ref.update({ settle: null });
    return { settled: false, again: true, findingAr: `التحويل اللي وصل (${cameAr(settle)}) اتربط بحاجة تانية على الداش بورد` };
  }
  return stuck(REFUSED_AR[reason] ?? (result.status === 'refused' && result.detail) ?? reason);
}
