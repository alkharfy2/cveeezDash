import { canAiAutoReply } from '../whatsapp/ai-policy-gate';
import { isAiNightWindow } from '../whatsapp/ai-policy';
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
 *   3. Only inside the AI shift window               (16:00–08:00 Cairo — humans own the day)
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

/** Sends allowed per gateway number per day. */
const DAILY_CAP = 80;
/** Minimum gap between two auto-sends on the SAME conversation. */
const CONVERSATION_COOLDOWN_MS = 45_000;
/** Consecutive send failures on a number before auto-send halts for that number. */
const FAILURE_HALT_THRESHOLD = 3;
/** How long a halt lasts. Cleared early by a successful manual send. */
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
export async function claimNumberSendSlot(params: {
  session: string;
  /** السقف اليومي المطلوب — بياخد الأصغر بينه وبين سقف الـAI. */
  dailyCap: number;
  /** أقل فجوة بين إرسالين على نفس الرقم (ملي ثانية). */
  minGapMs: number;
  /** بيتسجّل في العدّاد الفرعي عشان التقارير تفرق بين مصدر ومصدر. */
  kind: 'ai' | 'campaign' | 'followup';
}): Promise<AutoSendDecision> {
  const { session, dailyCap, minGapMs, kind } = params;
  if (!session) return { allowed: false, reason: 'no_session' };
  try {
    const db = getDb();
    const ref = db.collection(LIMITS_COLLECTION).doc(`${session}_${dayKey()}`);
    const { FieldValue } = await import('firebase-admin/firestore');

    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data() || {};

      const haltedUntil = (data.haltedUntil as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
      if (haltedUntil > Date.now()) return { allowed: false, reason: 'number_halted_after_failures' };

      const count = (data.count as number) || 0;
      const cap = Math.min(dailyCap, DAILY_CAP);
      if (count >= cap) return { allowed: false, reason: `daily_cap_reached_${count}/${cap}` };

      const lastAny = (data.lastSendAt as number) || 0;
      if (lastAny && Date.now() - lastAny < minGapMs) {
        return { allowed: false, reason: 'number_min_gap' };
      }

      tx.set(ref, {
        session,
        count: FieldValue.increment(1),
        [`${kind}Count`]: FieldValue.increment(1),
        lastSendAt: Date.now(),
        updatedAt: Timestamp.now(),
      }, { merge: true });

      return { allowed: true, reason: 'ok' };
    });
  } catch (err) {
    console.warn('[gateway-autosend] slot claim failed — failing closed', err);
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
}): Promise<AutoSendDecision> {
  const { brandId, session, conversationId, confidence, runtimeBrands } = params;

  if (process.env.GATEWAY_AUTOSEND_DISABLED === 'true') {
    return { allowed: false, reason: 'env_kill_switch' };
  }
  if (!session) return { allowed: false, reason: 'no_session' };
  if (confidence < MIN_CONFIDENCE) {
    return { allowed: false, reason: `low_confidence_${confidence.toFixed(2)}` };
  }
  if (!isInAiShiftWindow()) {
    return { allowed: false, reason: 'outside_ai_shift_window' };
  }

  // Brand must explicitly opt in. Resolved through the SAME seed-merge the AI gate uses —
  // `gateway_brands` is empty in production and every brand comes from the code seeds, so a
  // raw lookup in `runtimeBrands` would never match and auto-send could never fire at all.
  // Seeds carry no `autoSendEnabled`, so this stays off until someone creates the brand doc.
  if (!isAutoSendEnabledBrand(brandId, runtimeBrands)) {
    return { allowed: false, reason: 'brand_autosend_disabled' };
  }

  if (!params.conversation) return { allowed: false, reason: 'conversation_required' };
  const policy = await canAiAutoReply({ conversationId, collection: 'gateway_conversations', brand: brandId, conversation: params.conversation, nowMs: Date.now(), runtimeBrands });
  if (!policy.allowed) return { allowed: false, reason: policy.reason || 'ai_policy' };

  // ATOMIC CLAIM. The limits are checked AND the slot is reserved inside one transaction, and the
  // reservation happens BEFORE the message is sent — not after.
  //
  // The read-then-send-then-write version had a genuine double-send window: WAHA retries the
  // webhook, and two `after()` runs could both read an empty cooldown, both pass, and both call
  // sendWahaText. The customer gets the message twice and a moderator's PERSONAL number emits two
  // rapid sends — the exact behaviour that gets a number banned. Claiming first means the loser of
  // the race sees its own cooldown entry and stands down.
  //
  // Cost of claiming early: if the send then fails, the slot stays consumed for the cooldown
  // window. That is the right direction to be wrong on an unofficial transport.
  try {
    const db = getDb();
    const ref = db.collection(LIMITS_COLLECTION).doc(`${session}_${dayKey()}`);
    const { FieldValue } = await import('firebase-admin/firestore');

    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data() || {};

      const haltedUntil = (data.haltedUntil as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
      if (haltedUntil > Date.now()) {
        return { allowed: false, reason: 'number_halted_after_failures' };
      }

      const count = (data.count as number) || 0;
      if (count >= DAILY_CAP) {
        return { allowed: false, reason: `daily_cap_reached_${count}` };
      }

      const lastForConv = (data.lastByConversation as Record<string, number> | undefined)?.[conversationId] ?? 0;
      if (lastForConv && Date.now() - lastForConv < CONVERSATION_COOLDOWN_MS) {
        return { allowed: false, reason: 'conversation_cooldown' };
      }

      tx.set(ref, {
        session,
        count: FieldValue.increment(1),
        // NESTED OBJECT, not a dotted key. set() treats "a.b" as a LITERAL field name containing a
        // dot (only update() reads dots as a path), so the dotted form wrote a field that
        // `data.lastByConversation?.[id]` could never read back. It also keeps working when a WAHA
        // session name itself contains a dot, since a map KEY is not a field path.
        lastByConversation: { [conversationId]: Date.now() },
        updatedAt: Timestamp.now(),
      }, { merge: true });

      return { allowed: true, reason: 'ok' };
    });
  } catch (err) {
    console.warn('[gateway-autosend] limit check failed — failing closed', err);
    return { allowed: false, reason: 'limit_check_error' };
  }
}

/**
 * Confirm a send that actually went out. The slot and the daily counter were already claimed by
 * canGatewayAutoSend's transaction, so this only clears the failure streak.
 */
export async function recordGatewayAutoSend(session: string, _conversationId: string): Promise<void> {
  try {
    const db = getDb();
    const ref = db.collection(LIMITS_COLLECTION).doc(`${session}_${dayKey()}`);
    await ref.set({
      session,
      consecutiveFailures: 0,
      updatedAt: Timestamp.now(),
    }, { merge: true });
  } catch (err) {
    console.warn('[gateway-autosend] failed to record send', err);
  }
}

/**
 * Record a failed auto-send. Repeated failures on one number are the earliest ban signal we can
 * see from here (WAHA starts refusing sends before the account is visibly gone), so after
 * FAILURE_HALT_THRESHOLD in a row we stop auto-sending on that number and let a human look.
 */
export async function recordGatewayAutoSendFailure(session: string): Promise<void> {
  try {
    const db = getDb();
    const ref = db.collection(LIMITS_COLLECTION).doc(`${session}_${dayKey()}`);
    const { FieldValue } = await import('firebase-admin/firestore');
    await ref.set({
      session,
      consecutiveFailures: FieldValue.increment(1),
      updatedAt: Timestamp.now(),
    }, { merge: true });

    const snap = await ref.get();
    const failures = (snap.data()?.consecutiveFailures as number) || 0;
    if (failures >= FAILURE_HALT_THRESHOLD) {
      await ref.set({
        haltedUntil: Timestamp.fromMillis(Date.now() + HALT_DURATION_MS),
      }, { merge: true });
      console.error(
        `[gateway-autosend] HALTED session ${session} after ${failures} consecutive failures — possible ban signal`,
      );
    }
  } catch (err) {
    console.warn('[gateway-autosend] failed to record failure', err);
  }
}
