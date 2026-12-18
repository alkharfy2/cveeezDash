// Server-only. The single answer to «may the AI hold / take over a conversation right now?»
//
// ── قرار المالك (8 أكتوبر 2026 — DASHBOARD_V2_PLAN.md ق8 + ج6) ─────────────────
// الـAI بيشتغل لوحده من 12 بالليل لـ 9 الصبح بس، وحتى في الوقت ده **مايستلمش** طول ما
// فيه مودريتور نشط. بالنهار — أو في أي وقت فيه حد شغّال — المحادثة بتفضل مع بني آدم.
//
// قبل كده كل مسار كان بيقرر لوحده (التوزيع، التصعيد، إرسال البوابة 16:00–08:00...) فكانوا
// بيختلفوا. المرحلة 0 بتستخدم الملف ده في كرونات التصعيد والإرجاع، والمرحلة 5 هتعدّي عليه
// كل إرسال أوتوماتيك للعملاء — فالقرار يتكتب هنا بس، مش في اللي بينادي.

import { getOnShiftModeratorSet } from '../shift-service';
import { getDb } from './db';
import { businessHour } from '../tz';
import { canAccessBrand } from './brand-access';
import { isLiveOnline, OFFLINE_THRESHOLD_MS } from '../moderator-presence-utils';
import type { OfficialLineId } from './official-line';

/** نافذة الـAI بتوقيت القاهرة: [startHour, endHour). */
export const AI_WINDOW = { startHour: 0, endHour: 9 } as const;

/** الخطوط اللي الـAI بتاعها ينفع **يمتلك** محادثة. برومبت ماستر الرسمي اقتراحات بس. */
const AI_OWNING_LINES: ReadonlySet<OfficialLineId> = new Set<OfficialLineId>(['cveeez']);

/** الأدوار اللي وجودها نشطة بيمنع الـAI (نفس اللي النبضة بتتابعها). */
const HUMAN_ROLES: ReadonlySet<string> = new Set(['moderator', 'team_leader', 'moderator_manager']);

export function isAiNightWindow(nowMs: number = Date.now()): boolean {
  const h = businessHour(nowMs);
  return h >= AI_WINDOW.startHour && h < AI_WINDOW.endHour;
}

export type AiTakeoverReason =
  | 'night_no_human'
  | 'line_suggestion_only'
  | 'ai_disabled'
  | 'outside_ai_window'
  | 'human_active';

export interface AiTakeoverDecision {
  ok: boolean;
  reason: AiTakeoverReason;
}

/** القرار نفسه — دالة نقية عشان الاختبارات تثبّت قرار المالك. */
export function decideAiTakeover(input: {
  lineId: OfficialLineId;
  nowMs: number;
  aiEnabled: boolean;
  humanActive: boolean;
  anyHour?: boolean;
}): AiTakeoverDecision {
  if (!AI_OWNING_LINES.has(input.lineId)) return { ok: false, reason: 'line_suggestion_only' };
  if (!input.aiEnabled) return { ok: false, reason: 'ai_disabled' };
  if (!input.anyHour && !isAiNightWindow(input.nowMs)) return { ok: false, reason: 'outside_ai_window' };
  if (input.humanActive) return { ok: false, reason: 'human_active' };
  return { ok: true, reason: 'night_no_human' };
}

// كاش دقيقة لكل براند: الكرون بيسأل لكل محادثة في اللفّة، والإجابة مابتتغيّرش في ثواني.
const HUMAN_CACHE_TTL_MS = 60_000;
const humanCache = new Map<string, { at: number; active: boolean }>();

/**
 * فيه بني آدم نشط دلوقتي يقدر يرد على البراند ده؟
 * نشط = نبضة طازة والتاب ظاهر (`isLiveOnline`) + الحساب شغّال + الدور بيرد + مسموح له بالبراند.
 * التكلفة: استعلام واحد على النبضات الطازة + قراءة مستندات أصحابها بس (عادةً أقل من 10).
 */
export async function hasActiveHuman(brand: string, nowMs: number = Date.now(), opts?: { fresh?: boolean }): Promise<boolean> {
  const hit = !opts?.fresh && humanCache.get(brand);
  if (hit && nowMs >= hit.at && nowMs - hit.at < HUMAN_CACHE_TTL_MS) return hit.active;

  const db = getDb();
  const { Timestamp } = await import('firebase-admin/firestore');
  const fresh = await db.collection('moderator_presence')
    .where('lastHeartbeatAt', '>', Timestamp.fromMillis(nowMs - OFFLINE_THRESHOLD_MS))
    .get();
  const liveUids = fresh.docs
    .filter((d) => isLiveOnline(d.data(), nowMs))
    .map((d) => d.id);

  const roster = await getOnShiftModeratorSet(new Date(nowMs));
  let active = false;
  if (liveUids.length > 0) {
    const users = await db.getAll(...liveUids.map((uid) => db.collection('users').doc(uid)));
    active = users.some((u) => {
      const data = u.data();
      if (!data || data.isActive === false) return false;
      if (!HUMAN_ROLES.has(String(data.role || ''))) return false;
      if (data.role === 'moderator' && !roster.uids.has(u.id)) return false;
      return canAccessBrand({ role: data.role, allowedBrands: data.allowedBrands }, brand);
    });
  }
  humanCache.set(brand, { at: nowMs, active });
  return active;
}

/** هل ينفع الـAI يستلم محادثة على الخط ده دلوقتي؟ */
export async function canAiTakeOver(lineId: OfficialLineId, nowMs: number = Date.now(), brand: string = lineId,
  opts?: { anyHour?: boolean }): Promise<AiTakeoverDecision> {
  // الخط اللي مالوش AI مالك أو برا النافذة: مفيش داعي نقرا أي حاجة.
  const anyHour = opts?.anyHour === true;
  const cheap = decideAiTakeover({ lineId, nowMs, aiEnabled: true, humanActive: false, anyHour });
  if (!cheap.ok) return cheap;

  const { getWhatsAppSettings } = await import('./settings');
  const settings = await getWhatsAppSettings().catch(() => null);
  const aiEnabled = settings?.aiEnabled === true;
  // A moderator may have come online while the Sanad draft was being generated.
  const humanActive = aiEnabled ? await hasActiveHuman(brand, nowMs, { fresh: anyHour }) : false;
  return decideAiTakeover({ lineId, nowMs, aiEnabled, humanActive, anyHour });
}

export function invalidateHumanCache() { humanCache.clear(); }
