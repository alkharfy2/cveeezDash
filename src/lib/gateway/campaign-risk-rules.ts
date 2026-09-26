/**
 * قواعد «خطر الحظر» في حملات البوابة — **دوال نقية**، مفيش Firestore ولا شبكة.
 *
 * الملف ده بيتستورد من السيرفر (المحرّك + راوت القايمة) **ومن المتصفح** (تحذيرات
 * الإعدادات وقت الكتابة)، فممنوع يستورد أي حاجة سيرفر.
 *
 * ═══ منين جت الأرقام دي ═══
 * من حملة «سيرتك قدّامك قبل ما تدفع» (9–19 سبتمبر 2026، 1114 رسالة على 4 أرقام)
 * اللي انتهت بخروج رقمين (501 و63) من واتساب. القياس بعدها لكل رقم:
 *
 *   الرقم | اتبعت | ردود        | مـوصلتش (من المفحوص)
 *   501   | 280   | 0   (0%)    | 29/249  (11.6%)   ← خرج من واتساب
 *   38    | 269   | 2   (0.7%)  | 23/226  (10.2%)   ← أخطاء جلسة 17-18 سبتمبر
 *   99    | 293   | 8   (2.7%)  | 5/170   (2.9%)
 *   63    | 272   | 14  (5.1%)  | 5/225   (2.2%)    ← خرج كمان (عليه 50 رسالة AI/يوم)
 *
 * عتبة الإيقاف القديمة كانت 20% «مـوصلتش» على الحملة كلها — عمرها ما اشتغلت، مع
 * إن رقمين كانوا فوق 10% بأيام. الأرقام تحت متظبطة إن الرقمين دول كانوا يبانوا
 * أحمر، والرقمين السليمين يبانوا أخضر/برتقالي.
 *
 * وليه الردود مهمة مش بس البلوك: من أكتوبر 2025 واتساب بيحسب **كل رسالة محدش
 * ردّ عليها** ضد سقف شهري للمرسل (أفراد وبيزنس)، والرسالة اللي محدش بيرد عليها
 * هي نفسها اللي بتتعلّم «سبام». نسبة ردود 2% = 98% من الحملة بتتعدّ ضد الرقم.
 */

import { estimateMaxLength } from './campaign-template';
import type { CampaignNumberStats, GatewayCampaignPacing } from '../types/gateway-campaigns';

export type RiskLevel = 'ok' | 'watch' | 'danger';

export interface RiskFlag {
  level: Exclude<RiskLevel, 'ok'>;
  code: string;
  message: string;
}

export const RISK_THRESHOLDS = {
  // ── المؤشر (على عمر الحملة كله) ──
  undeliveredMinChecked: 20,
  undeliveredWatch: 0.05,
  undeliveredDanger: 0.10,
  replyMinSent: 40,
  replyWatch: 0.03,
  replyDanger: 0.01,
  stopMinSent: 40,
  stopWatch: 0.01,
  stopDanger: 0.02,
  /** رسايل آلية (AI + حملات) على الرقم النهارده. */
  dailyAutomatedWatch: 60,

  // ── الإيقاف التلقائي (على الفرق من آخر استئناف) ──
  /**
   * 40 مش أقل: بنسبة طبيعية ~2.5% (الرقمين السليمين)، احتمال إن 4 من 40 يطلعوا
   * «مـوصلتش» بالصدفة ~2% — إيقاف كاذب نادر. رقم زي 501 (11.6%) بيوقف عندها.
   */
  haltUndeliveredMinChecked: 40,
  haltUndeliveredRate: 0.10,
  /**
   * 120 رسالة من غير ولا رد. بنسبة ردود طبيعية 2.2% احتمال الصدفة ~7% — والإيقاف
   * بيتفك بضغطة. 501 كان هيقف بعد 4 أيام بدل ما يكمّل لحد ما واتساب يطرده.
   */
  haltZeroReplyMinSent: 120,
  haltStopsMin: 3,
  haltStopRate: 0.02,
} as const;

const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;

export function worstLevel(flags: Array<{ level: RiskLevel }>): RiskLevel {
  if (flags.some((f) => f.level === 'danger')) return 'danger';
  if (flags.some((f) => f.level === 'watch')) return 'watch';
  return 'ok';
}

/** مفتاح آمن لخريطة `numberStats` (مسار حقل Firestore) من ليبل الرقم أو اسم الجلسة. */
export function numberStatsKey(labelOrSession: string | null | undefined): string {
  const raw = String(labelOrSession ?? '').trim() || 'unknown';
  return `n_${raw.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 60)}`;
}

/** فرق عدّادين (الحالي − خط الأساس)، بأرضية صفر. */
export function statsDelta(
  current: Partial<CampaignNumberStats> | undefined,
  baseline: Partial<CampaignNumberStats> | undefined,
): Omit<CampaignNumberStats, 'label'> {
  const f = (k: keyof Omit<CampaignNumberStats, 'label'>) =>
    Math.max(0, (current?.[k] || 0) - (baseline?.[k] || 0));
  return {
    sent: f('sent'),
    replied: f('replied'),
    delivered: f('delivered'),
    undelivered: f('undelivered'),
    stops: f('stops'),
  };
}

/** إشارات الخطر على رقم واحد — من عدّادات الحملة + حالة الجلسة + حِمل النهارده. */
export function numberRiskFlags(
  stats: Partial<CampaignNumberStats> | undefined,
  health: {
    /** حالة الجلسة الحيّة (WORKING/SCAN_QR_CODE/FAILED…) — `null` = مش معروفة. */
    status?: string | null;
    haltedUntilMs?: number;
    consecutiveFailures?: number;
    todayAutomatedSends?: number;
  } = {},
): RiskFlag[] {
  const T = RISK_THRESHOLDS;
  const flags: RiskFlag[] = [];
  const s = {
    sent: stats?.sent || 0,
    replied: stats?.replied || 0,
    delivered: stats?.delivered || 0,
    undelivered: stats?.undelivered || 0,
    stops: stats?.stops || 0,
  };

  if (health.status && health.status !== 'WORKING') {
    flags.push({
      level: 'danger',
      code: 'session_down',
      message:
        `الرقم خارج واتساب دلوقتي (${health.status}). لو ده حصل وسط حملة فغالبًا واتساب ` +
        'نفسه اللي فصل الجهاز — متعيدش ربطه قبل 24–48 ساعة.',
    });
  }
  if ((health.haltedUntilMs || 0) > Date.now()) {
    flags.push({ level: 'danger', code: 'number_halted', message: 'الإرسال الآلي على الرقم موقوف بعد فشل متكرر' });
  } else if ((health.consecutiveFailures || 0) >= 1) {
    flags.push({ level: 'watch', code: 'recent_failures', message: `فيه ${health.consecutiveFailures} فشل إرسال متتالي النهارده` });
  }

  const checked = s.delivered + s.undelivered;
  if (checked >= T.undeliveredMinChecked) {
    const r = s.undelivered / checked;
    if (r >= T.undeliveredWatch) {
      flags.push({
        level: r >= T.undeliveredDanger ? 'danger' : 'watch',
        code: 'undelivered',
        message:
          `${pct(r)} من الرسايل (${s.undelivered} من ${checked}) فضلت علامة واحدة بعد 12 ساعة — ` +
          'ده غالبًا ناس عملت بلوك للرقم، وده أقوى إشارة حظر.',
      });
    }
  }

  if (s.sent >= T.replyMinSent) {
    const r = s.replied / s.sent;
    if (r < T.replyWatch) {
      flags.push({
        level: r < T.replyDanger ? 'danger' : 'watch',
        code: 'low_replies',
        message:
          `${pct(r)} بس ردّوا (${s.replied} من ${s.sent}). واتساب بيحسب كل رسالة محدش بيرد ` +
          'عليها ضد الرقم، والناس اللي مش مهتمة هي اللي بتضغط «سبام».',
      });
    }
  }

  if (s.sent >= T.stopMinSent && s.stops > 0) {
    const r = s.stops / s.sent;
    if (r >= T.stopWatch) {
      flags.push({
        level: r >= T.stopDanger ? 'danger' : 'watch',
        code: 'stops',
        message: `${s.stops} قالوا «قف» (${pct(r)}) — اللي بيطلب يبطل ومكملناش هو اللي بيبلّغ.`,
      });
    }
  }

  if ((health.todayAutomatedSends || 0) > T.dailyAutomatedWatch) {
    flags.push({
      level: 'watch',
      code: 'heavy_day',
      message: `الرقم بعت ${health.todayAutomatedSends} رسالة آلية النهارده (AI + حملات) — حِمل عالي على رقم شخصي.`,
    });
  }

  return flags;
}

/**
 * إعدادات الحملة نفسها — بتتفحص **قبل** الإرسال (وقت الكتابة في الواجهة) وبعده.
 * كل تحذير هنا جاي من سلوك اتقاس أو من إرشادات WAHA الرسمية لتجنّب الحظر.
 */
export function settingsRiskFlags(input: {
  pacing: Pick<GatewayCampaignPacing, 'perNumberDailyCap' | 'perNumberMinGapSec' | 'allowedHours'>;
  variants: Array<{ text: string; buttons: string[]; imageUrl?: string | null }>;
  source?: string | null;
}): RiskFlag[] {
  const flags: RiskFlag[] = [];
  const { start, end } = input.pacing.allowedHours;

  if (start < 8 || end > 23) {
    flags.push({
      level: 'danger',
      code: 'night_hours',
      message: `بيبعت من ${start} لـ ${end} — رسايل تسويقية بعد 11 بالليل أو قبل 8 الصبح بتتبلّغ أكتر بكتير. خليها 10–21.`,
    });
  } else if (start < 9 || end > 22) {
    flags.push({ level: 'watch', code: 'late_hours', message: `نافذة الإرسال ${start}–${end} واسعة — الأأمن 10–21.` });
  }

  // المعدّل الفعلي لكل رقم = الأقل بين السقف وبين اللي فجوة الرقم تسمح بيه في النافذة
  const windowSec = Math.max(0, end - start) * 3600;
  const byGap = input.pacing.perNumberMinGapSec > 0 ? Math.floor(windowSec / input.pacing.perNumberMinGapSec) : Infinity;
  const perDay = Math.min(input.pacing.perNumberDailyCap, byGap);
  if (perDay > 60) {
    flags.push({ level: 'danger', code: 'volume', message: `حوالي ${perDay} رسالة/يوم لكل رقم — ده حِمل بوت مش بني آدم. خليها ≤ 30.` });
  } else if (perDay > 40) {
    flags.push({ level: 'watch', code: 'volume', message: `حوالي ${perDay} رسالة/يوم لكل رقم — الأأمن ≤ 30.` });
  }
  if (input.pacing.perNumberMinGapSec < 20 * 60) {
    flags.push({ level: 'watch', code: 'gap', message: 'فجوة نفس الرقم أقل من 20 دقيقة.' });
  }

  if (input.source === 'official_first_contact') {
    flags.push({
      level: 'danger',
      code: 'first_contact',
      message: 'رسايل أولى: الناس دي عمرها ما كلّمت الرقم ده — ده السلوك رقم 1 في أسباب الحظر حسب WAHA نفسها.',
    });
  }

  const longest = Math.max(0, ...input.variants.map((v) => estimateMaxLength({ id: '', text: v.text, buttons: v.buttons })));
  if (longest > 400) {
    flags.push({
      level: 'watch',
      code: 'long_message',
      message: `الرسالة ممكن توصل ${longest} حرف — أول رسالة لازم تبقى قصيرة (سطرين-تلاتة وسؤال). الطويلة بتتعلّم سبام.`,
    });
  }
  if (input.variants.some((v) => /https?:\/\/|wa\.me|www\./i.test(v.text))) {
    flags.push({ level: 'watch', code: 'links', message: 'فيه رابط — نفس اللينك متكرر على مئات الرسايل من رقم شخصي من أقوى أسباب الحظر.' });
  }
  const hasSpintax = input.variants.some((v) => /\[[^[\]]*\|[^[\]]*\]/.test(v.text));
  if (input.variants.length < 2 && !hasSpintax) {
    flags.push({ level: 'watch', code: 'identical', message: 'عرض واحد من غير بدائل [أ|ب] = نفس النص بالحرف لكل الناس.' });
  }

  return flags;
}

/**
 * سبب الإيقاف التلقائي — على **الفرق** من آخر استئناف، لكل رقم. `null` = كمّل.
 *
 * الإيقاف هنا للحملة كلها مش للرقم بس: موجة الحظر في سبتمبر وقعت رقمين في نفس
 * اليوم بنفس النص من نفس السيرفر. الأدمن يقدر يشيل الرقم الوحش ويستأنف الباقي.
 */
export function autoHaltReason(
  numberStats: Record<string, CampaignNumberStats> | undefined,
  baseline: Record<string, Partial<CampaignNumberStats>> | null | undefined,
): string | null {
  const T = RISK_THRESHOLDS;
  for (const [key, stats] of Object.entries(numberStats || {})) {
    const d = statsDelta(stats, baseline?.[key]);
    const label = stats.label || key;
    const checked = d.delivered + d.undelivered;
    if (checked >= T.haltUndeliveredMinChecked && d.undelivered / checked >= T.haltUndeliveredRate) {
      return `⚠️ الرقم «${label}»: ${pct(d.undelivered / checked)} من الرسايل (${d.undelivered} من ${checked}) مـوصلتش للجهاز من آخر استئناف — ` +
        'ده غالبًا بلوك من المستقبلين. الحملة وقفت أوتوماتيك قبل ما واتساب يوقف الرقم.';
    }
    if (d.sent >= T.haltZeroReplyMinSent && d.replied === 0) {
      return `⚠️ الرقم «${label}» بعت ${d.sent} رسالة من آخر استئناف ومحدش ردّ خالص — ` +
        'الرسايل دي بتتحسب «مش مرغوبة» ضد الرقم. الحملة وقفت أوتوماتيك.';
    }
    if (d.stops >= T.haltStopsMin && d.sent > 0 && d.stops / d.sent >= T.haltStopRate) {
      return `⚠️ الرقم «${label}»: ${d.stops} قالوا «قف» من ${d.sent} (${pct(d.stops / d.sent)}) — الحملة وقفت أوتوماتيك.`;
    }
  }
  return null;
}
