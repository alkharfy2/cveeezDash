/**
 * أدوات ربط محادثة واتساب بمهمة موجودة (client SDK — للمودريتور/الأدمن/قائد الفريق).
 *
 * ده الاتجاه العكسي لـ `conversation-link.ts`: هناك بنختار محادثة لمهمة وقت
 * الإنشاء؛ هنا بنختار مهمة موجودة ونربطها بالمحادثة المفتوحة. الربط فعلياً
 * بيتخزّن على المهمة في حقل `conversationId` (= مُعرّف مستند المحادثة = رقم
 * العميل digits-only) عبر راوت السيرفر `/api/tasks/link-conversation` (Admin SDK)،
 * لأن المودريتور اللي بيتصفّح الإنبوكس مش بالضرورة هو الـmoderator المعيّن على المهمة.
 *
 * القراءة هنا client-side فقط (مسموحة للمودريتور حسب firestore.rules).
 */
import {
  collection,
  query,
  where,
  orderBy,
  limit as fsLimit,
  getDocs,
  type Firestore,
} from 'firebase/firestore';
import { buildPhoneVariants } from './conversation-link';

export interface TaskLite {
  id: string;
  taskId: string; // المُعرّف المعروض (#TASK-…)
  clientName: string;
  clientPhone: string;
  services: string; // ملخّص نوع الخدمة/الخدمات للعرض فقط
  status: string;
  createdAt: number; // ms epoch
}

function toMillis(v: unknown): number {
  const ts = v as { toMillis?: () => number } | undefined;
  return typeof ts?.toMillis === 'function' ? ts.toMillis() : 0;
}

/** يبني نص خدمة مختصر من حقل services (مصفوفة Service) بشكل دفاعي. */
function servicesLabel(data: Record<string, unknown>): string {
  const arr = data.services;
  if (Array.isArray(arr) && arr.length > 0) {
    const first = arr[0] as { type?: string } | undefined;
    const head = first?.type ? String(first.type) : '';
    if (!head) return '';
    return arr.length > 1 ? `${head} +${arr.length - 1}` : head;
  }
  return '';
}

function mapTask(d: { id: string; data: () => Record<string, unknown> }): TaskLite {
  const data = d.data();
  return {
    id: d.id,
    taskId: String(data.taskId || ''),
    clientName: String(data.clientName || ''),
    clientPhone: String(data.clientPhone || ''),
    services: servicesLabel(data),
    status: String(data.status || ''),
    createdAt: toMillis(data.createdAt),
  };
}

/**
 * يجيب أحدث المهام (مرتّبة بتاريخ الإنشاء تنازلياً) لملء قائمة الاختيار.
 * استعلام واحد عند فتح القائمة — مفيش real-time. يرجّع [] لو الصلاحيات ناقصة.
 */
export async function fetchRecentTasks(
  firestore: Firestore,
  max = 50,
): Promise<TaskLite[]> {
  try {
    const snap = await getDocs(
      query(collection(firestore, 'tasks'), orderBy('createdAt', 'desc'), fsLimit(max)),
    );
    return snap.docs.map(mapTask);
  } catch (err) {
    console.error('[task-link] fetchRecentTasks error:', err);
    return [];
  }
}

/**
 * يدوّر على مهمة مطابقة لرقم العميل (clientPhone ثم clientWhatsapp) — يُستخدم
 * لتلميح المطابقة التلقائية في القائمة. يرجّع أول تطابق أو null.
 */
export async function findTaskByPhone(
  firestore: Firestore,
  rawPhone: string,
): Promise<TaskLite | null> {
  const variants = buildPhoneVariants(rawPhone);
  if (variants.length === 0) return null;

  try {
    const tasksRef = collection(firestore, 'tasks');
    const snap = await getDocs(query(tasksRef, where('clientPhone', 'in', variants)));
    if (!snap.empty) return mapTask(snap.docs[0]);
    const snap2 = await getDocs(query(tasksRef, where('clientWhatsapp', 'in', variants)));
    if (!snap2.empty) return mapTask(snap2.docs[0]);
    return null;
  } catch (err) {
    console.error('[task-link] findTaskByPhone error:', err);
    return null;
  }
}
