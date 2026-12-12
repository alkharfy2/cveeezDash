import { assertRecipientNotSuppressed, RecipientSuppressed, SuppressionUnavailable, recipientSuppression } from '../gateway/suppression';
import type { DocumentData, DocumentReference, Firestore } from 'firebase-admin/firestore';
import { nextFollowUp, dueAfterSend, normalizeStageFollowUp, composeFollowUpMessage, inSendingHours, type FollowUpState, type StageFollowUpConfig } from './stage-follow-up';
import { gatewaySendAddress, normalizePhoneForConversationId } from '../gateway/normalize';
import { sanadOutreachHoldUntil } from '../gateway/outreach-hold';
import type { BrandOffer } from '../brands/knowledge';
import { CLASSIFIED_SOURCES } from './pipeline-stage';
const sanadOwnsConversation = (c: { sanad?: { owner?: string } } | null | undefined) => c?.sanad?.owner === 'sanad';

/** Ends in `-system`: inbox, KPI and ownership all read it as automation, never as a moderator's reply. */
export const FOLLOW_UP_SENDER = 'stage-follow-up-system';
/** Field the cron queries (`<= now`, oldest first). Written by the classifier and by every run. */
export const DUE_FIELD = 'stageFollowUpDueAt';
/** Due threads read per run. Bounded so a backlog can never turn into a read spike. */
const SCAN_LIMIT = 100;
const LOCK_MS = 10 * 60_000;
/** A run stops picking new threads after this, well inside the lock, so an expired lock never overlaps a live run. */
const TIME_BUDGET_MS = 4 * 60_000;
const MIN = 60_000;
/** How late WAHA may still deliver (and echo) a send this run gave up on. */
const ECHO_GRACE_MS = 2 * MIN;
const LOCK_DOC = 'stage-follow-up';

type FolderImage = { url: string; fileName: string; mimeType: string };
type ContentCache = { offers: Map<string, BrandOffer[]>; images: Map<string, FolderImage[]> };
type NumberState = { status: string; brandId: string };

export interface RunDeps {
  db: Firestore;
  now: number;
  cairoHour: number;
  claimSlot: (p: { session: string; dailyCap: number; minGapMs: number }) => Promise<{ allowed: boolean; reason: string }>;
  /** Resolves to WAHA's id (or null when WAHA answered OK without one — the message still went out); throws on failure. */
  sendText: (session: string, address: string, text: string, beforeSend?: () => Promise<void>) => Promise<string | null>;
  sendImage?: (session: string, address: string, url: string, fileName: string, mimeType: string, caption: string, beforeSend?: () => Promise<void>) => Promise<string | null>;
  loadOffers?: (brandId: string) => Promise<BrandOffer[]>;
  loadFolderImages?: (brandId: string, folderId: string) => Promise<FolderImage[]>;
  saveOutbound: (opts: { session: string; brandId: string; channelNumberDisplay?: string | null; customerPhone: string | null; customerLid?: string | null; conversationId: string; text: string; providerMessageId: string; sentBy: string; sentByName?: string; automated?: boolean; mediaType?: 'image'; mediaUrl?: string; caption?: string; fileName?: string; mimeType?: string }) => Promise<void>;
  /** The number itself is unusable (logged out / session gone) — not this customer's fault. */
  isNumberDown: (e: unknown) => boolean;
  onSent?: (session: string) => Promise<void>;
  onFailed?: (session: string) => Promise<void>;
}
export interface RunSummary { brands: number; scanned: number; sent: number; failed: number; requeued: number; skipped: Record<string, number> }

/**
 * One run at a time: two overlapping runs would read the same «next step» and send it twice. The lock carries this
 * run's token and is released only by its owner, so a run that outlived its lock cannot free the next run's lock.
 */
async function takeLock(db: Firestore, now: number, token: string): Promise<{ ok: boolean; sweepDay?: string }> {
  const ref = db.collection('cron_locks').doc(LOCK_DOC);
  return db.runTransaction(async tx => {
    const data = (await tx.get(ref)).data() ?? {};
    if ((Number(data.until) || 0) > now) return { ok: false };
    tx.set(ref, { until: now + LOCK_MS, token }, { merge: true });
    return { ok: true, sweepDay: typeof data.sweepDay === 'string' ? data.sweepDay : undefined };
  });
}
async function releaseLock(db: Firestore, token: string, extra: Record<string, unknown>) {
  const ref = db.collection('cron_locks').doc(LOCK_DOC);
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).data()?.token === token) tx.set(ref, { until: 0, ...extra }, { merge: true });
  }).catch(() => undefined);
}

/**
 * Once a day: «بيفكر» threads with no due time at all (classified through a path that did not queue them) get one.
 * Reads only the moderator-classified «بيفكر» threads, a small set.
 */
async function requeueStragglers(db: Firestore): Promise<number> {
  const snap = await db.collection('gateway_conversations').where('stageOverride', '==', 'thinking').get();
  const missing = snap.docs.filter(d => !sanadOwnsConversation(d.data()) && CLASSIFIED_SOURCES.includes(String(d.data().stageSource)) && d.data()[DUE_FIELD] === undefined);
  await Promise.all(missing.map(d => d.ref.set({ [DUE_FIELD]: 0 }, { merge: true })));
  return missing.length;
}

/**
 * One pass of «بيفكر» reminders over gateway threads (95% of traffic; the official line and Messenger only allow free
 * text within 24 hours of the customer's last message, so they are not part of this sequence).
 * While no brand is ON and inside its hours, a run reads the brands collection only.
 */
export async function runStageFollowUps(deps: RunDeps): Promise<RunSummary> {
  const summary: RunSummary = { brands: 0, scanned: 0, sent: 0, failed: 0, requeued: 0, skipped: {} };
  const skip = (reason: string) => { summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1; };
  const configs = new Map<string, StageFollowUpConfig>((await deps.db.collection('gateway_brands').get()).docs
    .map(d => [d.id, normalizeStageFollowUp(d.data().followUp)]));
  summary.brands = [...configs.values()].filter(c => c.enabled && inSendingHours(deps.cairoHour, c)).length;
  if (!summary.brands) return summary;
  const token = deps.now + '-' + Math.random().toString(36).slice(2);
  const lock = await takeLock(deps.db, deps.now, token);
  if (!lock.ok) { skip('another_run_active'); return summary; }
  const today = new Date(deps.now + 2 * 3_600_000).toISOString().slice(0, 10);
  const started = Date.now();
  try {
    if (lock.sweepDay !== today) summary.requeued = await requeueStragglers(deps.db);
    const snap = await deps.db.collection('gateway_conversations')
      .where(DUE_FIELD, '<=', deps.now).orderBy(DUE_FIELD).limit(SCAN_LIMIT).get();
    // Per run: a number's status is read once, and a number that refused a send is not asked again.
    const numbers = new Map<string, NumberState>();
    const content: ContentCache = { offers: new Map(), images: new Map() };
    for (const doc of snap.docs) {
      if (Date.now() - started > TIME_BUDGET_MS) { skip('time_budget'); break; }
      summary.scanned++;
      const reason = await processOne(deps, doc.ref, doc.id, doc.data(), configs, numbers, summary, content);
      if (reason) skip(reason);
    }
  } finally {
    await releaseLock(deps.db, token, { sweepDay: today });
  }
  return summary;
}

const later = (ref: DocumentReference, dueAt: number | null, extra: Record<string, unknown> = {}) =>
  ref.set({ [DUE_FIELD]: dueAt, ...extra }, { merge: true });

async function processOne(deps: RunDeps, ref: DocumentReference, id: string, conv: DocumentData, configs: Map<string, StageFollowUpConfig>, numbers: Map<string, NumberState>, summary: RunSummary, content: ContentCache): Promise<string | null> {
  if (sanadOwnsConversation(conv)) { await later(ref, null); return 'sanad'; }
  if ((await recipientSuppression({ collection: 'gateway_conversations', conversationId: id, db: deps.db })).suppressed) { await later(ref, deps.now + 24 * 60 * MIN); return 'opted_out'; }
  const brandId = String(conv.brandId || '');
  const config = configs.get(brandId);
  // Checked again soon rather than dropped: switching the brand on (or reaching its hours) must pick these up.
  // A daily recheck keeps a switched-off brand from crowding the switched-on ones out of the 100-thread window.
  if (!config?.enabled) { await later(ref, deps.now + 24 * 60 * MIN); return 'brand_off'; }
  if (!inSendingHours(deps.cairoHour, config)) { await later(ref, deps.now + 60 * MIN); return 'outside_hours'; }
  const decision = nextFollowUp(conv, config, deps.now);
  if (!decision.send) {
    await later(ref, decision.dueAt, decision.state && decision.state.done !== (conv.stageFollowUp?.done === true) ? { stageFollowUp: decision.state } : {});
    return decision.reason;
  }
  const step = config.steps[decision.step];
  if (step.attach === 'offer' && !content.offers.has(brandId)) content.offers.set(brandId, await deps.loadOffers?.(brandId) ?? []);
  const folderKey = brandId + '/' + step.folderId;
  if (step.attach === 'folder' && step.folderId && !content.images.has(folderKey)) content.images.set(folderKey, await deps.loadFolderImages?.(brandId, step.folderId) ?? []);
  const message = composeFollowUpMessage(step, { clientName: conv.clientName, nowMs: deps.now, offers: content.offers.get(brandId) ?? [], folderImages: content.images.get(folderKey) });
  // Loading media takes time; a reply or opt-out in that window must win.
  conv = (await ref.get()).data() ?? {};
  if (sanadOwnsConversation(conv)) { await later(ref, null); return 'sanad'; }
  const recheck = nextFollowUp(conv, config, Date.now());
  if (!recheck.send) { await later(ref, recheck.dueAt); return 'changed_before_send_' + recheck.reason; }
  if (recheck.step !== decision.step) return 'changed_before_send';
  if (message.kind === 'skip') {
    const sent = decision.step + 1;
    await later(ref, dueAfterSend(decision.anchorMs, decision.step, deps.now, config), {
      stageFollowUp: { anchorMs: decision.anchorMs, sent, lastSentAt: deps.now, failures: decision.state.failures, done: sent >= config.steps.length } satisfies FollowUpState,
    });
    return 'step_skipped_' + message.reason;
  }
  const session = String(conv.channelNumberId || '');
  const address = gatewaySendAddress(conv);
  if (!session || !address) { await later(ref, null); return 'no_address'; }
  const deferOutreachHold = async () => {
    const data = (await deps.db.collection('gateway_sessions').doc(session).get()).data();
    const until = sanadOutreachHoldUntil(data, deps.now);
    if (until === null) return false;
    await later(ref, until); return true;
  };
  if (await deferOutreachHold()) return 'number_halted_after_failures';
  let ownerReadNow = false;
  if (!numbers.has(session)) {
    const data = (await deps.db.collection('gateway_sessions').doc(session).get()).data();
    numbers.set(session, { status: String(data?.status ?? 'UNKNOWN'), brandId: String(data?.brandId || '') });
    ownerReadNow = true;
  }
  const number = numbers.get(session)!;
  if (number.status === 'BUSY') return 'number_busy'; // a gap / short halt → stays due for the next run
  // The number used up its day: every one of its threads waits, not just the first one that found out.
  if (number.status === 'CAPPED') { await later(ref, deps.now + 120 * MIN); return 'number_daily_cap'; }
  if (number.status !== 'WORKING') { await later(ref, deps.now + 30 * MIN); return 'number_offline'; }
  // Ownership is re-read before every later send of the run (status stays cached): a number re-bound to another brand
  // mid-run must never carry the old brand's offer or image.
  if (!ownerReadNow) number.brandId = String((await deps.db.collection('gateway_sessions').doc(session).get()).data()?.brandId || '');
  if (number.brandId && number.brandId !== String(conv.brandId || '')) { await later(ref, null); return 'number_moved_brand'; }
  // Claimed last, right before sending: the counter is shared with the AI and campaigns, so a skipped thread must
  // never consume one of the number's sends.
  const slot = await deps.claimSlot({ session, dailyCap: config.dailyCapPerNumber, minGapMs: config.minGapMinutes * MIN });
  if (!slot.allowed) {
    const capped = slot.reason.startsWith('daily_cap');
    number.status = capped ? 'CAPPED' : 'BUSY';
    // Daily cap: the number is done for hours; a gap or a halted number clears within a run or two.
    if (capped) await later(ref, deps.now + 120 * MIN);
    return 'number_' + slot.reason.replace(/_\d+\/\d+$/, '');
  }

  const text = message.text;
  let imageSent = false;
  let providerId: string | null;
  const sendStartedAt = Date.now();
  const beforeSend = () => assertRecipientNotSuppressed({ collection: 'gateway_conversations', conversationId: id, db: deps.db });
  const finalCheck = async () => {
    if (await deferOutreachHold()) return 'number_halted_after_failures';
    const fresh = (await ref.get()).data();
    if (sanadOwnsConversation(fresh)) {
      await later(ref, null); return 'sanad';
    }
    if ((await recipientSuppression({ collection: 'gateway_conversations', conversationId: id, db: deps.db })).suppressed) { await later(ref, deps.now + 24 * 60 * MIN); return 'opted_out'; }
    return null;
  };
  try {
    const blocked = await finalCheck();
    if (blocked) return blocked;
    if (message.kind === 'image' && deps.sendImage) {
      try {
        providerId = await deps.sendImage(session, address, message.imageUrl, message.fileName, message.mimeType, text, beforeSend);
        imageSent = true;
      } catch (e) {
        // Fall back to text only when WAHA REFUSED the image (an HTTP status came back). A timeout or a dropped
        // connection may still have delivered it, and a second send from a personal number is the worse mistake.
        const refused = e instanceof Error && /failed: HTTP \d{3}/.test(e.message);
        if (deps.isNumberDown(e) || !text || !refused) throw e;
        const blocked = await finalCheck();
        if (blocked) return blocked;
        providerId = await deps.sendText(session, address, text, beforeSend);
      }
    } else providerId = await deps.sendText(session, address, text, beforeSend);
  } catch (e) {
    if (e instanceof SuppressionUnavailable) { await later(ref, deps.now + 10 * MIN); return 'suppression_unavailable'; }
    if (e instanceof RecipientSuppressed) { await later(ref, deps.now + 24 * 60 * MIN); return 'opted_out'; }
    await deps.onFailed?.(session).catch(() => undefined);
    if (deps.isNumberDown(e)) { number.status = 'DOWN'; await later(ref, deps.now + 30 * MIN); return 'number_offline'; }
    const error = e as { name?: string; message?: string; cause?: { code?: string } } | null;
    const errorMessage = String(error?.message ?? e);
    // Definitely never left this server: WAHA not configured, nothing listening, DNS, or the connection never opened →
    // the normal retry below. Every other failure without an HTTP status (timeout, reset, broken pipe…) may have been
    // delivered.
    const neverSent = /not configured|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/.test(errorMessage)
      || ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(String(error?.cause?.code));
    if (!/failed: HTTP \d{3}/.test(errorMessage) && !neverSent) {
      // WAHA may have delivered it; only its phone echo may mirror an ambiguous send. lastSentAt is pushed past that
      // echo, which would otherwise read as a moderator's message and restart the sequence at step 1.
      const sentAt = Date.now(), sent = decision.step + 1;
      await later(ref, dueAfterSend(decision.anchorMs, decision.step, sentAt, config), {
        stageFollowUp: { anchorMs: decision.anchorMs, sent, lastSentAt: sentAt + ECHO_GRACE_MS, sendStartedAt, failures: 0, done: sent >= config.steps.length } satisfies FollowUpState,
      });
      console.warn('[stage-follow-up] ambiguous send (step advanced to prevent a duplicate)', id, e);
      return 'send_ambiguous';
    }
    // Blocked / number gone: two of these end the sequence for this customer.
    summary.failed++;
    const failures = decision.state.failures + 1;
    await later(ref, failures >= 2 ? null : deps.now + 60 * MIN, { stageFollowUp: { ...decision.state, failures } satisfies FollowUpState });
    return null;
  }
  await deps.onSent?.(session).catch(() => undefined);
  try {
    await deps.saveOutbound({
      session, brandId, channelNumberDisplay: conv.channelNumberDisplay ?? null,
      customerPhone: normalizePhoneForConversationId(conv.clientPhone) || null,
      customerLid: conv.clientLid ?? null, conversationId: id, text, providerMessageId: providerId ?? '',
      ...(imageSent && message.kind === 'image' ? { mediaType: 'image' as const, mediaUrl: message.imageUrl, caption: text, fileName: message.fileName, mimeType: message.mimeType } : {}),
      sentBy: FOLLOW_UP_SENDER, sentByName: 'متابعة «بيفكر»', automated: true,
    });
  } catch (e) {
    console.error('[stage-follow-up] mirror failed (message WAS delivered)', id, e);
  }
  // Written after the mirror (its lastMessageAt must not read as a newer real message) and even when the mirror
  // failed — otherwise the next run would send the same step again.
  const sentAt = Date.now();
  const sent = decision.step + 1;
  await later(ref, dueAfterSend(decision.anchorMs, decision.step, sentAt, config), {
    stageFollowUp: { anchorMs: decision.anchorMs, sent, lastSentAt: sentAt, sendStartedAt, failures: 0, done: sent >= config.steps.length } satisfies FollowUpState,
  });
  summary.sent++;
  return null;
}
