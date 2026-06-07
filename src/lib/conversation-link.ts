/**
 * أدوات ربط المهمة بمحادثة واتساب (client SDK — للمودريتور/الأدمن/قائد الفريق).
 *
 * ملاحظة جوهرية: مستند المحادثة في `whatsapp_conversations` مُعرّفه = رقم العميل
 * (digits-only)، وده نفس الرقم اللي بيُرسل عليه `task-send`. فالربط فعلياً بيخزّن
 * رقم واتساب العميل كـ conversationId.
 */
import {
  collection,
  query,
  where,
  orderBy,
  limit as fsLimit,
  getDocs,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';

export interface ConversationLite {
  id: string;
  clientName: string;
  clientPhone: string;
  lastMessage: string;
  lastMessageAt: number; // ms epoch
}

/**
 * صيغ مختلفة لرقم الهاتف عشان نطابقها بمستندات المحادثات (نفس منطق صفحة تفاصيل المهمة).
 * Firestore `in` بيقبل حتى 10 قيم.
 */
export function buildPhoneVariants(rawPhone: string): string[] {
  const phone = (rawPhone || '').replace(/[^0-9]/g, '');
  if (!phone) return [];

  const vars = new Set<string>();
  vars.add(phone);
  vars.add(`+${phone}`);
  if (phone.startsWith('0')) vars.add(phone.substring(1));
  const stripped = phone.startsWith('0') ? phone.substring(1) : phone;
  if (!stripped.startsWith('20')) {
    vars.add(`20${stripped}`);
    vars.add(`+20${stripped}`);
  }
  if (phone.length > 10) {
    const local = phone.substring(phone.length - 10);
    vars.add(local);
    vars.add(`0${local}`);
  }
  return Array.from(vars).slice(0, 10);
}

function toMillis(v: unknown): number {
  const ts = v as { toMillis?: () => number } | undefined;
  return typeof ts?.toMillis === 'function' ? ts.toMillis() : 0;
}

/**
 * يدوّر على محادثة إنبوكس مطابقة لرقم العميل. يرجّع أول تطابق أو null.
 * يُستخدم للمطابقة التلقائية عند الحفظ (بوابة الإلزام تقبل التطابق التلقائي).
 */
export async function findConversationByPhone(
  firestore: Firestore,
  rawPhone: string,
): Promise<ConversationLite | null> {
  const variants = buildPhoneVariants(rawPhone);
  if (variants.length === 0) return null;

  try {
    const snap = await getDocs(
      query(collection(firestore, 'whatsapp_conversations'), where('clientPhone', 'in', variants)),
    );
    if (snap.empty) return null;
    const d = snap.docs[0];
    const data = d.data() as Record<string, unknown>;
    return {
      id: d.id,
      clientName: String(data.clientName || ''),
      clientPhone: String(data.clientPhone || d.id),
      lastMessage: String(data.lastMessage || ''),
      lastMessageAt: toMillis(data.lastMessageAt),
    };
  } catch (err) {
    // صلاحيات غير كافية (مثلاً مدير) → نرجّع null بدل ما نكسر الفورم
    console.error('[conversation-link] findConversationByPhone error:', err);
    return null;
  }
}

/**
 * يجيب محادثات النهاردة (آخر رسالة من بداية اليوم) مرتّبة بالأحدث.
 * يُستخدم لملء القائمة المنسدلة عند إنشاء المهمة.
 */
export async function fetchTodayConversations(
  firestore: Firestore,
  max = 50,
): Promise<ConversationLite[]> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);

  try {
    const snap = await getDocs(
      query(
        collection(firestore, 'whatsapp_conversations'),
        where('lastMessageAt', '>=', Timestamp.fromDate(start)),
        orderBy('lastMessageAt', 'desc'),
        fsLimit(max),
      ),
    );
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        id: d.id,
        clientName: String(data.clientName || ''),
        clientPhone: String(data.clientPhone || d.id),
        lastMessage: String(data.lastMessage || ''),
        lastMessageAt: toMillis(data.lastMessageAt),
      };
    });
  } catch (err) {
    console.error('[conversation-link] fetchTodayConversations error:', err);
    return [];
  }
}
