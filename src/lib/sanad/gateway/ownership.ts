import { createHash } from 'node:crypto';
import { routingIntent } from '../funnel/grammar';
import type { SanadGatewayGate } from './config';
import type { SentAsk } from '../funnel/open-ask';
export type SanadOwnerReason = 'new_after_go_live' | 'inventory_known' | 'before_go_live' | 'ad_lead' | 'cv_first_message' |
  'media_first' | 'moderator_transfer' | 'human_reply' | 'handoff' | 'returned' | 'activated' | 'send_denied' | 'worker_failed' | 'action_rollback';
export interface GatewaySanadField {
  handoffOrigin?: 'customer' | 'staff' | 'system';
  lastStaffMessageAtMs?: number;
  owner: 'sanad' | 'human'; reason: SanadOwnerReason; detail?: string; decidedBy: string;
  protectionStartedAtMs?: number;
  sinceMs: number; seq: number; protected: boolean; lastSendTextHash?: string; lastSendAtMs?: number;
  lastConfirmedHash?: string; lastConfirmedAtMs?: number;
  /** The newest messages that reached the customer, oldest first (funnel/open-ask.ts). */
  sent?: SentAsk[];
  convId?: string; stage?: string; stopped?: boolean; stopRequestedAtMs?: number; erasureRequestedAtMs?: number; freshStartAtMs?: number;
  stopInboundAtMs?: number;
  /** A STOP they took back: nothing written before it is ever sent or answered. */
  lastStopAtMs?: number; erasureInboundAtMs?: number; erasureInputSeq?: number;
  searchNoticeAtMs?: number | null;
  /** The unanswered customer message already picked up by the waiting-customers pass: once per message. */
  waitingHandledAtMs?: number;
  /** The last time the system took a handed-off chat back because nobody answered it. */
  autoReturnedAtMs?: number;
  /** `claim`: they said the money is sent, and Sanad looks for its message (#156). */
  handoff?: { reason: string; priority: 'normal' | 'high'; atMs: number; status: 'pending' | 'routed'; route?: 'moderator' | 'sales_ai' | 'queue'; claim?: boolean };
}
/** How long Sanad looks for the message of a transfer they told us about. */
export const PAYMENT_LOOK_MS = 24 * 60 * 60_000;
/** They told us about a transfer and no colleague wrote yet: the receipt or «عايز فلوسي» they send now is read by Sanad, who stays silent. */
export function waitsForPayment(s: GatewaySanadField | undefined, nowMs: number): boolean {
  return s?.owner === 'human' && s.handoff?.claim === true && !((s.lastStaffMessageAtMs ?? 0) > s.handoff.atMs) && nowMs - s.handoff.atMs < PAYMENT_LOOK_MS;
}
/** Fresh consent must be newer than both gateway erasure clocks. */
export function gatewayErasureActive(s: Pick<GatewaySanadField, 'erasureRequestedAtMs' | 'erasureInboundAtMs' | 'freshStartAtMs'> | undefined): boolean {
  const barriers = [s?.erasureRequestedAtMs, s?.erasureInboundAtMs].filter((n): n is number => n != null);
  return barriers.some(at => !(s?.freshStartAtMs != null && s.freshStartAtMs > at));
}
/** Shared campaign/follow-up suppression, including after ownership returns to sales. */
export function isSanadExcluded(conv: { sanad?: unknown } | null | undefined): boolean {
  const sanad = conv?.sanad as Partial<GatewaySanadField> | undefined;
  return sanad?.owner === 'sanad' || sanad?.stopped === true || sanad?.stage === 'erased' || gatewayErasureActive(sanad);
}
export function decideNewConversationOwner(input: {
  gate: SanadGatewayGate; aliasKnown: boolean; adLead: boolean; firstKind: 'text' | 'media' | 'pdf' | 'image';
  firstText: string; messageAtMs: number; nowMs: number;
}): GatewaySanadField | null {
  const { gate, aliasKnown, adLead, firstKind, firstText, messageAtMs, nowMs } = input;
  if (gate.routing !== 'live') return null;
  const human = (reason: SanadOwnerReason, detail?: string): GatewaySanadField => ({
    owner: 'human', reason, ...(detail ? { detail } : {}), decidedBy: 'system', sinceMs: nowMs, seq: 1, protected: false,
  });
  // Owner Dec 12 2026 (1-ب): a click-to-WhatsApp ad on a Sanad number is a fresh job-search intent, so it goes to Sanad
  // even if the number chatted with us before. A file only enters Sanad with a clear job-search caption.
  if (aliasKnown && !adLead) return human('inventory_known');
  if (gate.goLiveAtMs !== null && messageAtMs < gate.goLiveAtMs) return human('before_go_live');
  const intent = routingIntent(firstText);
  if (firstKind === 'media' || (firstKind !== 'text' && intent !== 'job')) return human('media_first');
  if (intent && ['cv', 'no_cv', 'price', 'both', 'mixed'].includes(intent)) return human('cv_first_message', intent);
  return { owner: 'sanad', reason: 'new_after_go_live', ...(adLead ? { detail: 'ad_lead' } : {}), decidedBy: 'system',
    sinceMs: nowMs, protectionStartedAtMs: nowMs, seq: 1, protected: true };
}
export function flipToHuman(existing: GatewaySanadField, input: {
  reason: SanadOwnerReason; decidedBy: string; nowMs: number; detail?: string;
}): GatewaySanadField {
  const { detail: _detail, ...rest } = existing;
  return { ...rest, handoffOrigin: handoffOrigin(input.reason, input.detail),
    ...(input.reason === 'human_reply' ? { lastStaffMessageAtMs: input.nowMs } : {}),
    ...(input.detail !== undefined ? { detail: input.detail } : {}), owner: 'human', reason: input.reason, decidedBy: input.decidedBy,
    sinceMs: input.nowMs, seq: existing.seq + 1, protected: existing.protected || existing.owner === 'sanad' };
}
/** Deliberate routing to sales/payment and staff choices remain human-owned. Unknown legacy
 * ownership is conservative; only known system transitions can return automatically. */
export function handoffOrigin(reason: string, detail?: string): 'customer' | 'staff' | 'system' {
  if (reason === 'human_reply' || (reason === 'handoff' && detail === 'moderator')) return 'staff';
  if (['send_denied', 'worker_failed'].includes(reason)) return 'system';
  if (reason === 'handoff' && detail && ['unclassified', 'edit_rounds', 'master_edit_failed', 'master_edit_unclear',
    'extraction_failed', 'master_pdf_gate', 'preview_failed', 'no_track'].includes(detail)) return 'system';
  return 'customer';
}
const SYSTEM_RETURN_MS = 3 * 60 * 60_000;
/** A reply that could not leave (`send_denied`) is not a conversation staff need to handle. On a number with no daily
 * reply cap it comes back in minutes; on a capped number the next reply would only be denied again. */
const SEND_DENIED_RETURN_MS = 10 * 60_000;
/** «هحوّلك لزميل» before any subscription, and nobody took the chat (campaign Dec 22: 27 leads waited for hours). On an
 * uncapped number Sanad picks it up again after this long, once; if it is handed off again, the usual time applies. */
const UNTAKEN_RETURN_MS = 20 * 60_000;
const UNTAKEN_REASONS = ['unclassified', 'extraction_failed', 'preview_failed', 'edit_rounds', 'no_track'];
/** They asked for a CV, or how to subscribe before they had an offer, nobody took it, and they wrote again: Sanad goes on with the job search, once, and
 * the request stays open for staff. A payment they say they made («حوّلت») stays with the staff (campaign Dec 22-23: six people typed «CV» as we told them and none was answered). */
const REQUEST_REASONS = ['cv_request', 'linkedin_request', 'no_cv', 'both', 'mixed', 'price_cv', 'subscribe', 'price'];
const REQUEST_RETURN_MS = 60 * 60_000;
export const isStaffRequest = (s: GatewaySanadField | undefined): boolean => s?.reason === 'handoff' && REQUEST_REASONS.includes(s.detail ?? s.handoff?.reason ?? '');
const untakenRequest = (s: GatewaySanadField, nowMs: number, waitingSinceMs: number | null | undefined): boolean => isStaffRequest(s) && s.autoReturnedAtMs == null
  && BEFORE_OFFER.includes(s.stage ?? '') && waitingSinceMs != null && waitingSinceMs > s.sinceMs && nowMs - s.sinceMs >= REQUEST_RETURN_MS;
/** Owner 2026-12-24: nobody takes these chats over. The reasons that still wait for a person: money, a crisis, a CV order, and whatever staff already answered. */
const LEFT_REASONS = ['human_request', 'price', 'subscribe', 'paywall_media'];
const leftAlone = (s: GatewaySanadField, nowMs: number): boolean => s.reason === 'handoff' && LEFT_REASONS.includes(s.detail ?? s.handoff?.reason ?? '')
  && [...BEFORE_OFFER, 'paywall'].includes(s.stage ?? '') && nowMs - s.sinceMs >= REQUEST_RETURN_MS;
const BEFORE_OFFER = ['new', 'routing', 'job_search', 'consent', 'awaiting_cv', 'collecting', 'card', 'editing'];
function returnAfterMs(s: GatewaySanadField, uncapped: boolean): number {
  if (!uncapped) return SYSTEM_RETURN_MS;
  if (s.reason === 'send_denied') return SEND_DENIED_RETURN_MS;
  return s.reason === 'handoff' && s.autoReturnedAtMs == null && UNTAKEN_REASONS.includes(s.detail ?? s.handoff?.reason ?? '')
    && BEFORE_OFFER.includes(s.stage ?? '') ? UNTAKEN_RETURN_MS : SYSTEM_RETURN_MS;
}
/** `waitingSinceMs`: the customer's last message, when nothing went out after it. */
export function systemReturnDue(s: GatewaySanadField | undefined, nowMs: number, uncapped = false, waitingSinceMs?: number | null): boolean {
  return !!s && s.owner === 'human' && s.protected
    && ((s.handoffOrigin ?? handoffOrigin(s.reason, s.detail ?? s.handoff?.reason)) === 'system' && nowMs - s.sinceMs >= returnAfterMs(s, uncapped)
      || uncapped && (untakenRequest(s, nowMs, waitingSinceMs) || leftAlone(s, nowMs))) && (s.lastStaffMessageAtMs ?? -1) < s.sinceMs
    && !leftByCustomer(s);
}
/** They stopped Sanad, or asked for their data to be erased. */
const leftByCustomer = (s: GatewaySanadField): boolean => !!s.stopped || s.stopRequestedAtMs != null || s.stopInboundAtMs != null || gatewayErasureActive(s);
/** Money somebody waits for and a crisis stay with the colleague, whatever else is due. */
const LIST_HOLDS = ['payment', 'paywall_media', 'distress'];
/** #180: what a chat the staff hold means for the list its customer paid for. `return`: a colleague's message holds the chat, not the list, so Sanad
 * takes it back as the list goes out. `hold`: a person has to finish first. `none`: nobody holds it, or the customer left.
 * `human_reply` always follows Sanad's own time in the chat: an older hand-off still saved beside it is over. Only a crisis Sanad was still reading when
 * the colleague wrote is new: it is saved beside `human_reply` too, minutes from it. */
export function listHold(s: GatewaySanadField | undefined): 'none' | 'return' | 'hold' {
  if (s?.owner !== 'human' || leftByCustomer(s)) return 'none';
  const crisis = s.handoff?.reason === 'distress' && s.handoff.atMs >= s.sinceMs - 10 * 60_000;
  return !s.protected || crisis || s.reason === 'handoff' && LIST_HOLDS.includes(s.detail ?? s.handoff?.reason ?? '') ? 'hold' : 'return';
}
/** What the customer asked for while a return was under way: giving the chat back to the staff must not lose it. */
export function customerControls(s: GatewaySanadField | undefined): Partial<GatewaySanadField> {
  const { stopped, stopRequestedAtMs, stopInboundAtMs, erasureRequestedAtMs, erasureInboundAtMs, erasureInputSeq } = s ?? {};
  return Object.fromEntries(Object.entries({ stopped, stopRequestedAtMs, stopInboundAtMs, erasureRequestedAtMs, erasureInboundAtMs, erasureInputSeq })
    .filter(([, value]) => value !== undefined));
}
export function textHash(text: string): string { return createHash('sha256').update(text.trim()).digest('hex').slice(0, 16); }
export function isSanadEcho(existing: GatewaySanadField, text: string, tsMs: number): boolean {
  return existing.lastSendTextHash === textHash(text) && typeof existing.lastSendAtMs === 'number'
    && Math.abs(tsMs - existing.lastSendAtMs) <= 120_000;
}
