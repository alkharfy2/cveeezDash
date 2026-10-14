// هل رسالة العميل الجديدة دي تستاهل **الصوت العالي** عند المشاهد ده؟
//
// الصوت بقى ثانيتين وعالي، فمينفعش يرنّ على كل رسالة لكل واحد: 8 مودريتورز في أوضة واحدة
// كانوا هيسمعوا رسايل بعض طول اليوم. القاعدة: يرنّ لو المحادثة بتاعتي، أو لسه بلا صاحب
// (حد لازم يلقطها)، أو الـAI ماسكها (شغل شيفت الصبح). محادثة زميلي = ساكت، ولو هو
// مردّش فآلية التغطية/التصعيد هي اللي بتنبّه (push `whatsapp_escalation`).
//
// نقي بالكامل — بيعتمد على `isVisible` (حصرية + براند) و`ownerOf`، يعني نفس القاعدة اللي
// بتحكم القايمة في الإنبوكس، فمستحيل الصوت يرنّ على محادثة المشاهد مش شايفها.
import { isVisible, type Viewer } from '../inbox/conversation-access';
import { ownerOf, type OwnableConversation } from './ownership';

/** أقدم رسالة لسه تعتبر «جديدة» وقت وصول الـsnapshot. أي حاجة أقدم = تحميل صفحة/إزاحة نافذة الـ50، مش رسالة. */
export const FRESH_INBOUND_MS = 90_000;

interface DocLike { id: string; data(): Record<string, unknown> }
/** الشكل البنيوي اللي محتاجينه من `QuerySnapshot` — عشان الاختبار من غير Firestore. */
export interface UnreadSnapshotLike {
  metadata: { fromCache: boolean };
  docs: DocLike[];
  docChanges(): { type: 'added' | 'modified' | 'removed'; doc: DocLike }[];
}

/**
 * بيقرا snapshot الـ`unreadCount > 0` ويقول: هل وصلت رسالة جديدة تستاهل الصوت؟
 *
 * ⚠️ ثلاث فخاخ اتعالجت هنا (القديم كان بيقارن مجموع العدّاد بس):
 *  1. **أول snapshot** = خط الأساس بس. القديم كان بيرنّ عند فتح أي صفحة فيها unread.
 *  2. **snapshot من الكاش** بيحدّث الأساس من غير صوت، عشان رجوع الاتصال ما يطلعش صوت مزيّف.
 *  3. النافذة محدودة بـ50 محادثة: محادثة ممكن «تدخل» النافذة وهي عندها unread قديم. فالصوت
 *     بيطلب إن `lastMessageAt` يكون حديث (FRESH_INBOUND_MS) — الكتابة الواردة بتحدّث الاتنين مع بعض.
 *
 * بيرجّع الأساس الجديد، والمستدعي بيحتفظ بيه ويبعته في الاستدعاء الجاي (`null` = لسه ما اتحمّلش).
 */
export function detectInboundAlert(
  snap: UnreadSnapshotLike,
  seen: Map<string, number> | null,
  viewer: Viewer,
  channel: string,
  nowMs: number = Date.now(),
): { alert: boolean; seen: Map<string, number> } {
  const next = new Map<string, number>();
  for (const d of snap.docs) next.set(d.id, Number(d.data().unreadCount) || 0);
  if (seen === null || snap.metadata.fromCache) return { alert: false, seen: next };

  for (const change of snap.docChanges()) {
    if (change.type === 'removed') continue;
    const c = change.doc.data() as OwnableConversation & { brandId?: string | null; unreadCount?: number };
    const lastMs = (c.lastMessageAt?.seconds ?? 0) * 1000;
    if (!lastMs || nowMs - lastMs > FRESH_INBOUND_MS) continue;
    if (shouldSoundAlert(c, viewer, channel, seen.get(change.doc.id) ?? 0, Number(c.unreadCount) || 0)) {
      return { alert: true, seen: next };
    }
  }
  return { alert: false, seen: next };
}

export function shouldSoundAlert(
  conv: OwnableConversation & { brandId?: string | null },
  viewer: Viewer,
  channel: string,
  prevUnread: number,
  nextUnread: number,
): boolean {
  if (!(nextUnread > prevUnread)) return false;
  if (!isVisible(conv, viewer, channel)) return false;
  const owner = ownerOf({ ...conv, channel });
  return !owner || owner === viewer.uid || owner === 'AI';
}
