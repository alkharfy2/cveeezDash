import { canAiAutoReply } from '../whatsapp/ai-policy-gate';
/**
 * The single decision point: should the smart funnel handle this message?
 *
 * Everything that can stop the funnel lives here, in one readable function, so
 * "why did/didn't the funnel run for this client?" has one answer and one place
 * to look. The webhook calls this and does nothing funnel-related if it says no.
 *
 * Ordered cheapest-first: an env flag costs nothing, a cached kill switch costs
 * a Firestore read every few seconds, the flow body costs one per minute.
 *
 * ── The kill switch ──────────────────────────────────────────────────────
 * Three independent layers, because the one that is easiest to reach is not
 * the one that survives the worst failure:
 *
 *   1. FUNNEL_KILL_SWITCH=1  (env)      — absolute, zero reads, survives a
 *                                          Firestore outage. Needs a redeploy,
 *                                          so it is the break-glass option.
 *   2. whatsapp_settings/funnel_runtime — the dashboard button. Takes effect
 *                                          everywhere within KILL_TTL_MS.
 *   3. funnel_flows/{id}.enabled        — the per-flow switch on the editor.
 *
 * Any one of them being off stops the funnel. That asymmetry is deliberate:
 * turning it OFF must be easy and fast, turning it ON must be explicit.
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { getCachedFlow } from './store';
import type { FunnelFlow } from './schema';

const RUNTIME_DOC = 'funnel_runtime';
const RUNTIME_COLLECTION = 'whatsapp_settings';

/**
 * 🔴 The `sentBy` value the funnel MUST use on every outbound message.
 *
 * This is not cosmetic. `saveOutboundMessage` classifies a sender as HUMAN
 * unless it starts with `ai` or appears in its automation list — and a human
 * send stamps `lastHumanReplyAt`, which this gate treats as "a moderator is in
 * the thread, go silent for 12 hours".
 *
 * So a funnel that sent as `'funnel'` would be recorded as a human reply, and
 * the gate would mute the funnel immediately after its OWN first message: the
 * client gets the menu, taps an option, and is met with silence forever. It
 * would also reassign the conversation away from the AI to a moderator named
 * "funnel".
 *
 * The `ai-` prefix is load-bearing. Exported as a constant, and pinned by a
 * test, so a later rename cannot reintroduce that failure quietly.
 */
export const FUNNEL_SENT_BY = 'ai-funnel';

/**
 * Kill-switch cache TTL. Short on purpose and separate from the flow-body cache
 * (60s): an emergency stop that takes a minute to reach every serverless
 * instance is not an emergency stop. The doc is three fields, so re-reading it
 * every few seconds is negligible next to what the AI pipeline already spends.
 */
const KILL_TTL_MS = 10_000;

/** A funnel position older than this restarts instead of resuming. */
const STALE_FUNNEL_MS = 24 * 60 * 60 * 1000;

/**
 * The funnel var meaning "the teaser is out, we are waiting for the money".
 *
 * Declared here rather than in runtime.ts because the GATE has to know about it:
 * a client in this state must never be treated as stale. runtime.ts imports it
 * so the two can never drift to different strings.
 */
export const AWAITING_PAYMENT_VAR = '__awaitingPayment';

/**
 * How long a paid-and-waiting position survives. Deliberately long — the client
 * has been quoted a price and may pay days later — but not unbounded, so a
 * thread nobody remembers eventually restarts clean.
 */
const AWAITING_PAYMENT_MAX_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * How long after a human reply the funnel stays quiet. Owner rule: if a
 * moderator is in the thread, the AI says nothing at all.
 */
const HUMAN_SILENCE_MS = 12 * 60 * 60 * 1000;

/**
 * How long an escalation mutes the funnel. Mirrors the classic AI pipeline's own
 * auto-resume (ai-handler.ts) deliberately — before this, only that pipeline could
 * ever un-stick a thread and the funnel stayed loyal to the flag forever.
 */
const ESCALATION_AUTO_RESUME_MS = 24 * 60 * 60 * 1000;

/**
 * Shorter window for an escalation that was a SYSTEM fault and that no human ever
 * took. Nobody was coming, so the only thing the long window buys is more silence.
 */
const ABANDONED_ESCALATION_MS = 60 * 60 * 1000;

export interface FunnelRuntimeState {
  killed: boolean;
  killedAt?: number;
  killedBy?: string;
  /** When the funnel was last switched on — the cutoff for "new conversations only". */
  enabledAt?: number;
  /**
   * Staff numbers (digits only) that run the funnel even while it is switched
   * off, and regardless of the new-conversations-only cutoff.
   *
   * Without this there is no way to walk the whole flow before exposing it:
   * "test send" delivers only the FIRST step, and the moment you tap a row the
   * reply hits a disabled gate and nothing happens. The only alternative was to
   * enable it for real customers and find out there — which is exactly backwards.
   */
  testPhones?: string[];
}

let killCache: { state: FunnelRuntimeState; at: number } | null = null;

export function invalidateRuntimeCache(): void {
  killCache = null;
  aiEnabledCache = null;
}

export async function getFunnelRuntime(): Promise<FunnelRuntimeState> {
  if (killCache && Date.now() - killCache.at < KILL_TTL_MS) return killCache.state;
  try {
    const snap = await getAdminDb().collection(RUNTIME_COLLECTION).doc(RUNTIME_DOC).get();
    const data = snap.data() || {};
    const state: FunnelRuntimeState = {
      killed: data.killed === true,
      killedAt: typeof data.killedAt === 'number' ? data.killedAt : undefined,
      killedBy: typeof data.killedBy === 'string' ? data.killedBy : undefined,
      enabledAt: typeof data.enabledAt === 'number' ? data.enabledAt : undefined,
      testPhones: Array.isArray(data.testPhones)
        ? (data.testPhones as unknown[]).filter((p): p is string => typeof p === 'string')
        : [],
    };
    killCache = { state, at: Date.now() };
    return state;
  } catch (err) {
    // FAIL CLOSED. If we cannot read the switch we cannot know it wasn't
    // flipped, and the cost of wrongly staying off (the existing AI answers,
    // as it does today) is far lower than the cost of wrongly staying on.
    console.error('[funnel/gate] runtime read failed — treating as killed', err);
    return { killed: true };
  }
}

export async function setFunnelKilled(killed: boolean, by: string): Promise<void> {
  await getAdminDb().collection(RUNTIME_COLLECTION).doc(RUNTIME_DOC).set(
    { killed, killedAt: Date.now(), killedBy: by },
    { merge: true },
  );
  invalidateRuntimeCache();
}

/** Replace the staff test-number list. Digits only; the gate normalises on read. */
export async function setFunnelTestPhones(phones: string[]): Promise<void> {
  await getAdminDb().collection(RUNTIME_COLLECTION).doc(RUNTIME_DOC).set(
    { testPhones: phones },
    { merge: true },
  );
  invalidateRuntimeCache();
}

/** Stamp the "new conversations only" cutoff. Called when the flow is enabled. */
export async function markFunnelEnabledNow(): Promise<void> {
  await getAdminDb().collection(RUNTIME_COLLECTION).doc(RUNTIME_DOC).set(
    { enabledAt: Date.now() },
    { merge: true },
  );
  invalidateRuntimeCache();
}

/**
 * The team's existing master AI switch (whatsapp_settings/ai.aiEnabled).
 *
 * The funnel runs EARLIER in the webhook than the settings read, so it would
 * otherwise keep talking after someone flipped the switch everyone already
 * knows as "turn the AI off" — a genuinely nasty surprise during an incident.
 * Cached because getWhatsAppSettings() is an uncached read and this project has
 * already had one Firestore quota outage.
 */
const AI_SETTINGS_TTL_MS = 30_000;
let aiEnabledCache: { enabled: boolean; at: number } | null = null;

async function isGlobalAiEnabled(): Promise<boolean> {
  if (aiEnabledCache && Date.now() - aiEnabledCache.at < AI_SETTINGS_TTL_MS) {
    return aiEnabledCache.enabled;
  }
  try {
    const snap = await getAdminDb().collection(RUNTIME_COLLECTION).doc('ai').get();
    const enabled = snap.exists ? snap.data()?.aiEnabled === true : false;
    aiEnabledCache = { enabled, at: Date.now() };
    return enabled;
  } catch {
    // Fail closed, same as the kill switch: the normal pipeline still answers.
    return false;
  }
}

export type FunnelSkipReason =
  | 'ai_policy'
  | 'env_kill_switch'
  | 'runtime_killed'
  | 'global_ai_disabled'
  | 'no_active_flow'
  | 'pre_existing_conversation'
  | 'human_in_thread'
  | 'escalated'
  | 'opted_out'
  | 'ai_paused';

export type FunnelDecision =
  | { run: false; reason: FunnelSkipReason }
  | { run: true; flow: FunnelFlow; resume: boolean };

/**
 * The global half of the decision — everything that does NOT depend on which
 * conversation this is.
 *
 * Split out so the runtime can answer "is the funnel even on?" before spending
 * a Firestore read on the conversation document. With the funnel disabled (the
 * normal state, and the state on every deploy) the previous ordering paid one
 * extra read per inbound message forever. This project has already had a
 * Firestore quota outage; a per-message read for a feature that is switched off
 * is exactly the shape of that failure.
 *
 * Every check here is cached, so calling it twice per message costs nothing.
 */
export async function funnelPreflight(phone?: string): Promise<
  { ok: false; reason: FunnelSkipReason } | { ok: true; flow: FunnelFlow; isTester: boolean }
> {
  // The kill switch is ABSOLUTE — it stops testers too. An emergency stop with
  // exceptions is not an emergency stop.
  if (process.env.FUNNEL_KILL_SWITCH === '1') return { ok: false, reason: 'env_kill_switch' };

  const runtime = await getFunnelRuntime();
  if (runtime.killed) return { ok: false, reason: 'runtime_killed' };

  const isTester = isTestPhone(runtime, phone);

  // `aiEnabled` and `flow.enabled` are both CUSTOMER-facing switches: they mean
  // "no automated replies to customers". A registered test number bypasses
  // both — otherwise staging mode is useless, because validating the funnel
  // would require switching the AI on for everyone first, which is the exact
  // exposure staging mode exists to avoid. The kill switch above is the one
  // that stops everybody, testers included.
  if (!isTester && !(await isGlobalAiEnabled())) {
    return { ok: false, reason: 'global_ai_disabled' };
  }

  const flow = await getCachedFlow();
  if (!flow) return { ok: false, reason: 'no_active_flow' };
  // NOTE (merge, 2026-08-05): `flow.enabled` is NO LONGER checked here. Preflight cannot see
  // the conversation, and an ADOPTED conversation (the AI salesman handed it to the machine
  // mid-thread) must keep running even while the flow is disabled for organic self-starts.
  // The enabled check moved into shouldFunnelHandle, where it gates NEW entries only.

  return { ok: true, flow, isTester };
}

/** Digits-only comparison so +20…/0…/20… all match one stored entry. */
export function isTestPhone(runtime: FunnelRuntimeState, phone?: string): boolean {
  if (!phone || !runtime.testPhones?.length) return false;
  const target = phone.replace(/\D/g, '');
  if (!target) return false;
  return runtime.testPhones.some((p) => {
    const stored = p.replace(/\D/g, '');
    if (!stored) return false;
    // Compare on the last 9 digits: the same person appears as 01029010778,
    // 201029010778 and +201029010778 across the app, and a country-code
    // mismatch must not make a tester look like a customer.
    return stored === target || stored.slice(-9) === target.slice(-9);
  });
}

/** The conversation fields the gate needs. Kept structural so callers can pass raw data. */
export interface GateConversation {
  createdAt?: { toMillis?: () => number } | number | null;
  /** When the thread was escalated — drives the stale-escalation resume below. */
  escalatedAt?: { toMillis?: () => number } | number | null;
  /** Why it was escalated: a customer request is honoured longer than a system fault. */
  escalationReason?: string;
  /** Still 'AI'/empty ⇒ no human ever actually took the escalation. */
  assignedModerator?: string | null;
  funnelState?: {
    stepId?: string;
    /** In-memory engine flag — historically never persisted; kept for callers that set it. */
    completed?: boolean;
    /** What persistState/unlock-core actually WRITE when a flow finishes. */
    completedAt?: { toMillis?: () => number } | number | null;
    lastAdvancedAt?: { toMillis?: () => number } | number;
    /** Collected answers + the `__`-prefixed internal flags the gate reads. */
    vars?: Record<string, string>;
  } | null;
  lastHumanReplyAt?: { toMillis?: () => number } | number | null;
  escalated?: boolean;
  optedOut?: boolean;
  aiPaused?: boolean;
  awaitingPaymentReview?: boolean;
  paymentConfirmed?: boolean;
  // NOTE: `assignedToAi` is deliberately NOT a gate input. New CTWA leads get a
  // moderator assigned on arrival (before anyone replies), so requiring it
  // would mean the funnel never ran. Human presence is judged by an actual
  // reply — lastHumanReplyAt — not by an assignment.
}

/** ق48: payment confirmation, receipt acknowledgement and delivery bypass AI policy. */
export function isFunnelPaymentExempt(conv: GateConversation): boolean {
  return conv.funnelState?.vars?.[AWAITING_PAYMENT_VAR] === '1'
    || conv.awaitingPaymentReview === true || conv.paymentConfirmed === true;
}

function toMillis(v: unknown): number {
  if (typeof v === 'number') return v;
  const ts = v as { toMillis?: () => number } | null | undefined;
  return ts?.toMillis?.() ?? 0;
}

/**
 * Decide whether the funnel handles this inbound message.
 *
 * Rollout mode is "new conversations only" (owner decision): a conversation
 * qualifies only if it started AFTER the funnel was switched on. Threads that
 * were already mid-negotiation when the switch flipped keep their existing
 * handling — a client who was talking to a human about pricing must not
 * suddenly be handed a menu. Once a conversation HAS funnel state it always
 * continues, even past a later re-enable.
 */
export async function shouldFunnelHandle(
  conv: GateConversation,
  /** The client's number — lets a registered test number bypass the rollout gate. */
  phone?: string,
): Promise<FunnelDecision> {
  // 1. Break-glass env switch FIRST — genuinely zero I/O. Reading the runtime
  //    doc before this check meant the "works even if Firestore is down"
  //    property held only by accident (via fail-closed-on-throw).
  if (process.env.FUNNEL_KILL_SWITCH === '1') {
    return { run: false, reason: 'env_kill_switch' };
  }

  // 2. GLOBAL stops before per-conversation ones. When the kill switch is on,
  //    reporting a local reason ("escalated") instead hid the global stop from
  //    the diagnostics page — the admin sees a per-client excuse while the
  //    whole feature is off.
  const runtime = await getFunnelRuntime();
  if (runtime.killed) return { run: false, reason: 'runtime_killed' };

  const tester = isTestPhone(runtime, phone);

  // 3. The team's existing master AI switch — still a GLOBAL stop, so it belongs
  //    above the per-conversation ones. Reported below them, the diagnostics
  //    page told an admin "المحادثة متصعّدة" while the entire feature was off:
  //    a per-client excuse for a global outage, during an incident, which is the
  //    worst possible moment to be given the wrong answer. Cached (30s), so
  //    checking it earlier costs no extra Firestore reads.
  //    Testers bypass it (see funnelPreflight).
  if (!tester && !(await isGlobalAiEnabled())) {
    return { run: false, reason: 'global_ai_disabled' };
  }

  // 4. Never speak over a human.
  //    A tester IS the human in their own thread — their past replies would
  //    silence the funnel on the very conversation they are testing. Same for
  //    `escalated` and `aiPaused`: escalation is the single most important path
  //    to test, and being permanently locked out of retrying it made staging
  //    mode useless. `optedOut` is NOT bypassed — that is a customer's own
  //    instruction, not an operational flag.
  const lastHuman = toMillis(conv.lastHumanReplyAt);
  if (!tester && lastHuman && Date.now() - lastHuman < HUMAN_SILENCE_MS) {
    return { run: false, reason: 'human_in_thread' };
  }
  if (conv.optedOut === true) return { run: false, reason: 'opted_out' };
  if (!tester && conv.escalated === true) {
    // ⚠️ ESCALATION WITH NOBODY ON SHIFT USED TO MEAN SILENCE FOREVER.
    //
    // This check had no expiry, while the classic AI pipeline auto-resumes after
    // 24h (ai-handler.ts) — so the flag someone else clears kept the FUNNEL, which
    // owns the sale, muted indefinitely. Live case 201068361156 (2026-08-04): a
    // system fault escalated her thread with an internal "الفلو انتهى عند خطوة" note,
    // no moderator was rostered so the single notification went to admins and was
    // missed, and she then sent SIXTEEN messages — button taps, "؟؟؟", "ابدأ من
    // الاول" — over 48 minutes into total silence.
    //
    // Two windows, because two very different situations shared one flag:
    //  • a client who ASKED for a person keeps the full 24h — resuming early would
    //    talk over the request they made.
    //  • a SYSTEM-FAULT escalation that no human ever picked up (assignedModerator
    //    still 'AI' or empty) resumes after an hour. Nobody was ever coming; an
    //    hour of silence is already worse than anything the machine might say.
    const escAt = toMillis(conv.escalatedAt);
    const age = escAt ? Date.now() - escAt : 0;
    const SYSTEM_FAULT_REASONS = ['unknown_service', 'funnel_stalled', 'complex_question'];
    const nobodyTookIt = !conv.assignedModerator || conv.assignedModerator === 'AI';
    const systemFault = SYSTEM_FAULT_REASONS.includes(conv.escalationReason || '');
    const resumable = escAt
      && (age > ESCALATION_AUTO_RESUME_MS
        || (systemFault && nobodyTookIt && age > ABANDONED_ESCALATION_MS));
    if (!resumable) return { run: false, reason: 'escalated' };
    console.log(
      `[funnel/gate] resuming an escalation nobody serviced (${conv.escalationReason || 'unknown'},`
      + ` ${Math.round(age / 60000)}m old) — silence is the worse outcome`,
    );
  }
  if (!tester && conv.aiPaused === true) return { run: false, reason: 'ai_paused' };

  // Receipt acknowledgements and paid delivery use separate service paths (ق48).
  if (!isFunnelPaymentExempt(conv)
    && !(await canAiAutoReply({ conversationId: phone?.replace(/\D/g, ''), lineId: 'cveeez', conversation: conv as unknown as Record<string, unknown>, nowMs: Date.now() })).allowed) {
    return { run: false, reason: 'ai_policy' };
  }

  // 5. The flow must exist. The `enabled` check is deliberately BELOW the resume block:
  //    a conversation that is already inside the machine — organically or because the AI
  //    salesman ADOPTED it mid-thread (the merge's handoff) — must keep running even while
  //    `flow.enabled` is false. In the merged design `enabled` means "the funnel may
  //    self-start on brand-new conversations" (the retired welcome-menu entry), not
  //    "the machinery exists".
  const flow = await getCachedFlow();
  if (!flow) return { run: false, reason: 'no_active_flow' };

  // 5b. Already inside the funnel → always continue, regardless of the cutoff or `enabled`.
  const state = conv.funnelState;
  // `completedAt` is what persistState and unlock-core actually WRITE; the
  // in-memory engine's `completed` boolean never reaches Firestore. Reading
  // only `state.completed` here meant the "finished → normal path owns them"
  // branch below could never fire, and a finished funnel (including every
  // auto-unlocked purchase) resumed into the step graph on the next message.
  const finished = Boolean(state?.completed || state?.completedAt);
  if (state?.stepId && !finished) {
    // A client who vanished mid-flow and came back days later should not be
    // answered as though they were still on question 4 of 8. Restart clean —
    // collected answers are preserved by the engine's skipIfSet.
    //
    // A MISSING lastAdvancedAt is treated as stale, not as fresh. The previous
    // `lastAdvanced > 0 &&` guard silently disabled the staleness rule for any
    // conversation whose timestamp was never written or was dropped — those
    // resumed from a months-old step forever.
    //
    // ⚠️ A CLIENT WAITING TO PAY IS NEVER STALE.
    //
    // `lastAdvancedAt` freezes the moment the teaser goes out — every
    // awaiting-payment turn persists with advanced=false, deliberately, so the
    // stall detector keeps counting. So a client who saw the price on Monday
    // night and transferred the money on Wednesday morning (waiting for their
    // salary, or asking a relative to send it — the normal case, not an edge
    // case) crossed the 24h line while doing exactly what we asked.
    //
    // Their receipt then arrived with `resume: false`, which drops `prior` to
    // null and skips the awaiting-payment branch entirely: no acknowledgement,
    // no `awaitingPaymentReview`, no escalation, nobody told the money came in.
    // They were answered with "أهلاً بيك في CVeeez 👋 اختار اللي محتاجه" — and
    // if they walked the menu again, generation cleared the payment flags and
    // re-sent the same teaser asking for another 150 EGP.
    //
    // Paid-and-waiting outranks tidiness. The outer cap only stops a thread
    // resuming from a state everyone has long forgotten.
    const awaitingPayment = state.vars?.[AWAITING_PAYMENT_VAR] === '1';
    const lastAdvanced = toMillis(state.lastAdvancedAt) || toMillis(conv.createdAt);
    // A MISSING timestamp means "unknown age", and the two cases want opposite
    // defaults. For a normal position, unknown = stale (an untimestamped state
    // resumed a months-old step forever). For a client waiting to pay, unknown
    // = FRESH: treating it as stale reintroduces the exact bug this branch
    // exists to prevent — their receipt arrives, the state is dropped, and they
    // get the welcome menu and a second 150 EGP request. Money outranks tidiness
    // in both directions.
    const age = lastAdvanced ? Date.now() - lastAdvanced : (awaitingPayment ? 0 : Infinity);
    const stale = awaitingPayment
      ? age > AWAITING_PAYMENT_MAX_MS
      : !lastAdvanced || age > STALE_FUNNEL_MS;
    return { run: true, flow, resume: !stale };
  }
  if (finished) {
    // Finished the funnel already — the normal AI/human path owns them now.
    return { run: false, reason: 'pre_existing_conversation' };
  }

  // 5c. No existing state → this would be a NEW organic entry (the welcome menu).
  //     Only here does `enabled` apply. With the flow disabled in production this is
  //     the retirement of the menu-first funnel: the machine now only receives
  //     conversations the salesman hands it.
  if (!flow.enabled && !tester) return { run: false, reason: 'no_active_flow' };

  // 6. Rollout gate: new conversations only — bypassed for testers, whose own
  //    thread with the business is by definition old.
  if (!tester) {
    const cutoff = runtime.enabledAt || 0;
    const created = toMillis(conv.createdAt);
    if (!cutoff || !created || created < cutoff) {
      return { run: false, reason: 'pre_existing_conversation' };
    }
  }

  return { run: true, flow, resume: false };
}

/** Arabic labels for the skip reasons — used by the settings page diagnostics. */
export const SKIP_REASON_LABELS: Record<FunnelSkipReason, string> = {
  ai_policy: 'سياسة الإرسال الآلي تمنع الرد',
  env_kill_switch: 'مقفول من متغيّر البيئة (FUNNEL_KILL_SWITCH)',
  runtime_killed: 'مقفول من زر الإيقاف',
  global_ai_disabled: 'الـ AI مقفول من إعدادات واتساب العامة',
  no_active_flow: 'مفيش فلو مفعّل',
  pre_existing_conversation: 'محادثة قديمة — الفلو للعملاء الجداد بس',
  human_in_thread: 'مشرف بشري رد في المحادثة',
  escalated: 'المحادثة متصعّدة',
  opted_out: 'العميل ألغى الاشتراك',
  ai_paused: 'الـ AI متوقف للمحادثة دي',
};
