// أرشفة المحادثة بدل مسحها (قاعدة المالك، أكتوبر 2026 — DASHBOARD_V2_PLAN.md ق32).
//
// المحادثة ورسايلها بيفضلوا موجودين زي ما هم. الأرشفة بتخفيها من الإنبوكس بس، ولو العميل
// بعت رسالة جديدة **بعد** الأرشفة بترجع تظهر لوحدها — من غير ما نحتاج نلمس مسارات الحفظ.
// البحث بالرقم بيلاقيها دايمًا. دالة نقية بتشتغل في المتصفح والسيرفر.

type TimestampLike = { toMillis?: () => number; seconds?: number } | null | undefined;

function toMs(t: TimestampLike): number {
  if (!t) return 0;
  if (typeof t.toMillis === 'function') return t.toMillis();
  return typeof t.seconds === 'number' ? t.seconds * 1000 : 0;
}

/** المحادثة مؤرشفة ومفيش رسالة جديدة من وقت الأرشفة → تتخبى من القايمة. */
export function isHiddenByArchive(c: { archivedAt?: TimestampLike; lastMessageAt?: TimestampLike }): boolean {
  const archivedMs = toMs(c.archivedAt);
  if (!archivedMs) return false;
  return toMs(c.lastMessageAt) <= archivedMs;
}
