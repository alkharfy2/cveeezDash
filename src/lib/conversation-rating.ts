// تقييم المحادثات وتحويله لفلوس — المصدر الوحيد للقاعدة دي.
//
// نقي بالكامل (مفيش Firestore) عشان الكرون اللي بيقيّم، وصفحة المالك اللي
// بتعرض، وحسبة المرتب — كلهم يجاوبوا نفس الإجابة.
//
// ── سياسة المالك (أغسطس 2026) ────────────────────────────────────────────────
//   · التقييم **إجباري** على كل محادثة — اللي اشترت واللي ما اشترتش.
//   · الـAI بيقيّم الكل (`runConversationQc`، 6 معايير)، والعميل بيقيّم لو اشترى.
//   · رأي العميل **بيغلب** تقييم الـAI لما يكون موجود.
//   · كل 10 تقييمات سلبية = خصم 50 ج، وكل 10 إيجابية بتقاصّ واحدة بواحدة،
//     والزايد بيبقى مكافأة بنفس القيمة.
//
// ── ليه الـAI هو الأساس مش العميل ────────────────────────────────────────────
// في أغسطس 2026، **6 عملاء بس من 125 قيّموا** (4.8%). نظام مبني على تقييم
// العميل لوحده معناه إن 95% من الشغل مالوش تقييم — والمودريتور اللي اتقيّم
// اتحاسب على عيّنة عشوائية من محادثاته. وكمان العميل اللي ما اشتراش مفيش سبب
// يخليه يرد أصلاً، وهو بالظبط الشغل اللي المالك عايز يقيسه.

/** تصنيف المحادثة الواحدة. */
export type RatingVerdict = 'positive' | 'neutral' | 'negative';

/**
 * حدود درجة الـAI (من 6 معايير).
 *
 * المنطقة المحايدة (3–4) مقصودة: «تقييم عادل» معناه إن المحادثة المتوسطة
 * ماتتحاسبش ولا تتكافأ. من غيرها كل محادثة كانت هتبقى إما مكافأة إما عقوبة،
 * والمودريتور هيتعاقب على شغل عادي.
 */
export const AI_POSITIVE_MIN = 5; // من 6
export const AI_NEGATIVE_MAX = 2; // من 6

/**
 * حدود تقييم العميل (نجوم 1–5).
 * 3 نجوم = محايد بنفس المنطق.
 */
export const CLIENT_POSITIVE_MIN = 4;
export const CLIENT_NEGATIVE_MAX = 2;

/** كل كام تقييم يساوي وحدة خصم/مكافأة. */
export const RATINGS_PER_UNIT = 10;
/** قيمة الوحدة بالجنيه. */
export const UNIT_VALUE_EGP = 50;

/** تصنيف درجة الـAI. */
export function verdictFromAiScore(score: number): RatingVerdict {
  if (!Number.isFinite(score)) return 'neutral';
  if (score >= AI_POSITIVE_MIN) return 'positive';
  if (score <= AI_NEGATIVE_MAX) return 'negative';
  return 'neutral';
}

/** تصنيف نجوم العميل. */
export function verdictFromClientRating(rating: number): RatingVerdict {
  if (!Number.isFinite(rating) || rating <= 0) return 'neutral';
  if (rating >= CLIENT_POSITIVE_MIN) return 'positive';
  if (rating <= CLIENT_NEGATIVE_MAX) return 'negative';
  return 'neutral';
}

export interface RatedConversation {
  /** درجة الـAI من 6 (غير موجودة = لسه ما اتقيّمتش). */
  aiScore?: number | null;
  /** نجوم العميل 1–5 (غير موجودة = ما قيّمش). */
  clientRating?: number | null;
}

/**
 * الحكم النهائي على محادثة: رأي العميل بيغلب لو موجود، وإلا تقييم الـAI.
 *
 * الأولوية دي قرار المالك: العميل هو اللي دفع، ورأيه أصدق من نموذج بيقرا نص.
 * لكن غيابه (95% من الحالات) ما يصحّش يخلّي المحادثة بلا تقييم.
 */
export function conversationVerdict(c: RatedConversation): RatingVerdict {
  if (Number.isFinite(c.clientRating) && (c.clientRating as number) > 0) {
    return verdictFromClientRating(c.clientRating as number);
  }
  if (Number.isFinite(c.aiScore)) return verdictFromAiScore(c.aiScore as number);
  return 'neutral';
}

export interface RatingTotals {
  positive: number;
  negative: number;
  neutral: number;
  /** إجمالي المحادثات اللي ليها حكم (شامل المحايد). */
  rated: number;
  /** محادثات لسه ما اتقيّمتش خالص — مؤشر على إن الكرون مش شغال. */
  unrated: number;
}

/** تجميع أحكام شهر. */
export function tallyRatings(conversations: RatedConversation[]): RatingTotals {
  const t: RatingTotals = { positive: 0, negative: 0, neutral: 0, rated: 0, unrated: 0 };
  for (const c of conversations) {
    const hasClient = Number.isFinite(c.clientRating) && (c.clientRating as number) > 0;
    const hasAi = Number.isFinite(c.aiScore);
    if (!hasClient && !hasAi) { t.unrated++; continue; }
    t.rated++;
    t[conversationVerdict(c)]++;
  }
  return t;
}

export interface RatingSettlement {
  positiveUnits: number;
  negativeUnits: number;
  /** موجب = مكافأة · سالب = خصم · صفر = متعادل. */
  netUnits: number;
  /** المبلغ بالجنيه: موجب مكافأة، سالب خصم. */
  amount: number;
}

/**
 * تحويل الأحكام لفلوس.
 *
 * كل 10 سلبية = وحدة خصم، وكل 10 إيجابية = وحدة مكافأة، والاتنين بيتقاصّوا
 * واحدة بواحدة. الزايد بعد المقاصة بيتدفع (أو يتخصم) بـ50 ج للوحدة.
 *
 * ⚠️ الكسور بتتقطع لتحت في **الاتجاهين** (`Math.floor` على كل ناحية على حدة،
 * مش على الفرق). 9 سلبية و0 إيجابية = صفر خصم، مش «تقريبًا وحدة» — الموظف
 * ما يتخصمش على عتبة ما وصلهاش. ولو حسبنا الفرق الأول (9 − 0 = 9 ÷ 10 = 0)
 * كنا هنوصل لنفس النتيجة هنا، بس 19 سلبية و9 إيجابية كانت هتطلع وحدة واحدة
 * بدل وحدة (1 − 0)، والفرق بيكبر مع الأرقام.
 */
export function settleRatings(t: Pick<RatingTotals, 'positive' | 'negative'>): RatingSettlement {
  const positiveUnits = Math.floor(Math.max(0, t.positive) / RATINGS_PER_UNIT);
  const negativeUnits = Math.floor(Math.max(0, t.negative) / RATINGS_PER_UNIT);
  const netUnits = positiveUnits - negativeUnits;
  return {
    positiveUnits,
    negativeUnits,
    netUnits,
    amount: netUnits * UNIT_VALUE_EGP,
  };
}

/** نص السبب اللي بيظهر في بند المرتب. */
export function ratingEntryReason(t: RatingTotals, s: RatingSettlement): string {
  const dir = s.netUnits >= 0 ? 'مكافأة' : 'خصم';
  return `${dir} تقييم المحادثات: ${t.positive} إيجابي · ${t.negative} سلبي · ${t.neutral} محايد`
    + ` — صافي ${Math.abs(s.netUnits)} وحدة × ${UNIT_VALUE_EGP} ج`;
}

export const VERDICT_LABEL_AR: Record<RatingVerdict, string> = {
  positive: 'إيجابي',
  neutral: 'محايد',
  negative: 'سلبي',
};
