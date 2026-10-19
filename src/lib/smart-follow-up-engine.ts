import { conversationAiPermission, proactiveAiPermission } from './whatsapp/ai-policy-gate';
/**
 * Smart Follow-Up Engine
 *
 * Automatically sends personalized follow-up messages to clients who stop responding,
 * based on their conversation stage, sentiment, lead score, and profile.
 *
 * This is DISTINCT from the existing auto follow-up system in `pipeline.ts`, which sends
 * static admin-configured messages to leads and stale conversations. This engine uses
 * AI-detected conversation stages (`funnelStages`), client profile, sentiment, and lead
 * score to craft stage-aware, personalized follow-ups.
 *
 * Follow-up windows:
 *   closing    → 2 hours (hot lead, close now!)
 *   objection  → 6 hours (address concerns before they walk away)
 *   pricing    → 12 hours (re-ignite pricing discussion)
 *   discovery  → 24 hours (help them decide)
 *   post_sale  → 72 hours (check in after delivery)
 */

import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import type { FollowUpSegment } from '@/lib/follow-up-ai';
import { getSmartFollowUpSettings, DEFAULT_SMART_FOLLOW_UP_SETTINGS, type SmartFollowUpSettings } from '@/lib/whatsapp/settings';
import { officialSendAddress, type OfficialAddressable } from '@/lib/whatsapp/identity';

// ══════════════════════════════════════════════════════════════════
// Types
// ══════════════════════════════════════════════════════════════════

export type SmartFollowUpStage = 'closing' | 'objection' | 'pricing' | 'discovery' | 'post_sale';

/**
 * Each stage can now fire a SEQUENCE of follow-ups (T1, T2, T3) instead of just one.
 *
 *   T1 = `reminder`     — quick gentle nudge
 *   T2 = `value_sample` — share a sample / value prop / real testimonial
 *   T3 = `final_offer`  — last-chance soft urgency or recovery question
 */
export type FollowUpTactic = 'reminder' | 'value_sample' | 'final_offer';

export interface SmartFollowUpWindow {
  stage: SmartFollowUpStage;
  inactivityHours: number;
  maxFollowUpsPerStage: number;
}

export interface SmartFollowUpEntry {
  stage: SmartFollowUpStage;
  /** Optional for backwards compatibility with rows written before sequencing was added. */
  tactic?: FollowUpTactic;
  sentAt: Timestamp;
  messagePreview: string;
}

/**
 * REPEAT GUARD — persistent memory of what we already said to this lead.
 *
 * `smartFollowUpHistory` is deliberately CLEARED on every client reply (messages.ts) so a
 * re-engaged lead starts a fresh sequence. The side effect shipped to a real customer: she
 * answered "صباح الخير" every morning, which wiped the history each time, so the engine
 * re-qualified her as a fresh discovery lead and sent the byte-identical pitch on five
 * separate days until she stopped answering. This field is NOT cleared on reply, so the
 * engine can still remember what it has already sent.
 */
const RECENT_TEXT_MEMORY = 6;
const RECENT_TEXT_TTL_DAYS = 21;

/**
 * Stored as an ARRAY OF STRINGS appended with arrayUnion, not as a rewritten array of objects.
 *
 * The rewrite version had a lost-update race: two overlapping cron runs both read the same
 * `followUpRecentTexts`, both appended, and the second write clobbered the first — so the guard
 * forgot a send that had actually gone out, and the duplicate it exists to stop went out anyway.
 * arrayUnion appends atomically, so concurrent runs cannot erase each other's entries.
 * Each entry is "<dayNumber>|<fingerprint>" so it can still expire without needing a nested map.
 */
const todayNumber = (): number => Math.floor(Date.now() / 86_400_000);

export function packRecentText(fingerprint: string): string {
  return `${todayNumber()}|${fingerprint}`;
}

/** Fingerprints still inside the TTL. Malformed/legacy entries are ignored, never throw. */
export function liveRecentFingerprints(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(raw)) return out;
  const cutoff = todayNumber() - RECENT_TEXT_TTL_DAYS;
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const i = entry.indexOf('|');
    if (i < 0) continue;
    const day = Number(entry.slice(0, i));
    if (Number.isFinite(day) && day >= cutoff) out.add(entry.slice(i + 1));
  }
  return out;
}

/** Normalize a follow-up so trivial differences (name, spacing, digits) don't defeat the guard. */
export function followUpFingerprint(message: string): string {
  return message
    .replace(/[ً-ٰٟ]/g, '')       // Arabic diacritics
    // Orthographic variants must fold too, or the SAME template regenerated with a different
    // alef/ta-marbuta spelling fingerprints differently and the duplicate sails straight through.
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[0-9٠-٩۰-۹]/g, '#') // any digit form → placeholder
    .replace(/[^\p{L}#]+/gu, ' ')                 // punctuation/emoji/whitespace → space
    .trim()
    .split(' ')
    .slice(0, 12)                                 // first 12 words is plenty to identify a template
    .join(' ');
}

export interface SmartFollowUpResult {
  scanned: number;
  sent: number;
  skipped: number;
  errors: number;
  /**
   * Set when the engine returned EARLY without scanning any conversation, so a run that does
   * nothing isn't mistaken for "no eligible leads". 'quiet_hours' = inside the Cairo quiet
   * window; 'disabled' = master toggle off; 'not_initialized' = no Firebase app.
   */
  shortCircuit?: 'quiet_hours' | 'disabled' | 'not_initialized' | null;
  /** Cumulative count of leads dropped because the 24h service window was closed
   *  (or within the SAFETY_BUFFER_MS margin). In-memory only during the run;
   *  flushed once to whatsapp_stats/follow_up in recordLastRun. */
  windowClosedDropped: number;
  details: Array<{
    conversationId: string;
    action: 'sent' | 'skipped' | 'error';
    reason?: string;
  }>;
}

export interface ProcessFollowUpOptions {
  /**
   * Diagnostic mode: scan + classify exactly like a real run but DON'T send anything and
   * DON'T write to Firestore, and IGNORE quiet hours. Lets you see the true skip-reason
   * funnel at any time (even 3am) without touching clients. Counts what WOULD be sent.
   */
  dryRun?: boolean;
  /** Bypass the quiet-hours gate only (implied by dryRun). */
  ignoreQuietHours?: boolean;
}

// ══════════════════════════════════════════════════════════════════
// Configuration
// ══════════════════════════════════════════════════════════════════

export const FOLLOW_UP_WINDOWS: SmartFollowUpWindow[] = [
  { stage: 'closing', inactivityHours: 2, maxFollowUpsPerStage: 3 },
  { stage: 'objection', inactivityHours: 6, maxFollowUpsPerStage: 3 },
  { stage: 'pricing', inactivityHours: 6, maxFollowUpsPerStage: 3 },
  // discovery lowered 18h→10h so it fires with a WIDE slot before the 24h free window
  // closes (zero-template policy: a follow-up after the window closes is skipped). The old
  // 18h gave only a 6h slot (18→24h) — most of it landed in quiet hours and missed.
  { stage: 'discovery', inactivityHours: 10, maxFollowUpsPerStage: 1 },
  // post_sale lowered 72h→20h so a day-after check-in can fire while the window is still
  // open. 72h is impossible in-window (the 24h reply window closes long before then).
  { stage: 'post_sale', inactivityHours: 20, maxFollowUpsPerStage: 1 },
];

/**
 * Multi-touchpoint sequences for high-leverage stages.
 * Each touchpoint waits `delayHoursFromPrev` hours after the previous one.
 *
 * Stages not listed here fall back to a single touchpoint (legacy behavior).
 */
// IMPORTANT: every cumulative touch MUST land inside the 24h free-reply window, otherwise the
// zero-template in-window gate skips it forever. The old sequences put T2/T3 at 24h–168h (1–7
// days) which could NEVER fire in-window — only T1 ever sent. These are compressed so all three
// touches complete within ~21h, leaving a ~3h buffer before the window closes.
export const SEQUENCE_TOUCHES: Partial<Record<SmartFollowUpStage, Array<{
  tactic: FollowUpTactic;
  delayHoursFromPrev: number;
}>>> = {
  closing: [
    { tactic: 'reminder', delayHoursFromPrev: 2 },        // T1 ≈ 2h after last message
    { tactic: 'value_sample', delayHoursFromPrev: 6 },     // T2 ≈ 8h total
    { tactic: 'final_offer', delayHoursFromPrev: 10 },     // T3 ≈ 18h total
  ],
  pricing: [
    { tactic: 'value_sample', delayHoursFromPrev: 6 },     // T1 ≈ 6h with sample CV
    { tactic: 'reminder', delayHoursFromPrev: 7 },         // T2 ≈ 13h total
    { tactic: 'final_offer', delayHoursFromPrev: 8 },      // T3 ≈ 21h total
  ],
  objection: [
    { tactic: 'value_sample', delayHoursFromPrev: 6 },     // T1 ≈ 6h, share testimonial
    { tactic: 'reminder', delayHoursFromPrev: 7 },         // T2 ≈ 13h total
    { tactic: 'final_offer', delayHoursFromPrev: 8 },      // T3 ≈ 21h total
  ],
};

export const MAX_PRE_SALE_FOLLOW_UPS = 6;  // bumped to allow sequencing across stages
export const MAX_POST_SALE_FOLLOW_UPS = 1;
export const HISTORY_MAX_AGE_DAYS = 30;

/**
 * Max real sends per cron run. Each send now does a live Gemini call (~0.6-1s) + WhatsApp send
 * + Firestore writes, and the route's maxDuration is 60s — so an unbounded batch (e.g. a 100+
 * backlog) would time out mid-run. Capping smooths delivery across the hourly runs (the rest are
 * picked up next hour) and avoids a giant one-shot burst. dryRun ignores this (counts everything).
 */
export const MAX_SENDS_PER_RUN = 12;

/**
 * Wall-clock budget for the send loop. The route's maxDuration is 60s and each send is a
 * sequential Gemini call + WhatsApp API call + Firestore writes (~1.2-1.8s). Before the query
 * fix the cap was unreachable, so it was never really exercised; now that the engine actually
 * finds in-window leads it MUST stop on its own, or the function is killed mid-loop and
 * recordLastRun never runs — losing the run record and leaving a half-written send to be
 * repeated next hour.
 */
export const RUN_TIME_BUDGET_MS = 45_000;

/**
 * Cost guard: only READ conversations whose last activity is within this many days. Anything
 * older CANNOT be in-window (max free window = 72h CTWA FEP; service window = 24h), so reading
 * it is pure wasted Firestore cost — it would always be skipped as `window_closed`. 4 days = the
 * 72h ceiling + a 24h safety buffer, so we never drop a followable lead. Lower it to save more
 * reads, raise it to be more conservative.
 */
export const READ_LOOKBACK_DAYS = 4;

/**
 * Safety buffer subtracted from the 24h service-window expiry before the pre-send
 * guard. Stops sending at ~22h so the Gemini call (~0.6-1s) + WhatsApp send + Meta
 * processing all land safely inside Meta's 24h window instead of at its edge.
 */
export const SAFETY_BUFFER_MS = 2 * 60 * 60 * 1000;

const SKIP_TAGS = ['completed', 'bad_client', 'lost', 'spam'];

// ══════════════════════════════════════════════════════════════════
// Stage Detection
// ══════════════════════════════════════════════════════════════════

/**
 * Map funnel tracker stages to smart follow-up stages.
 * FunnelStages use: first_message, discovery, pricing_inquiry, objection, commitment, purchased
 * SmartFollowUpStage uses: closing, objection, pricing, discovery, post_sale
 */
export function inferSmartStage(funnelStages: Record<string, unknown>): SmartFollowUpStage | null {
  const stages = Object.keys(funnelStages);

  if (stages.includes('purchased')) return 'post_sale';
  if (stages.includes('commitment')) return 'closing';
  if (stages.includes('objection')) return 'objection';
  if (stages.includes('pricing_inquiry')) return 'pricing';
  if (stages.includes('discovery')) return 'discovery';
  if (stages.includes('first_message')) return 'discovery';

  return null;
}

/**
 * Fallback: infer stage from the latest AI intent.
 */
export function inferStageFromIntent(intent: string): SmartFollowUpStage | null {
  const map: Record<string, SmartFollowUpStage> = {
    pricing: 'pricing',
    service_request: 'discovery',
    inquiry: 'discovery',
    complaint: 'objection',
    follow_up: 'discovery',
    greeting: 'discovery',
  };
  return map[intent] || null;
}

/**
 * Fallback: infer stage from recent messages using keyword matching.
 */
export function inferStageFromMessages(recentText: string): SmartFollowUpStage | null {
  const t = recentText.toLowerCase();
  if (/هبدأ|هدفع|عاوز اشترك|عاوز ابدأ|تمام عاوز|ابعتلي/.test(t)) return 'closing';
  if (/غالي|مكلف|هفكر|خصم|مش متأكد|مش رخيص/.test(t)) return 'objection';
  if (/سعر|تكلفة|كام|بكام|الأسعار|عروض/.test(t)) return 'pricing';
  if (/شكراً|تمام|ممتاز|واصل|استلمت|شغل حلو/.test(t)) return 'post_sale';
  if (/محتاج|عايز|عاوز|سيرة|cv|لينكدإن|بورتفوليو/.test(t)) return 'discovery';
  return null;
}

// ══════════════════════════════════════════════════════════════════
// Personalized Message Templates
// ══════════════════════════════════════════════════════════════════

export interface MessageContext {
  clientName: string;
  stage: SmartFollowUpStage;
  profile: string;
  industry: string;
  sentiment: string;
  leadLevel: string;
  /** Touchpoint number within the stage (1, 2, 3). Defaults to 1 for legacy callers. */
  touchpoint?: number;
  /** Tactic to apply (reminder/value_sample/final_offer). */
  tactic?: FollowUpTactic;
}

/**
 * Generate a personalized follow-up message based on stage, profile, sentiment, lead score,
 * and the active sequencing touchpoint.
 *
 * Rule-based (not AI-generated) to keep cron costs near zero — the moderator sees the actual
 * message in the chat panel and can edit if needed.
 */
export function generateFollowUpMessage(ctx: MessageContext): string {
  const tactic = ctx.tactic || 'reminder';

  // Sequencing tactics override the legacy stage-based templates for the high-leverage stages
  const sequencedMessage = getSequencedMessage(ctx, tactic);
  if (sequencedMessage) {
    return personalizeRawMessage(sequencedMessage, ctx);
  }

  const templates = getTemplatesForStage(ctx.stage, ctx.profile, ctx.industry);
  const personalized = personalizeTemplates(templates, ctx);

  if (ctx.leadLevel === 'on_fire' || ctx.leadLevel === 'hot') {
    return personalized.urgent || personalized.default;
  }
  if (ctx.sentiment === 'frustrated' || ctx.sentiment === 'hesitant') {
    return personalized.reassurance || personalized.default;
  }
  return personalized.default;
}

/**
 * Build a tactic-aware sequenced follow-up. Returns null when no specific
 * sequencing is configured for the stage/tactic — caller falls back to legacy templates.
 *
 * Tactic content guide (Egyptian market focus):
 *  - reminder      → short, low pressure, anchor on next step
 *  - value_sample  → reciprocity hit (sample CV / testimonial / industry tip)
 *  - final_offer   → last touch before mark-as-lost; include risk reversal + soft urgency
 */
function getSequencedMessage(ctx: MessageContext, tactic: FollowUpTactic): string | null {
  const isPricing = ctx.stage === 'pricing';
  const isObjection = ctx.stage === 'objection';
  const isClosing = ctx.stage === 'closing';

  if (!isPricing && !isObjection && !isClosing) return null;

  if (tactic === 'value_sample') {
    // NEVER promise media this engine cannot deliver, and NEVER pad a missing field.
    // Both bugs shipped to real customers: `ctx.industry || 'مجالك'` rendered the literal
    // "من نفس مجالك (مجالك)", and "أبعتلك النموذج دلوقتي؟" offered a sample the follow-up
    // path had no code to send. The sample is attached by the caller via attachSampleForFollowUp()
    // when one actually resolves; the copy below stays true whether or not it did.
    if (isPricing) {
      const field = ctx.industry ? ` في ${ctx.industry}` : '';
      return `{name}، لو حابب تشوف شكل الشغل${field} قبل ما تقرر، قولي وأبعتلك نموذج 📎\nATS CV + Cover Letter بـ250ج، وتعديل مجاني بعد التسليم.`;
    }
    if (isObjection) {
      // No invented testimonials — social proof is disabled by owner decision (Jun 2026).
      return `{name}، مفيش أي ضغط. لو فيه حاجة محددة مخلياك متردد قولي عليها وأشوف أقدر أساعد إزاي 🤝\nوفيه تعديل مجاني لحد ما ترضى عن الشغل.`;
    }
    if (isClosing) {
      return `{name}، احنا جاهزين نبدأ معاك في أي وقت. تحب أبعتلك خطوات الدفع؟`;
    }
  }

  if (tactic === 'final_offer') {
    if (isPricing) {
      return `{name}، آخر تواصل مني — لو لسه مهتم بالـ CV قولي وأظبطك. ولو لقيت اختيار تاني، اتمنالك التوفيق فعلاً 🤝`;
    }
    if (isObjection) {
      return `{name}، آخر رسالة مني. لو فيه أي قلق محدد منعك تكمّل، قولي عليه وهحاول أحلّه. لو القرار اتاخد فعلاً، شكراً لوقتك واتمنالك كل التوفيق 🙏`;
    }
    if (isClosing) {
      // Removed the fabricated scarcity ("محجوزة ٢٤ ساعة وبعد كده هيتفتح المكان لعميل تاني") —
      // there is no such reservation mechanism, so it was a lie the client could catch.
      return `{name}، فهمت إنك مشغول. أنا موجود في أي وقت تجهز — رد بكلمة واحدة وأكمّل معاك ✅`;
    }
  }

  // tactic === 'reminder' — short nudge anchored on next step
  if (tactic === 'reminder') {
    if (isClosing) {
      return `{name}، ابدأ معانا أوّل ما تجهز — رد بـ "نبدأ" وهنبعتلك خطوات الدفع فوراً 🚀`;
    }
    if (isPricing) {
      return `{name}، لسه عايز نتكلم عن الأسعار؟ ابعت "آه" وأبعتلك التفاصيل 💰`;
    }
    if (isObjection) {
      // "مضمون ١٠٠٪ بضمان استرداد" is a guarantee claim the hallucination guard bans elsewhere.
      return `{name}، مفيش ضغط — بس لو فيه أي سؤال خلاك متردد، خليني أساعدك دلوقتي. وفيه تعديل مجاني لحد ما ترضى 💪`;
    }
  }

  return null;
}

/**
 * Return a first name SAFE to greet with, or '' when the stored name is really a username/handle
 * (e.g. "abdallahnasr", "zakim3775") — greeting "يا abdallahnasr" looks robotic. Heuristics:
 *  - has a digit / underscore / dot  → handle
 *  - a long all-lowercase latin run  → concatenated handle (no real first name is "abdallahnasr")
 * Real names (Arabic, or capitalized latin like "Mohamed") pass through (first token only).
 */
export function firstNameForGreeting(name?: string): string {
  const first = (name || '').trim().split(/\s+/)[0] || '';
  if (!first) return '';
  if (/[0-9_.]/.test(first)) return '';
  if (/^[a-z]{10,}$/.test(first)) return '';
  return first;
}

function personalizeRawMessage(template: string, ctx: MessageContext): string {
  const name = firstNameForGreeting(ctx.clientName);
  return template.replace(/{name}/g, name || 'هلا').trim();
}

interface StageTemplates {
  default: string;
  urgent?: string;
  reassurance?: string;
}

function getTemplatesForStage(stage: SmartFollowUpStage, profile?: string, industry?: string): StageTemplates {
  switch (stage) {
    case 'closing':
      return {
        default: `{name}، جاهزين نبدأ سيرتك الذاتية دلوقتي — رد بكلمة "نبدأ" وأبعتلك خطوات الدفع والتفاصيل فوراً 🚀`,
        urgent: `{name}، فيه مكان محجوز ليك — تبدأ النهارده ولا بكرة؟ 🔥`,
        reassurance: `{name}، أي سؤال عندك أنا هنا — مش هتلتزم بحاجة غير ما تكون متأكد ١٠٠٪ 🛡️`,
      };
    case 'objection':
      return {
        default: `{name}، فاهم قلقك تمام. خليني أوضحلك حاجة بسيطة — ${objectionHook(profile || '')}`,
        urgent: `{name}، في عرض محدود النهارده — خصم لحد ٢٠٪ لو بدأت دلوقتي ✨`,
        // No blanket "استرداد كامل": the real policy refunds before work starts, not on
        // post-delivery dissatisfaction (policy-templates.ts DELIVERY_POLICY_MESSAGE).
        reassurance: `{name}، مش لازم تلتزم دلوقتي — بس خليني اوضحلك إيه اللي بيفرقنا: تعديلات مجانية بعد التسليم لحد ما ترضى 💯`,
      };
    case 'pricing':
      return {
        default: `{name}، لما سألت عن السعر كنت محتاج أوضحلك حاجة — الأسعار تبدأ من ٢٠٠ جنيه بس وفي ضمان تعديل مجاني 💰`,
        urgent: `{name}، عرض النهارده: ATS CV بـ ٢٥٠ جنيه بس! خلينا نبدأ 💪`,
        reassurance: `{name}، تعديلات مجانية بعد التسليم لحد ما ترضى، ولو غيّرت رأيك قبل ما نبدأ فلوسك ترجعلك. إيه رأيك نشوف الأسعار؟ 🛡️`,
      };
    case 'discovery':
      return {
        default: `{name}، نقدر نظبطلك CV متوافق مع أنظمة الـ ATS يبدأ من ٢٥٠ج + Cover Letter مجاني. بتشتغل في أي مجال عشان أبعتلك نموذج مناسب؟ 👋`,
        urgent: `{name}، كل يوم بيعدّي = فرصة شغل بتنقص. خلينا نجهزلك CV متوافق ATS النهارده ⚡`,
        reassurance: `{name}، مش عايزك تتعب في البحث — أنا هنا أساعدك لو فيه أي سؤال 😊`,
      };
    case 'post_sale':
      return {
        default: `{name}، وصلتك سيرتك الذاتية كويس؟ التعديل الأول مجاني، ولو حابب نقوّي لينكدإن بـ٥٠٠ج كمان أنا تحت أمرك 😊`,
        urgent: `{name}، حابب نتأكد إن كل حاجة تمام — لو محتاج تعديل، التعديل الأول مجاناً ✨`,
        reassurance: `{name}، لو فيه أي مشكلة في سيرتك الذاتية ابعتلي فوراً — هنظبطها زي ما تحب 💯`,
      };
  }
}

function personalizeTemplates(templates: StageTemplates, ctx: MessageContext): { default: string; urgent?: string; reassurance?: string } {
  const greetName = firstNameForGreeting(ctx.clientName);
  const name = greetName ? `يا ${greetName}` : 'أهلاً';
  const profileTip = profileBasedTip(ctx.profile, ctx.industry);

  const result = {
    default: templates.default.replace(/{name}/g, name) + (profileTip ? ` ${profileTip}` : ''),
    urgent: templates.urgent?.replace(/{name}/g, name),
    reassurance: templates.reassurance?.replace(/{name}/g, name),
  };
  return result;
}

function objectionHook(profile: string): string {
  switch (profile) {
    case 'student': return 'السعر للطلبة فيه خصم خاص، والتعديل مجاني!';
    case 'fresh_grad': return 'أول وظيفة محتاجة CV ATS يوقف ثانية عند الـ HR!';
    case 'experienced': return 'خبرتك تستاهل CV تعكس مستواك المهني!';
    case 'executive': return 'الباقات Premium بتاعة فيها كل حاجة المحترف محتاجها!';
    case 'freelancer': return 'Portfolio + LinkedIn أقوى دليل على شغلك!';
    default: return 'في تعديلات مجانية بعد التسليم لحد ما ترضى!';
  }
}

function profileBasedTip(profile: string, industry: string): string {
  if (profile === 'student') return 'باقة الطلبة ميسرة وبتشتمل على ATS + Cover Letter 👨‍🎓';
  if (profile === 'fresh_grad') return 'أول وظيفة محتاجة CV ATS + LinkedIn قوي 💪';
  if (profile === 'experienced') return 'خبرتك تستاهل CV احترافي يبرز إنجازاتك 📈';
  if (profile === 'executive') return 'الباقة Premium مثالية للمناصب القيادية 🏆';
  if (profile === 'freelancer') return 'بورتفوليو + LinkedIn هيفتحولك أبواب شغل جديدة 💼';
  if (industry === 'IT') return 'CV متوافق ATS مع كلمات مفتاحية تقنية زي شغلك بالظبط 💻';
  if (industry === 'Healthcare') return 'بنضيف الشهادات والخبرة الطبية بشكل ATS-approved 🏥';
  if (industry === 'Marketing') return 'بنبرز نتائج الحملات والأرقام في الـ CV 📊';
  return '';
}

// ══════════════════════════════════════════════════════════════════
// Segment Classification (the 3 product segments + post-sale)
// ══════════════════════════════════════════════════════════════════

/**
 * Map a lead onto one of the 3 follow-up SEGMENTS (plus post_sale), which decides the
 * AI message brief/offer. Distinct from `SmartFollowUpStage`, which controls TIMING.
 *
 *   cold_silent    → messaged once/twice, we replied, went silent (no pricing yet)
 *   price_ghost    → asked about price / objected, then ghosted (no quote sent yet)
 *   details_no_buy → we already sent them a price/details, they didn't buy (hasReceivedQuote)
 *   post_sale      → already purchased
 */
export function classifyFollowUpSegment(
  stage: SmartFollowUpStage,
  conv: FirebaseFirestore.DocumentData,
  tags: string[],
): FollowUpSegment {
  if (stage === 'post_sale' || tags.includes('purchased')) return 'post_sale';
  // We already quoted them a price → "got the details but didn't buy".
  if (conv.hasReceivedQuote === true) return 'details_no_buy';
  // They engaged on price (asked / objected / near-close) but we have no quote-sent signal.
  if (stage === 'pricing' || stage === 'objection' || stage === 'closing') return 'price_ghost';
  // Otherwise: early discovery / one-message-and-silent.
  return 'cold_silent';
}

/** Cairo-local hour [0-23] for a given epoch-ms timestamp. */
function getCairoHour(nowMs: number): number {
  const h = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', hour: 'numeric', hour12: false }).format(new Date(nowMs)),
  );
  return Number.isFinite(h) ? h % 24 : 12;
}

/**
 * Quiet-hours check (Cairo time). Supports an overnight wrap (start > end).
 * Returns true when the given hour falls inside the quiet period (no follow-ups).
 */
export function isQuietHour(cairoHour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? cairoHour >= start && cairoHour < end : cairoHour >= start || cairoHour < end;
}

/**
 * Owner decision Oct-19 «2-أ»: follow-ups go out 10:00–22:00 Cairo only. The quiet-hours setting can narrow this,
 * never widen it — production had quiet hours 0→1, so on Oct-19 three follow-ups went out at 01:00/02:00/06:00.
 */
export const FOLLOW_UP_SEND_START_HOUR = 10;
export const FOLLOW_UP_SEND_END_HOUR = 22;

export function isFollowUpQuietHour(cairoHour: number, start: number, end: number): boolean {
  return cairoHour < FOLLOW_UP_SEND_START_HOUR || cairoHour >= FOLLOW_UP_SEND_END_HOUR || isQuietHour(cairoHour, start, end);
}

// ══════════════════════════════════════════════════════════════════
// Core Engine
// ══════════════════════════════════════════════════════════════════

/**
 * Main entry point: scans conversations and sends stage-aware personalized follow-ups.
 * Triggered hourly by an external cron (cron-job.org) hitting /api/cron/smart-follow-up,
 * with the daily Vercel Cron as a fallback.
 */
export async function processSmartFollowUps(opts: ProcessFollowUpOptions = {}): Promise<SmartFollowUpResult> {
  const dryRun = opts.dryRun === true;
  const ignoreQuietHours = dryRun || opts.ignoreQuietHours === true;

  if (getApps().length === 0) {
    return { scanned: 0, sent: 0, skipped: 0, errors: 0, shortCircuit: 'not_initialized', windowClosedDropped: 0, details: [] };
  }

  const db = getFirestore();
  const now = Date.now();
  const runStartedAt = now; // wall-clock budget anchor — see RUN_TIME_BUDGET_MS
  const result: SmartFollowUpResult = {
    scanned: 0,
    sent: 0,
    skipped: 0,
    errors: 0,
    windowClosedDropped: 0,
    details: [],
  };

  // ═══ Engine settings: master switch + quiet hours (Cairo time) ═══
  let settings: SmartFollowUpSettings = DEFAULT_SMART_FOLLOW_UP_SETTINGS;
  try {
    settings = await getSmartFollowUpSettings();
  } catch { /* fall back to defaults */ }

  if (!settings.enabled) {
    result.shortCircuit = 'disabled';
    await recordLastRun(db, result, dryRun);
    return result; // engine disabled from the dashboard
  }
  if (!ignoreQuietHours && isFollowUpQuietHour(getCairoHour(now), settings.quietHoursStart, settings.quietHoursEnd)) {
    result.shortCircuit = 'quiet_hours';
    await recordLastRun(db, result, dryRun);
    return result; // quiet hours — don't message clients in the middle of the night
  }

  // Select on the SAME predicate the send gate tests (see processConversationFollowUp:
  // `!serviceWindowExpiresAt || serviceWindowExpiresAt <= now + SAFETY_BUFFER_MS` →
  // window_closed). Querying the field that actually decides eligibility makes
  // `window_closed` impossible by construction, and conversations missing the field are
  // excluded by the range filter — they would have been skipped anyway.
  //
  // This replaces three `lastMessageDirection`-split queries that each did
  // `.where('lastMessageAt','>=',cutoff).limit(200)` with NO orderBy. Firestore orders
  // implicitly ASCENDING on the range field, so those read the OLDEST 200 of ~812
  // candidates — i.e. exactly the leads whose 24h window had already expired. Measured on
  // production 2026-07-25: scanned 358, sent 1, window_closed 231.
  //
  // The implicit ASC order works IN OUR FAVOUR here: soonest-to-expire is the most urgent.
  // Served by the deployed (status ASC, serviceWindowExpiresAt ASC) composite index.
  const windowCutoff = Timestamp.fromMillis(now + SAFETY_BUFFER_MS);

  try {
    const inWindowSnap = await db.collection('whatsapp_conversations')
      .where('status', '==', 'active')
      .where('serviceWindowExpiresAt', '>', windowCutoff)
      .limit(300)
      .get();

    const seenIds = new Set<string>();
    const allDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
    for (const doc of inWindowSnap.docs) {
      if (!seenIds.has(doc.id)) {
        seenIds.add(doc.id);
        allDocs.push(doc);
      }
    }

    // post_sale is the only segment that needs conversations the above query can miss
    // (purchased leads we messaged last). Skip the extra 100 reads entirely when the
    // segment is switched off — in production it is, so this was pure waste 24×/day.
    if (settings.segments?.post_sale !== false) {
      const purchasedSnap = await db.collection('whatsapp_conversations')
        .where('status', '==', 'active')
        .where('tags', 'array-contains', 'purchased')
        .limit(100)
        .get();
      for (const doc of purchasedSnap.docs) {
        if (!seenIds.has(doc.id)) {
          seenIds.add(doc.id);
          allDocs.push(doc);
        }
      }
    }

    result.scanned = allDocs.length;

    for (const doc of allDocs) {
      // Per-run send cap (real runs only) — stay under the 60s maxDuration and smooth the
      // backlog across hourly runs instead of one giant burst.
      if (!dryRun && result.sent >= MAX_SENDS_PER_RUN) {
        console.log(`[smart-follow-up] hit per-run send cap (${MAX_SENDS_PER_RUN}) — remaining leads deferred to next run`);
        break;
      }
      // Always leave enough budget to reach recordLastRun below.
      if (!dryRun && Date.now() - runStartedAt > RUN_TIME_BUDGET_MS) {
        console.warn(`[smart-follow-up] hit ${RUN_TIME_BUDGET_MS}ms time budget after ${result.sent} sends — deferring the rest`);
        break;
      }

      const conv = doc.data();
      const conversationId = doc.id;

      try {
        const action = await processConversationFollowUp(db, doc, conv, now, settings, dryRun);

        if (action.type === 'sent') {
          result.sent++;
          result.details.push({ conversationId, action: 'sent' });
        } else if (action.type === 'skipped') {
          result.skipped++;
          if (action.reason === 'window_closed') result.windowClosedDropped++;
          result.details.push({ conversationId, action: 'skipped', reason: action.reason });
        }
      } catch (err) {
        console.error(`[smart-follow-up] error for conversation ${conversationId}:`, err);
        result.errors++;
        result.details.push({ conversationId, action: 'error', reason: err instanceof Error ? err.message : 'Unknown error' });
      }
    }
  } catch (err) {
    console.error('[smart-follow-up] scan error:', err);
    result.errors++;
  }

  await recordLastRun(db, result, dryRun);
  return result;
}

interface ProcessResult {
  type: 'sent' | 'skipped';
  reason?: string;
}

/**
 * Persist a snapshot of the last cron run so the dashboard can show WHY nothing was sent
 * (e.g. quiet_hours / window_closed / no_detectable_stage). One full-replace write per run —
 * cheap. Skipped entirely in dryRun mode so diagnostics never pollute the real record.
 */
async function recordLastRun(
  db: FirebaseFirestore.Firestore,
  result: SmartFollowUpResult,
  dryRun: boolean,
): Promise<void> {
  if (dryRun) return;
  const skipReasons: Record<string, number> = {};
  for (const d of result.details) {
    if (d.action === 'skipped' && d.reason) skipReasons[d.reason] = (skipReasons[d.reason] || 0) + 1;
  }
  try {
    await db.collection('whatsapp_stats').doc('follow_up_last_run').set({
      scanned: result.scanned,
      sent: result.sent,
      skipped: result.skipped,
      errors: result.errors,
      shortCircuit: result.shortCircuit || null,
      skipReasons,
      ranAt: Timestamp.now(),
    });
  } catch { /* non-fatal — diagnostics only */ }

  // Cumulative window-closed drop counter for ops visibility — one merge-write per run
  // (not per skip) so we stay well under Firestore's per-document write limit.
  if (result.windowClosedDropped > 0) {
    try {
      await db.collection('whatsapp_stats').doc('follow_up').set(
        { windowClosedDropped: FieldValue.increment(result.windowClosedDropped), updatedAt: Timestamp.now() },
        { merge: true },
      );
    } catch { /* non-fatal */ }
  }
}

async function processConversationFollowUp(
  db: FirebaseFirestore.Firestore,
  doc: FirebaseFirestore.QueryDocumentSnapshot,
  conv: FirebaseFirestore.DocumentData,
  now: number,
  settings: SmartFollowUpSettings,
  dryRun: boolean = false,
): Promise<ProcessResult> {
  const conversationId = doc.id;
  // Per-conversation guards only (paused / opted out / «في محادثة» / a human replied < 15 min).
  // NOT the night takeover window (canAiAutoReply = 00:00–09:00 + no moderator online): that rule
  // is about the AI holding a live chat, and applied here it blocked every follow-up from Oct-8 on
  // (108/108 `ai_policy`). Owner decision Oct-19 «2-أ»: follow-ups run 10:00–22:00 via quiet hours.
  const local = conversationAiPermission(conv, now);
  if (!local.allowed) return { type: 'skipped', reason: local.reason || 'ai_policy' };
  const proactive = proactiveAiPermission(conv, now);
  if (!proactive.allowed) return { type: 'skipped', reason: proactive.reason || 'classified' };

  // ═══ Skip conditions ═══

  // 1. Skip if completed, lost, bad_client, or spam
  //    But allow 'purchased' tag for post_sale follow-ups
  const tags = (conv.tags || []) as string[];
  if (SKIP_TAGS.some((t) => tags.includes(t))) {
    return { type: 'skipped', reason: 'has_skip_tag' };
  }

  // 1b. Skip if the lead explicitly opted out ("stop"/"إلغاء"). They asked us not to message —
  //     never send a follow-up to someone who unsubscribed (set in the webhook opt-out handler).
  if (conv.optedOut === true) {
    return { type: 'skipped', reason: 'opted_out' };
  }

  // 2. Escalated (human handling). By default we STILL follow up — the human may have gone
  //    silent too, and the inactivity window below means we never step on an ACTIVE human chat
  //    (a recent human reply resets lastMessageAt → not_enough_inactivity). But ALWAYS skip
  //    sensitive escalations where an automated sales nudge would be harmful.
  if (conv.escalated === true) {
    if (!settings.followUpWhileEscalated) {
      return { type: 'skipped', reason: 'escalated' };
    }
    const SENSITIVE_ESCALATIONS = ['negative_sentiment', 'payment_issue', 'complaint'];
    if (SENSITIVE_ESCALATIONS.includes((conv.escalationReason as string) || '')) {
      return { type: 'skipped', reason: 'escalated_sensitive' };
    }
  }

  // 2c. Skip if the AI was explicitly PAUSED for this conversation — that's the unambiguous
  //     "a human took over" signal the webhook itself uses (isConversationAiPaused). The #1 source
  //     of customer confusion was a timed sales nudge landing on a human's live chat.
  //     Do NOT infer ownership from assignedModerator: when Smart Distribution runs in load_based
  //     or round_robin it stamps a human moderator uid onto assignedModerator WHILE the AI is still
  //     the one replying — so that field can't tell an AI-driven chat from a human-run one, and the
  //     old `!startsWith('AI')` test silently killed follow-up for the entire AI-driven population
  //     once distribution was enabled. For active human chats that weren't paused, the inactivity
  //     window below already prevents stepping on a live reply.
  if (conv.aiPaused === true) {
    return { type: 'skipped', reason: 'ai_paused_human_owns' };
  }

  // 2d. Skip if a HUMAN moderator replied very recently — they're actively handling this chat even
  //     without explicitly pausing the AI (chat-panel replies set neither aiPaused nor escalated).
  //     lastHumanReplyAt is stamped by saveOutboundMessage on human sends; mirror the webhook's 6h
  //     handoff guard so a timed nudge never lands on a live human reply.
  const lastHumanMs = (conv.lastHumanReplyAt as { toMillis?: () => number } | undefined)?.toMillis?.() || 0;
  if (lastHumanMs && now - lastHumanMs < 6 * 60 * 60 * 1000) {
    return { type: 'skipped', reason: 'recent_human_reply' };
  }

  // 2e. Skip while the SMART FUNNEL owns this conversation.
  //
  //     The funnel is a second AI running its own script on the same thread. It
  //     deliberately withholds price until the client has seen their generated
  //     CV, and quotes 150 for the automated product. A timed nudge landing on
  //     top of it says "يبدأ من ٢٥٠ج" and asks a different question than the one
  //     the client is mid-way through answering — two AI voices, two prices, one
  //     confused customer.
  //
  //     Bounded by the same 24h staleness the funnel gate uses: once a client
  //     has genuinely abandoned the flow, the normal follow-up machinery should
  //     absolutely have them back. Ownership, not exclusion.
  const funnelState = conv.funnelState as
    | { stepId?: string; completedAt?: unknown; lastAdvancedAt?: { toMillis?: () => number } }
    | undefined;
  if (funnelState?.stepId && !funnelState.completedAt) {
    const lastAdvancedMs = funnelState.lastAdvancedAt?.toMillis?.() || 0;
    if (!lastAdvancedMs || now - lastAdvancedMs < 24 * 60 * 60 * 1000) {
      return { type: 'skipped', reason: 'funnel_active' };
    }
  }

  // 3. Skip if conversation is resolved
  if (conv.status === 'resolved') {
    return { type: 'skipped', reason: 'resolved' };
  }

  // 4. Skip if we have nothing to address — phone, else the BSUID of a username-only
  // customer (src/lib/whatsapp/identity.ts); in-window texts deliver to either.
  const phone = officialSendAddress({ id: conversationId, ...(conv as OfficialAddressable) });
  if (!phone) {
    return { type: 'skipped', reason: 'no_phone' };
  }

  // 5. ZERO-TEMPLATE IN-WINDOW GATE
  //    We only follow up while the free reply window is still OPEN, so every message is a
  //    normal free-form text (no Meta template, no cost). We MUST strictly use the 24h
  //    service window. The 72h CTWA Free-Entry-Point window is purely a pricing concept;
  //    WhatsApp still forbids free-form messages after 24h. The SAFETY_BUFFER_MS margin
  //    stops us from sending at the very edge (23h) where Gemini latency + Meta processing
  //    could push the actual delivery past the 24h cutoff.
  const serviceWindowExpiresAt = conv.serviceWindowExpiresAt?.toMillis?.() || 0;
  if (!serviceWindowExpiresAt || serviceWindowExpiresAt <= now + SAFETY_BUFFER_MS) {
    return { type: 'skipped', reason: 'window_closed' };
  }

  // ═══ Determine stage ═══

  const funnelStages = (conv.funnelStages || {}) as Record<string, unknown>;
  let stage: SmartFollowUpStage | null = inferSmartStage(funnelStages);

  // Fallback to latest AI intent
  if (!stage) {
    const latestIntent = (conv.latestAiIntent as string) || '';
    stage = inferStageFromIntent(latestIntent);
  }

  // Fallback to message-based inference
  if (!stage) {
    const lastMessage = (conv.lastMessage as string) || '';
    if (lastMessage.length > 2) {
      stage = inferStageFromMessages(lastMessage);
    }
  }

  // If still no stage, check if purchased tag → post_sale
  if (!stage && tags.includes('purchased')) {
    stage = 'post_sale';
  }

  // If still no stage: by default fall back to the gentle 'discovery' nudge (cold_silent
  // segment — low pressure, just re-opens the conversation) so unknown leads still get one
  // touch. Toggle off to skip them instead.
  if (!stage) {
    if (!settings.followUpWithoutStage) {
      return { type: 'skipped', reason: 'no_detectable_stage' };
    }
    stage = 'discovery';
  }

  // ═══ Expire old follow-up history entries (older than HISTORY_MAX_AGE_DAYS) ═══

  const rawHistory = (conv.smartFollowUpHistory || []) as SmartFollowUpEntry[];
  const historyMaxAge = now - (HISTORY_MAX_AGE_DAYS * 24 * 60 * 60 * 1000);
  const history = rawHistory.filter((entry: SmartFollowUpEntry) => {
    const sentAt = entry.sentAt?.toMillis?.();
    return sentAt && sentAt >= historyMaxAge;
  });

  // ═══ Sequencing — figure out the next touchpoint for this stage ═══

  const stageHistory = history.filter((e: SmartFollowUpEntry) => e.stage === stage);
  const sentTouchpointCount = stageHistory.length;
  const sequence = SEQUENCE_TOUCHES[stage];
  const isSequencedStage = !!sequence && sequence.length > 0;

  if (isSequencedStage) {
    // For pricing/objection/closing — allow up to 3 touchpoints with sequencing
    if (sentTouchpointCount >= sequence.length) {
      return { type: 'skipped', reason: `sequence_exhausted_${stage}` };
    }
  } else {
    // Legacy single-touch stages (discovery, post_sale)
    if (sentTouchpointCount > 0) {
      return { type: 'skipped', reason: `already_sent_for_${stage}` };
    }
  }

  // ═══ Check follow-up count limits per category ═══

  const preSaleSent = history.filter((e: SmartFollowUpEntry) => e.stage !== 'post_sale').length;
  const postSaleSent = history.filter((e: SmartFollowUpEntry) => e.stage === 'post_sale').length;

  if (stage === 'post_sale') {
    if (postSaleSent >= MAX_POST_SALE_FOLLOW_UPS) {
      return { type: 'skipped', reason: 'max_post_sale_follow_ups' };
    }
  } else {
    if (preSaleSent >= MAX_PRE_SALE_FOLLOW_UPS) {
      return { type: 'skipped', reason: 'max_pre_sale_follow_ups' };
    }
  }

  // ═══ Check inactivity window — use sequence delays for high-leverage stages ═══

  const window = FOLLOW_UP_WINDOWS.find((w) => w.stage === stage);
  if (!window) {
    return { type: 'skipped', reason: 'no_window_configured' };
  }

  const lastMessageAt = conv.lastMessageAt?.toMillis?.() || 0;
  if (!lastMessageAt) {
    return { type: 'skipped', reason: 'no_lastMessageAt' };
  }

  const hoursSinceLastMsg = (now - lastMessageAt) / (1000 * 60 * 60);

  // Pick the next sequenced touch step (if any). For non-sequenced stages it's null.
  const nextTouch = isSequencedStage && sequence ? sequence[sentTouchpointCount] : null;

  if (stage === 'post_sale') {
    const purchasedAt = (funnelStages.purchased as Timestamp)?.toMillis?.() || lastMessageAt;
    const hoursSincePurchase = (now - purchasedAt) / (1000 * 60 * 60);
    if (hoursSincePurchase < window.inactivityHours) {
      return { type: 'skipped', reason: 'not_enough_time_since_purchase' };
    }
  } else if (nextTouch) {
    // Sequenced stage: gate against the previous touchpoint (or last inbound for T1)
    const lastTouchAt = stageHistory.length > 0
      ? stageHistory[stageHistory.length - 1].sentAt?.toMillis?.() || lastMessageAt
      : lastMessageAt;
    const hoursSinceLastTouch = (now - lastTouchAt) / (1000 * 60 * 60);
    if (hoursSinceLastTouch < nextTouch.delayHoursFromPrev) {
      return { type: 'skipped', reason: `seq_wait_${stage}_t${sentTouchpointCount + 1}` };
    }
  } else {
    if (hoursSinceLastMsg < window.inactivityHours) {
      return { type: 'skipped', reason: 'not_enough_inactivity' };
    }
  }

  // ═══ Throttle: min 1 hour between smart follow-ups ═══

  const lastSmartFollowUpAt = conv.lastSmartFollowUpAt?.toMillis?.() || 0;
  if (lastSmartFollowUpAt && (now - lastSmartFollowUpAt) < 60 * 60 * 1000) {
    return { type: 'skipped', reason: 'throttled_1h' };
  }

  // ═══ Generate personalized message (sequence-aware) ═══

  const touchpointNumber = sentTouchpointCount + 1;
  const tactic = nextTouch?.tactic;

  // Classify into one of the 3 product segments (+ post_sale) → picks the AI message brief.
  const segment = classifyFollowUpSegment(stage, conv, tags);

  // Respect per-segment on/off toggles from the dashboard.
  if (!settings.segments[segment]) {
    return { type: 'skipped', reason: `segment_disabled_${segment}` };
  }

  // Diagnostic dry-run: we've cleared every gate, so this lead WOULD get a follow-up. Stop
  // here — don't spend AI credits, don't send, don't write. Counts toward `sent` in the tally.
  if (dryRun) {
    return { type: 'sent' };
  }

  // Live AI message tailored to the segment. Falls back to the rule-based template on any
  // failure (no key / API error / guard block) so a follow-up is never dropped.
  let message: string | null = null;
  try {
    const { generateFollowUpAiMessage } = await import('@/lib/follow-up-ai');
    message = await generateFollowUpAiMessage(segment, {
      clientName: conv.clientName || '',
      industry: conv.clientIndustry || '',
      profile: conv.clientProfile || '',
      stage,
      lastClientMessage: conv.lastMessage || '',
    });
  } catch { /* fall through to rule-based template */ }

  if (!message) {
    message = generateFollowUpMessage({
      clientName: conv.clientName || '',
      stage,
      profile: conv.clientProfile || '',
      industry: conv.clientIndustry || '',
      sentiment: conv.lastEmotionalTone || '',
      leadLevel: conv.leadLevel || '',
      touchpoint: touchpointNumber,
      tactic,
    });
  }

  // ═══ REPEAT GUARD — never send this lead the same follow-up twice ═══
  // Survives the history reset that a client reply performs, so a lead who answers with a
  // bare greeting can no longer be pitched the identical message day after day.

  const recentFingerprints = liveRecentFingerprints(conv.followUpRecentTexts);
  const fingerprint = followUpFingerprint(message);
  if (recentFingerprints.has(fingerprint)) {
    console.log(`[smart-follow-up] duplicate suppressed for ${doc.id} (${stage}/${tactic || 'none'})`);
    return { type: 'skipped', reason: 'duplicate_message_suppressed' };
  }

  // ═══ Send message (zero-template policy) ═══
  // We already gated to leads whose 24h/72h window is still open, so this is always a
  // normal free-form text message — free, no Meta template, no approval needed.

  const { sendTextMessage } = await import('@/lib/whatsapp-api');
  const preSend = conversationAiPermission(conv, Date.now());
  if (!preSend.allowed) return { type: 'skipped', reason: preSend.reason || 'ai_policy' };
  const waMessageId = await sendTextMessage(phone, message);

  // ═══ Record outbound message ═══

  const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');
  await saveOutboundMessage({
    to: phone,
    type: 'text',
    content: { text: message },
    waMessageId,
    sentBy: 'smart-follow-up',
  });

  // ═══ Update conversation with follow-up metadata (atomic array append) ═══

  const historyEntry: SmartFollowUpEntry = {
    stage,
    ...(tactic ? { tactic } : {}),
    sentAt: Timestamp.now(),
    messagePreview: message.substring(0, 80) + (message.length > 80 ? '...' : ''),
  };

  const alreadyCounted = conv.followUpEverSent === true;

  await doc.ref.update({
    smartFollowUpCount: FieldValue.increment(1),
    lastSmartFollowUpAt: Timestamp.now(),
    smartFollowUpHistory: FieldValue.arrayUnion(historyEntry),
    // Repeat-guard memory. arrayUnion so two overlapping cron runs cannot clobber each other's
    // entries (a rewritten array loses the other run's send and re-opens the duplicate).
    // Deliberately NOT cleared when the client replies — that reset is what let the same
    // message go out five times. Trimmed below once it grows past the memory window.
    followUpRecentTexts: FieldValue.arrayUnion(packRecentText(fingerprint)),
    // Tracking for the follow-up stats dashboard:
    followUpEverSent: true,
    followUpAwaitingReply: true, // cleared when the client replies (see messages.ts)
    lastFollowUpSentAt: Timestamp.now(),
    lastFollowUpSegment: segment,
    tags: FieldValue.arrayUnion('followed_up_no_reply'),
    updatedAt: Timestamp.now(),
  });

  // Bound the arrayUnion memory. Only rewrites when it has grown past twice the window, so this
  // is rare; and unlike the main write, a lost update HERE can only drop already-expired entries,
  // never a fresh one — the newest RECENT_TEXT_MEMORY are always what survives.
  try {
    const existing = Array.isArray(conv.followUpRecentTexts) ? conv.followUpRecentTexts.length : 0;
    if (existing > RECENT_TEXT_MEMORY * 2) {
      const live = [...liveRecentFingerprints(conv.followUpRecentTexts)].slice(-RECENT_TEXT_MEMORY);
      await doc.ref.update({
        followUpRecentTexts: [...live.map(packRecentText), packRecentText(fingerprint)],
      });
    }
  } catch { /* non-fatal — an oversized array only costs a little document space */ }

  // Global counters for the stats dashboard (cheap: one merge-write per send).
  try {
    await db.collection('whatsapp_stats').doc('follow_up').set(
      {
        messagesSent: FieldValue.increment(1),
        peopleFollowedUp: FieldValue.increment(alreadyCounted ? 0 : 1),
        // Per-segment sent counter → powers the per-segment reply-rate on the dashboard.
        segmentsSent: { [segment]: FieldValue.increment(1) },
        updatedAt: Timestamp.now(),
      },
      { merge: true },
    );
  } catch { /* non-fatal */ }

  console.log(`[smart-follow-up] sent ${stage}/${segment} follow-up to ${conversationId} (${conv.clientName || phone})`);

  return { type: 'sent' };
}