import { safeErrorDetail } from '@/lib/sanad/redact';
import { canAiAutoReply } from '../whatsapp/ai-policy-gate';
import { isAiNightWindow } from '../whatsapp/ai-policy';
import { getWhatsAppSettings } from '../whatsapp/settings';
import { sanadOutreachHoldUntil } from './outreach-hold';
import { replyHealthUntil } from './waha-timelock';
import { sanadReplyLimit } from './sanad-reply-limit';
/**
 * GATEWAY AUTO-SEND — letting the AI reply by itself on WAHA (moderators' personal numbers).
 *
 * The gateway was suggestion-only by construction (`saveGatewaySuggestion` hard-coded
 * `shouldAutoSend: false`). That is safe but useless at 3am with nobody to click "send", and the
 * evening moderators — whose personal numbers these are — quit.
 *
 * ⚠️ RISK, stated plainly: these are personal WhatsApp accounts on an UNOFFICIAL transport. A
 * misbehaving bot on a personal line can get that number banned, and a banned number is a real
 * person's WhatsApp. The owner accepted this risk on 2026-08-04 and chose to enable both channels
 * from day one. Everything below is the mitigation that made that acceptable:
 *
 *   1. OFF unless the brand explicitly opts in       (`gateway_brands/{id}.autoSendEnabled`)
 *   2. Env break-glass that kills it instantly       (`GATEWAY_AUTOSEND_DISABLED=true`)
 *   3. Only inside the AI shift window               (except Sanad CV handoffs, decision #120)
 *   4. Per-number daily cap                          (default 80 sends/number/day)
 *   5. Per-conversation cooldown                     (no rapid-fire on one chat)
 *   6. Confidence floor                              (weak drafts stay suggestions)
 *   7. Automatic halt on repeated send failures      (the earliest ban signal we can observe)
 *
 * Any check that cannot be evaluated FAILS CLOSED — the draft stays a suggestion. A missed
 * auto-send costs one delayed reply; a wrongly-permitted one can cost someone their number.
 */

import { getDb, Timestamp } from '../whatsapp/db';
import { isAutoSendEnabledBrand } from './brands';
import type { GatewayBrand } from '../types/gateway';

export const LIMITS_COLLECTION = 'gateway_autosend_limits';
export const HEALTH_COLLECTION = 'gateway_number_health';
export const HEALTH_EVENTS_COLLECTION = 'gateway_number_health_events';

export type GatewaySendKind = 'ai' | 'campaign' | 'followup' | 'sanad_proactive' | 'sanad_reply';

export type DayDocData = Partial<Record<`${GatewaySendKind}Count`, number>> & {
  count?: number;
  lastSendAt?: number;
  lastByConversation?: Record<string, number>;
  /** Read-only compatibility with halts recorded before the stable health record. */
  haltedUntil?: { toMillis: () => number };
};

export interface HealthDocData {
  session?: string;
  consecutiveFailures?: number;
  haltedUntilMs?: number;
  haltedAtMs?: number;
  haltedByKind?: GatewaySendKind | 'manual';
  lastFailureAtMs?: number;
  lastFailureKind?: GatewaySendKind | 'manual';
  lastSuccessAtMs?: number;
}

export interface SendSlotParams {
  session: string;
  dailyCap: number;
  minGapMs: number;
  kind: GatewaySendKind;
  subCap?: number;
  conversationId?: string;
  conversationCooldownMs?: number;
  nowMs?: number;
}

export type SendSlotDecision =
  | { allowed: false; reason: string; patch: null }
  | { allowed: true; reason: 'ok'; patch: DayDocData & { session: string; lastSendAt: number; updatedAt: number } };

/** Sends allowed per gateway number per day. */
const DAILY_CAP = 80;
/** Minimum gap between two auto-sends on the SAME conversation. */
const CONVERSATION_COOLDOWN_MS = 45_000;
/** Consecutive send failures on a number before auto-send halts for that number. */
const FAILURE_HALT_THRESHOLD = 3;
/** How long a halt lasts. Successes reset the streak but never lift an active halt. */
const HALT_DURATION_MS = 6 * 60 * 60 * 1000;
/** Drafts below this confidence stay suggestions. Higher than the official channel's 0.5 on purpose. */
const MIN_CONFIDENCE = 0.7;

// Built once: a `new Intl.DateTimeFormat` per call leaks ICU memory and OOM-killed the app (Oct-2026, tz.ts).
const CAIRO_HOUR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hour12: false });
const CAIRO_WEEKDAY = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', weekday: 'short' });
const CAIRO_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Cairo local hour, using the current DST offset from Intl. */
export function cairoHour(now: Date = new Date()): number {
  try {
    const h = CAIRO_HOUR.format(now);
    const parsed = Number(h);
    return Number.isFinite(parsed) ? parsed % 24 : -1;
  } catch {
    return -1; // unknown → caller fails closed
  }
}

/** Shared AI window: [00:00, 09:00) Cairo. */
export function isInAiShiftWindow(now: Date = new Date()): boolean {
  const h = cairoHour(now);
  if (h < 0) return false; // could not determine → fail closed
  return isAiNightWindow(now.getTime());
}

/** يوم الأسبوع بتوقيت القاهرة (0=الأحد … 6=السبت)، أو -1 لو تعذّر. */
export function cairoWeekday(now: Date = new Date()): number {
  try {
    const name = CAIRO_WEEKDAY.format(now);
    const idx = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
    return idx;
  } catch {
    return -1; // مش عارفين → المنادي بيفشل مقفول
  }
}

/**
 * حجز خانة إرسال على رقم — **العدّاد اليومي مشترك بين الـAI والحملات**.
 *
 * السبب: الحظر بينزل على **الرقم**، مش على الميزة اللي بعتت. لو كل ميزة عملت
 * عدّادها الخاص، رقم عليه AI بيبعت 80 وحملة بتبعت 30 يبقى بعت 110 في اليوم
 * ومحدش واخد باله. نفس المستند، نفس الحد.
 *
 * الحجز **ذرّي وقبل الإرسال**: لو الكرون اتنده مرتين بالتوازي، واحد بس بياخد
 * الخانة والتاني بيقف. تكلفة الغلط هنا (خانة اتحجزت وفشل الإرسال) أرخص بكتير من
 * رسالتين متتاليتين من رقم شخصي.
 */
// Pure patch: counters are next values from the transaction snapshot; timestamps are milliseconds.
export function decideSendSlot(
  state: { day: DayDocData; health: HealthDocData },
  params: SendSlotParams,
  nowMs: number,
): SendSlotDecision {
  const deny = (reason: string): SendSlotDecision => ({ allowed: false, reason, patch: null });
  if (!params.session) return deny('no_session');
  try {
    const { day, health } = state;
    const { kind, conversationId, conversationCooldownMs } = params;
    const haltedUntilMs = Math.max(health.haltedUntilMs ?? 0, day.haltedUntil?.toMillis() ?? 0);
    if (haltedUntilMs > nowMs) return deny('number_halted_after_failures');

    if (kind === 'sanad_reply') {
      const replies = day.sanad_replyCount ?? 0;
      const cap = Math.min(params.dailyCap, sanadReplyLimit(params.session));
      if (replies >= cap) return deny(`sanad_reply_cap_reached_${replies}/${cap}`);
    } else {
      const count = day.count ?? 0;
      const cap = Math.min(params.dailyCap, DAILY_CAP);
      if (count >= cap) return deny(`daily_cap_reached_${count}/${cap}`);
      if (kind === 'sanad_proactive') {
        const proactive = day.sanad_proactiveCount ?? 0;
        const subCap = Math.min(params.subCap ?? 30, DAILY_CAP);
        if (proactive >= subCap) return deny(`sanad_subcap_reached_${proactive}/${subCap}`);
      }
    }

    if (params.minGapMs > 0 && day.lastSendAt !== undefined && nowMs - day.lastSendAt < params.minGapMs) {
      return deny('number_min_gap');
    }
    const lastForConversation = conversationId ? day.lastByConversation?.[conversationId] : undefined;
    if (conversationId && conversationCooldownMs !== undefined && lastForConversation !== undefined
      && nowMs - lastForConversation < conversationCooldownMs) {
      return deny('conversation_cooldown');
    }

    return {
      allowed: true,
      reason: 'ok',
      patch: {
        session: params.session,
        ...(kind === 'sanad_reply' ? {} : { count: (day.count ?? 0) + 1 }),
        [`${kind}Count`]: (day[`${kind}Count`] ?? 0) + 1,
        lastSendAt: nowMs,
        updatedAt: nowMs,
        // NESTED OBJECT, never a dotted key: set() treats dots as literal field names.
        // merge:true preserves other conversations, including IDs containing dots.
        ...(conversationId && conversationCooldownMs !== undefined
          ? { lastByConversation: { [conversationId]: nowMs } } : {}),
      },
    };
  } catch {
    return deny('limit_check_error');
  }
}

export async function claimNumberSendSlot(params: SendSlotParams): Promise<AutoSendDecision> {
  const { session } = params;
  if (!session) return { allowed: false, reason: 'no_session' };
  try {
    const nowMs = params.nowMs ?? Date.now();
    const db = getDb();
    const ref = db.collection(LIMITS_COLLECTION).doc(`${session}_${dayKey(new Date(nowMs))}`);
    const healthRef = db.collection(HEALTH_COLLECTION).doc(session);
    return await db.runTransaction(async (tx) => {
      const [day, health] = await tx.getAll(ref, healthRef);
      if (params.kind === 'campaign' || params.kind === 'followup') {
        const sessionDoc = await tx.get(db.collection('gateway_sessions').doc(session));
        if (sanadOutreachHoldUntil(sessionDoc.data(), nowMs) !== null)
          return { allowed: false, reason: 'number_halted_after_failures' };
      }
      const healthData = health.data() ?? {};
      const decision = decideSendSlot({ day: day.data() ?? {}, health: params.kind === 'ai'
        ? { ...healthData, haltedUntilMs: replyHealthUntil(healthData) } : healthData }, params, nowMs);
      if (decision.allowed) {
        tx.set(ref, { ...decision.patch, updatedAt: Timestamp.fromMillis(decision.patch.updatedAt) }, { merge: true });
      }
      return { allowed: decision.allowed, reason: decision.reason };
    });
  } catch (err) {
    console.warn('[gateway-autosend] slot claim failed — failing closed', safeErrorDetail(err));
    return { allowed: false, reason: 'limit_check_error' };
  }
}

/** مفتاح اليوم بتوقيت القاهرة — نفس اللي بيسمّي مستندات `gateway_autosend_limits`. */
export function dayKey(now: Date = new Date()): string {
  try {
    return CAIRO_DAY.format(now);
  } catch {
    return 'unknown';
  }
}

export interface AutoSendDecision {
  allowed: boolean;
  reason: string;
}

type GatewaySwitches = { ok: true } | { ok: false; reason: 'env_kill_switch' | 'brand_autosend_disabled' | 'ai_disabled' };

/** Preflight before spending a model call. The send policy re-reads settings after generation. */
export async function gatewayAutoSendSwitches(params: {
  brandId: string; runtimeBrands?: GatewayBrand[];
}, opts?: { deferAiEnabledToPolicy?: boolean }): Promise<GatewaySwitches> {
  if (process.env.GATEWAY_AUTOSEND_DISABLED === 'true') return { ok: false, reason: 'env_kill_switch' };
  // Seeds don't opt in. Use the same runtime merge as the suggestion gate.
  if (!isAutoSendEnabledBrand(params.brandId, params.runtimeBrands)) return { ok: false, reason: 'brand_autosend_disabled' };
  if (!opts?.deferAiEnabledToPolicy && (await getWhatsAppSettings().catch(() => null))?.aiEnabled !== true) {
    return { ok: false, reason: 'ai_disabled' };
  }
  return { ok: true };
}

/**
 * Decide whether this specific draft may be sent automatically.
 * `session` is the WAHA session (one per gateway number) — limits are tracked per number,
 * because a ban lands on a number, not on a brand.
 */
export async function canGatewayAutoSend(params: {
  brandId: string;
  session: string;
  conversationId: string;
  confidence: number;
  runtimeBrands?: GatewayBrand[];
  conversation?: Record<string, unknown>;
  anyHour?: boolean;
}): Promise<AutoSendDecision> {
  const { brandId, session, conversationId, confidence, runtimeBrands } = params;

  const switches = await gatewayAutoSendSwitches(params, { deferAiEnabledToPolicy: !params.anyHour });
  if (!switches.ok && switches.reason === 'env_kill_switch') return { allowed: false, reason: switches.reason };
  if (!session) return { allowed: false, reason: 'no_session' };
  if (!Number.isFinite(confidence)) return { allowed: false, reason: 'low_confidence' };
  if (confidence < MIN_CONFIDENCE) {
    return { allowed: false, reason: `low_confidence_${confidence.toFixed(2)}` };
  }
  if (!params.anyHour && !isInAiShiftWindow()) {
    return { allowed: false, reason: 'outside_ai_shift_window' };
  }

  if (!switches.ok) return { allowed: false, reason: switches.reason };

  if (!params.conversation) return { allowed: false, reason: 'conversation_required' };
  const policy = await canAiAutoReply({ conversationId, collection: 'gateway_conversations', brand: brandId,
    conversation: params.conversation, nowMs: Date.now(), runtimeBrands, anyHour: params.anyHour });
  if (!policy.allowed) return { allowed: false, reason: policy.reason || 'ai_policy' };

  // Reserve before sending. AI replies bypass number pacing because a denied draft has no retry,
  // but still advance lastSendAt so campaigns and follow-ups pace against the AI.
  return claimNumberSendSlot({
    session, dailyCap: DAILY_CAP, minGapMs: 0, kind: 'ai',
    conversationId, conversationCooldownMs: CONVERSATION_COOLDOWN_MS,
  });
}

/**
 * Confirm a send that actually went out. The slot and the daily counter were already claimed by
 * the shared claimant, so this only resets the stable failure streak. A halt only expires.
 */
export async function recordGatewayAutoSend(
  session: string, _conversationId?: string, opts?: { nowMs?: number },
): Promise<void> {
  try {
    const nowMs = opts?.nowMs ?? Date.now();
    const db = getDb();
    const ref = db.collection(HEALTH_COLLECTION).doc(session);
    await db.runTransaction(async (tx) => {
      await tx.get(ref);
      tx.set(ref, {
        session,
        consecutiveFailures: 0,
        lastSuccessAtMs: nowMs,
        updatedAt: Timestamp.fromMillis(nowMs),
      }, { merge: true });
    });
  } catch (err) {
    console.warn('[gateway-autosend] failed to record send', safeErrorDetail(err));
  }
}

/**
 * Record a failed auto-send. Repeated failures on one number are the earliest ban signal we can
 * see from here (WAHA starts refusing sends before the account is visibly gone), so after
 * FAILURE_HALT_THRESHOLD in a row we stop auto-sending on that number and let a human look.
 */
export async function recordGatewayAutoSendFailure(
  session: string, kind: GatewaySendKind | 'manual' = 'manual', opts?: { nowMs?: number },
): Promise<void> {
  try {
    const nowMs = opts?.nowMs ?? Date.now();
    const db = getDb();
    const ref = db.collection(HEALTH_COLLECTION).doc(session);
    const eventRef = db.collection(HEALTH_EVENTS_COLLECTION).doc();
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const health: HealthDocData = snap.data() ?? {};
      const failures = (health.consecutiveFailures ?? 0) + 1;
      const startsHalt = failures >= FAILURE_HALT_THRESHOLD && (health.haltedUntilMs ?? 0) <= nowMs;
      const haltedUntilMs = startsHalt ? nowMs + HALT_DURATION_MS : health.haltedUntilMs ?? null;
      tx.set(ref, {
        session,
        consecutiveFailures: failures,
        lastFailureAtMs: nowMs,
        lastFailureKind: kind,
        ...(startsHalt ? { haltedUntilMs, haltedAtMs: nowMs, haltedByKind: kind } : {}),
        updatedAt: Timestamp.fromMillis(nowMs),
      }, { merge: true });
      tx.set(eventRef, {
        session, type: startsHalt ? 'halt' : 'failure', kind,
        consecutiveFailures: failures, haltedUntilMs, atMs: nowMs,
      });
      return { startsHalt, failures };
    });
    if (result.startsHalt) {
      console.error(
        `[gateway-autosend] HALTED session ${session} after ${result.failures} consecutive failures — possible ban signal`,
      );
    }
  } catch (err) {
    console.warn('[gateway-autosend] failed to record failure', safeErrorDetail(err));
  }
}
