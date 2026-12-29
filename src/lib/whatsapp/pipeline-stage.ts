// مرحلة العميل في مسار البيع — المصدر **الوحيد** للقاعدة دي.
//
// نقي بالكامل (مفيش Firestore) عشان البورد في المتصفح، ومسار الرسايل على
// السيرفر، وتقارير الأداء، والترحيل — كلهم يجاوبوا نفس الإجابة.
//
// ── ليه اتشالت مجموعة `leads` ────────────────────────────────────────────────
// كان فيه تمثيلين لنفس العميل: المحادثة، ومستند `lead` منفصل. المقاس على
// الإنتاج (أغسطس 2026):
//   · 1,423 lead مقابل 9,863 محادثة — **86% من العملاء عمرهم ما دخلوا البورد**،
//     لأن الـlead مكانش بيتعمل غير بزرار يدوي أو لما الـAI يقرر `create_lead`.
//   · 1,268 من 1,423 (89%) `assignedModerator` فاضي — عشان كده `pipeline` و
//     `converted` كانوا **صفر لكل مودريتور** في تقرير الأداء.
//   · «معدل التحويل 31%» كان 435÷1,423. بالمقام الحقيقي = **~4.4%**.
//   · البورد كان بيقرا الـ1,423 كلهم بلا `limit` وبلا فهرس، والرقم بيكبر للأبد.
//   · اللي كان محفوظ على الـlead بس: `expectedAmount` (صفر مستند مليان)،
//     `source` (100% 'whatsapp')، `followUpCount` (صفر، وواجهة بس)، و`lostReason`
//     (24 مستند — اتنقلوا في الترحيل).
//
// دلوقتي المرحلة **بتتشتق** من حقول المحادثة اللي بتتكتب أوتوماتيك خلاص، مع
// حقل تعديل يدوي واحد يغلب الاشتقاق. التغطية بقت 100% بحكم البناء.

export type PipelineStage = 'new' | 'in_conversation' | 'thinking' | 'sold' | 'lost';

export const PIPELINE_STAGES: PipelineStage[] = ['new', 'in_conversation', 'thinking', 'sold', 'lost'];

/**
 * بعد أد إيه السكوت يعتبر العميل ضايع.
 *
 * 30 يوم مش رقم عشوائي: محرك المتابعة الذكية بيفضل يحاول على العميل لأسابيع،
 * فأي رقم أقل كان هيعلّم «خسارة» على ناس النظام لسه بيتابعهم فعلاً.
 */
export const LOST_AFTER_SILENT_DAYS = 30;

/**
 * Who may set a classification that drives «بيفكر» reminders and the AI silence rules: a moderator, or the AI after the
 * brand's hours with no moderator call (ai-stage-decide.ts). The old leads migration's sourceless `thinking` does not.
 */
export const CLASSIFIED_SOURCES: readonly string[] = ['moderator', 'ai'];

/** الحد الأدنى من حقول المحادثة المطلوبة — شكل بنيوي مش نوع كامل. */
export interface StageableConversation {
  /** البيع اتسجّل والمحادثة اتقفلت على البايع. */
  ownerLocked?: boolean;
  tags?: string[];
  /** العميل طلب إيقاف الرسايل — إشارة «خسارة» قاطعة. */
  optedOut?: boolean;
  /** اتبعتله سعر/تفاصيل. أقوى إشارة على «يفكر» لما ما يشتريش. */
  hasReceivedQuote?: boolean;
  /** آخر رد من بني آدم — بيفرّق «جديد» عن «في محادثة». */
  lastHumanReplyAt?: unknown;
  /** أول رد على المحادثة (بشري أو AI). */
  firstResponseAt?: unknown;
  lastMessageAt?: unknown;
  /**
   * حكم المودريتور. **بيغلب الاشتقاق دايمًا** — دالة نقية مش هتعرف إن العميل
   * قال في مكالمة إنه هيفكر، ولا إن الرقم غلط. الحقل ده هو اللي بيخلي النظام
   * قابل للتصحيح بدل ما يبقى صندوق مقفول.
   */
  stageOverride?: PipelineStage | null;
}

// Registering a sale locks the owner but usually leaves the purchase tag unset.
export function hasBought(c: StageableConversation): boolean {
  return c.stageOverride !== 'lost' &&
    (c.ownerLocked === true || !!c.tags?.includes('purchased') || !!c.tags?.includes('completed'));
}

function toMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  const t = v as { toMillis?: () => number; seconds?: number; _seconds?: number };
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  return 0;
}

/**
 * المرحلة **المشتقّة** — من غير النظر للتعديل اليدوي.
 *
 * الترتيب مقصود ومهم:
 *   1. البيع بيغلب كل حاجة. عميل اشترى وبعدين سكت مش «خسارة» — هو مكسب.
 *   2. طلب إيقاف الرسايل = خسارة قاطعة حتى لو لسه بيبعت.
 *   3. السكوت الطويل = خسارة.
 *   4. وصله سعر وما اشتراش = بيفكر.
 *   5. فيه رد بشري = في محادثة.
 *   6. غير كده = جديد.
 */
export function deriveStage(
  c: StageableConversation,
  now: number = Date.now(),
): PipelineStage {
  if (c.ownerLocked === true) return 'sold';
  if (Array.isArray(c.tags) && c.tags.includes('completed')) return 'sold';

  if (c.optedOut === true) return 'lost';

  const lastMs = toMs(c.lastMessageAt);
  if (lastMs > 0 && now - lastMs > LOST_AFTER_SILENT_DAYS * 24 * 3600_000) return 'lost';

  if (c.hasReceivedQuote === true) return 'thinking';

  // `firstResponseAt` مقبول كبديل: هو بيتكتب من 7 أماكن بينما `lastHumanReplyAt`
  // من مكان واحد بس، فمحادثات قديمة كتير عندها الأولاني بس. من غير البديل ده
  // كانت هتبان كلها «جديد» وهي اتردّ عليها من شهور.
  if (toMs(c.lastHumanReplyAt) > 0 || toMs(c.firstResponseAt) > 0) return 'in_conversation';

  return 'new';
}

/**
 * المرحلة الفعلية = حكم البني آدم لو موجود، وإلا الاشتقاق.
 *
 * ⚠️ **باستثناء البيع**: البيع المسجّل **حقيقة** مش رأي — محفوظ في `sales`
 * و`tasks` واتبعت لميتا واتقفلت المحادثة عليه. فهو بيغلب أي تعديل يدوي.
 *
 * الاستثناء ده مش نظري: ترحيل مجموعة `leads` بيكتب `stageOverride: 'thinking'`
 * على 243 محادثة. من غيره، أي واحد فيهم يشتري بكرة كان هيفضل ظاهر «يفكر»
 * للأبد — والبيع يختفي من معدل التحويل، وهو الرقم اللي الشغل ده كله اتعمل
 * عشان يبقى صادق. ونفس الشيء لو مودريتور علّم «يفكر» بالغلط وبعدين باع.
 *
 * الاتجاه التاني مسموح: مودريتور يقدر يعلّم محادثة مباعة «خسارة» (استرجاع
 * فلوس مثلاً) — الفرق إن ده حكم على واقعة جديدة، مش تعديل قديم بايت.
 */
export function pipelineStage(
  c: StageableConversation,
  now: number = Date.now(),
): PipelineStage {
  const override = c.stageOverride && PIPELINE_STAGES.includes(c.stageOverride)
    ? c.stageOverride
    : null;
  const derived = deriveStage(c, now);
  // البيع بيغلب تعديل قديم — إلا لو التعديل نفسه بيقول «خسارة» (استرجاع).
  if (derived === 'sold' && override !== 'lost') return 'sold';
  return override ?? derived;
}

/** هل المرحلة دي محتاجة شغل من مودريتور؟ (أعمدة البورد الافتراضية) */
export const ACTIONABLE_STAGES: PipelineStage[] = ['new', 'in_conversation', 'thinking'];

export function isActionable(stage: PipelineStage): boolean {
  return ACTIONABLE_STAGES.includes(stage);
}

/**
 * نافذة البورد الافتراضية بالأيام.
 *
 * 14 يوم = **191 محادثة** على بيانات الإنتاج، مقابل 1,423 lead كان البورد
 * القديم بيقراهم كلهم بلا حد. والاستعلام على `lastMessageAt` لوحده بيستخدم
 * الفهرس المفرد التلقائي — **مفيش فهرس مركّب لازم يتنشر**، وده مهم في مشروع
 * فهارس بتتنسى فيه.
 */
export const BOARD_WINDOW_DAYS = 14;
