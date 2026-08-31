// ملكية المحادثة — المصدر **الوحيد** لسؤال «مين يشوف المحادثة دي ومين يستلمها».
//
// نقي بالكامل (مفيش Firestore ولا Admin SDK) عشان نفس الإجابة تطلع في تلات أماكن
// بتسأل نفس السؤال وكانت كل واحدة بتجاوب لوحدها: فلتر الإنبوكس في المتصفح، توزيع
// الرسايل الواردة على السيرفر، وكرون إعادة التوزيع.
//
// ── سياسة المالك (أغسطس 2026) ────────────────────────────────────────────────
// النظام القديم كان «شير»: كل مودريتور بيشوف كل المحادثات، وفيه سويتش اختياري
// اسمه «محادثاتي بس». النظام الجديد **حصري**:
//
//   1. المحادثة المعيّنة لمودريتور بتظهر **له هو بس**. مش سويتش — قاعدة.
//   2. أول ما العميل يشتري، المحادثة بتتقفل على المودريتور اللي باع (`ownerLocked`)
//      وعمرها ما تتعاد توزيعها تلقائيًا مهما حصل.
//   3. المحادثة اللي **لسه ما اشترتش** بتتحرر للتوزيع بعد ما صاحبها يقعد
//      OFFLINE_HANDOFF_MS من غير ما يكون أونلاين.
//   4. التحويل اليدوي هو الطريقة الوحيدة لنقل الملكية، وبيتسجّل مين حوّل لمين.
//
// ⚠️ حدود الحصرية دي: قواعد Firestore بتسمح لأي مودريتور يقرا مجموعة المحادثات كلها
// (`allow read: if isPiiReader()`), والاستعلام في الإنبوكس **غير مقيّد** عن قصد —
// النسخة المقيّدة اتجرّبت في يوليو 2026 واترجعت في نفس اليوم لأنها كانت بتخفي شغل
// الناس منهم (شوف التعليق الطويل في `src/app/dashboard/whatsapp/page.tsx`).
// يعني الحصرية هنا **تشغيلية**: بتحكم مين بيستلم، ومين بيشوف في الواجهة، ومين
// النظام بيبعتله. مودريتور فاتح devtools لسه يقدر يقرا. تقييد ده محتاج إعادة بناء
// الليسنر كله — قرار منفصل، مش حاجة الملف ده بيدّعي إنه عملها.

/** الأدوار اللي بتشوف كل المحادثات مهما كانت الملكية (إشراف ومحاسبة). */
const SUPERVISOR_ROLES: ReadonlySet<string> = new Set([
  'admin', 'team_leader', 'moderator_manager',
]);

/**
 * قد إيه المحادثة **غير المباعة** بتفضل محجوزة لصاحبها بعد ما يخرج.
 *
 * المالك طلب 30 ثانية الأول وعدّلها لـ5 دقايق (أغسطس 2026). الفرق مهم: 30 ثانية
 * أقل من وقت ما المودريتور يقفل التاب ويفتحه تاني أو يعدّي نفق، فكانت هتوزّع
 * محادثات وهو لسه شغال. و5 دقايق كمان بتقع تحت `OFFLINE_THRESHOLD_MS` (6 دقايق)
 * اللي النبضة بتعتبره «خرج» — فبنستنى الاتنين مع بعض (شوف `isReleasable`).
 */
export const OFFLINE_HANDOFF_MS = 5 * 60_000;

/** الحد الأدنى من حقول المحادثة المطلوبة هنا — شكل بنيوي مش نوع كامل. */
export interface OwnableConversation {
  assignedModerator?: string | null;
  /**
   * المودريتور اللي المحادثة **مقفولة** عليه بعد البيع. بيتساوي مع
   * `assignedModerator` وقت القفل، وبيفضل هو المرجع حتى لو حد لمس التعيين بعدين.
   */
  ownerModerator?: string | null;
  ownerLocked?: boolean;
  /** آخر مرة اتحوّلت فيها المحادثة يدويًا (لعرض «متحوّلة من … إلى …»). */
  transferredFrom?: string | null;
  transferredFromName?: string | null;
}

/** هوية اللي بيقرا. */
export interface Viewer {
  uid: string;
  role: string;
}

export function isSupervisor(role: string | null | undefined): boolean {
  return SUPERVISOR_ROLES.has(String(role ?? ''));
}

/** المالك الفعلي: القفل بعد البيع بيغلب التعيين الجاري. */
export function ownerOf(c: OwnableConversation): string | null {
  if (c.ownerLocked && c.ownerModerator) return c.ownerModerator;
  return c.assignedModerator || null;
}

/** محادثة مقفولة على صاحبها بعد بيع — ممنوع أي إعادة توزيع تلقائية عليها. */
export function isLocked(c: OwnableConversation): boolean {
  return c.ownerLocked === true && !!c.ownerModerator;
}

/**
 * هل المشاهد ده يشوف المحادثة دي؟
 *
 * القاعدة: المشرفين بيشوفوا كل حاجة · المحادثة بلا صاحب بتظهر للكل (عشان حد
 * يلقطها) · غير كده صاحبها بس.
 *
 * محادثات الـAI (`assignedModerator === 'AI'`) بتفضل ظاهرة للكل عن قصد: الـAI
 * بيشتغل 16:00–08:00 لوحده، واللي بيوصل بالليل هو بالظبط اللي شيفت الصبح لازم
 * يلقطه. لو خفيناها كنا هنخفي ~28% من الشغل الحي.
 */
export function canSeeConversation(c: OwnableConversation, v: Viewer): boolean {
  if (isSupervisor(v.role)) return true;
  const owner = ownerOf(c);
  if (!owner) return true;          // بلا صاحب — متاحة للّي يلقطها
  if (owner === 'AI') return true;  // الـAI بيسلّم لشيفت الصبح
  return owner === v.uid;
}

/**
 * هل ينفع النظام يعيد توزيع المحادثة دي دلوقتي؟
 *
 * بيحتاج **الاتنين** مع بعض: المحادثة مش مقفولة على مشتري، وصاحبها قعد بره
 * أكتر من مهلة التسليم. `lastSeenMs = 0` معناها عمره ما نبض — يعني بره فعلاً.
 *
 * الفصل بين ده وبين «أونلاين ولا لأ» مقصود: النبضة بتعتبره خرج بعد 6 دقايق،
 * وإحنا بنسيب المحادثة بعد 5. لو كنا بنيجي على «مش أونلاين» لوحدها، كنا هنوزّع
 * محادثة على أول نبضة ضايعة وهو قاعد بيكتب رد.
 */
export function isReleasable(
  c: OwnableConversation,
  ownerLastSeenMs: number,
  now: number = Date.now(),
): boolean {
  if (isLocked(c)) return false;
  const owner = ownerOf(c);
  if (!owner || owner === 'AI') return true;
  return now - ownerLastSeenMs >= OFFLINE_HANDOFF_MS;
}

/**
 * هل نبعت رسالة العميل دي لواتساب صاحب المحادثة؟
 *
 * بس لما تتحقق التلاتة: المحادثة مقفولة (يعني العميل مشتري فعلاً)، وصاحبها
 * **مش** أونلاين، والعميل هو اللي بعت. الشرط التاني هو اللي بيمنع إن مودريتور
 * قاعد على الداشبورد يتقصف واتساب على كل رسالة بيشوفها قدامه أصلاً.
 */
export function shouldRelayToOwner(
  c: OwnableConversation,
  ownerIsOnline: boolean,
): boolean {
  return isLocked(c) && !ownerIsOnline;
}
