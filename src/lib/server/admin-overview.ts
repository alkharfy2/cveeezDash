/**
 * الصفحة الرئيسية للأدمن — كانت بتفتح 4 listeners حيّة على `tasks` كلها (2,600 مستند)
 * و`clients` و`invoices` و`users` مع كل فتح (~4,000 قراءة + إعادة دفع مع أي كتابة).
 * هنا نفس الأرقام بالظبط من:
 *   - aggregates (count/sum/avg) لكل رقم «كل الوقت» — القراءة تتحسب لكل 1000 مستند مش لكل مستند
 *   - استعلامات محدودة: مهام الشهر الحالي (التوقّع + أرقام اليوم)، المهام المفتوحة (المتأخر)،
 *     المكتملة الشهر ده (إيراد الشهر)، الفواتير (13 مستند)، أحدث 5 مستخدمين، المصممين
 *   - 6 شهور للرسوم: count + 3 sums لكل شهر بالفهرس الموجود tasks(createdAt, financialPaid, financialRemaining, financialTotal)
 *
 * ملاحظة فهارس (اتقاست على الإنتاج): sum على حقل واحد مع range على createdAt بيطلب فهرس
 * (createdAt, financialPaid) لوحده — الفهرس الرباعي بيخدم الـ 3 sums مع بعض بس. عشان كده
 * كل sum هنا بيطلب الحقول التلاتة.
 */
import { Timestamp, AggregateField, type Firestore, type Query } from 'firebase-admin/firestore';
import { businessStartOfDayMs, businessStartOfDayMsForYmd, businessYmd } from '@/lib/tz';
import { effectiveDueMs } from '@/lib/sla';
import type { Service } from '@/lib/types';

export type TaskStatus = 'new' | 'in_progress' | 'submitted' | 'to_review' | 'revision' | 'rejected' | 'done' | 'cancelled';
const STATUSES: TaskStatus[] = ['new', 'in_progress', 'submitted', 'to_review', 'revision', 'rejected', 'done', 'cancelled'];
const OPEN: TaskStatus[] = ['new', 'in_progress', 'submitted', 'to_review', 'revision'];
const CLOSED_NOT_DONE: TaskStatus[] = ['cancelled', 'rejected'];

export interface LiteTask {
  id: string; taskId: string; clientName: string; status: string; priority: string;
  createdAtMs: number;
  /** نفس effectiveDueMs بتاع قايمة المهام (لينكدإن = taskDate + 10 أيام) عشان «متأخرة» هنا تساوي هناك */
  dueDateMs: number; financialTotal: number; financialPaid: number; financialRemaining: number;
  hasLinkedPayment: boolean;
}
export interface MonthBucket { ym: string; label: string; tasks: number; total: number; paid: number; remaining: number; clients: number }
export interface DesignerRow { uid: string; name: string; total: number; done: number; inProgress: number; pending: number }

export interface AdminOverview {
  generatedAt: number;
  /** حدود القاهرة اللي الصفحة بتفلتر بيها (بدل ما كل متصفح يحسب «النهارده» بتوقيته) */
  bounds: { windowStartMs: number; monthStartMs: number; todayStartMs: number; yesterdayStartMs: number };
  users: { total: number; designers: number; moderators: number; clients: number; recent: Array<{ id: string; name: string; role: string; email: string; createdAtMs: number }> };
  tasks: {
    total: number;
    byStatus: Record<TaskStatus, number>;
    /** مجموع المدفوع على المهام المكتملة (كل الوقت) = مدفوع الكل − مدفوع المفتوحة − مدفوع الملغية/المرفوضة */
    revenueDoneAllTime: number;
    /** المهام اللي اتقفلت done الشهر ده (completedAt) — إيراد الشهر بالتعريف القديم */
    completedThisMonth: { count: number; paid: number };
  };
  feedback: { count: number; avg: number; excellent: number; good: number; poor: number; byModerator: Array<{ name: string; avg: number; count: number }> };
  windowTasks: LiteTask[];  // createdAt >= min(أول الشهر, أمبارح) — الهدف الشهري + أرقام اليوم/أمبارح
  openTasks: LiteTask[];    // status in OPEN — للمتأخر
  recentTasks: LiteTask[];  // أحدث 5
  invoices: Array<{ id: string; status: string; total: number; paidAmount: number; remainingAmount: number; issueDateMs: number; paidDateMs: number }>;
  monthly: MonthBucket[];   // آخر 6 شهور، الأقدم الأول
  designers: DesignerRow[];
}

const num = (v: unknown) => Number(v) || 0;
function toMs(v: unknown): number {
  const t = v as { toMillis?: () => number; seconds?: number; _seconds?: number } | null | undefined;
  if (!t) return 0;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  if (typeof v === 'string' || typeof v === 'number') { const d = new Date(v).getTime(); return Number.isFinite(d) ? d : 0; }
  return 0;
}
const lite = (id: string, t: Record<string, unknown>): LiteTask => ({
  id, taskId: String(t.taskId || id), clientName: String(t.clientName || ''), status: String(t.status || ''), priority: String(t.priority || ''),
  createdAtMs: toMs(t.createdAt), dueDateMs: effectiveDueMs({ dueDate: t.dueDate, taskDate: t.taskDate, services: t.services as Service[] | undefined }) ?? 0,
  financialTotal: num(t.financialTotal), financialPaid: num(t.financialPaid), financialRemaining: num(t.financialRemaining),
  hasLinkedPayment: !!t.linkedSmsPaymentId,
});
const TASK_FIELDS = ['taskId', 'clientName', 'status', 'priority', 'createdAt', 'dueDate', 'financialTotal', 'financialPaid', 'financialRemaining', 'linkedSmsPaymentId'];
// المفتوحة بس محتاجة الموعد الفعلي (لينكدإن = taskDate + 10 أيام) — services مصفوفة تقيلة نسبيًا
const OPEN_FIELDS = [...TASK_FIELDS, 'taskDate', 'services'];
const MONEY_SUMS = { total: AggregateField.sum('financialTotal'), paid: AggregateField.sum('financialPaid'), remaining: AggregateField.sum('financialRemaining') };

async function count(q: Query): Promise<number> { return (await q.count().get()).data().count; }

export async function buildAdminOverview(db: Firestore, nowMs = Date.now()): Promise<AdminOverview> {
  const tasks = db.collection('tasks');
  const ym = businessYmd(nowMs).slice(0, 7);
  const monthStart = businessStartOfDayMsForYmd(`${ym}-01`);
  const todayStart = businessStartOfDayMs(nowMs);
  // مش «−24 ساعة»: يوم تغيير التوقيت الصيفي طوله 23 أو 25 ساعة، وطرح يوم كامل كان يرجّع يومين.
  const yesterdayStart = businessStartOfDayMs(todayStart - 1);
  // أول الشهر «أمبارح» يبقى في الشهر اللي فات — النافذة لازم تشمله عشان مقارنة «عن أمبارح» ما تطلعش صفر
  const windowStart = Math.min(monthStart, yesterdayStart);

  // آخر 6 شهور (القاهرة)
  const months: Array<{ ym: string; start: number; end: number }> = [];
  {
    const [y, m] = ym.split('-').map(Number);
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(y, m - 1 - i, 1));
      const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const n = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
      const nk = `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}`;
      months.push({ ym: k, start: businessStartOfDayMsForYmd(`${k}-01`), end: businessStartOfDayMsForYmd(`${nk}-01`) });
    }
  }

  const [
    totalTasks, statusCounts, paidAll, closedNotDoneSnap, completedMonthSnap, feedback,
    usersDesigners, usersModerators, usersTotal, clientsCount, recentUsersSnap, designersSnap,
    windowSnap, openSnap, recentSnap, invoicesSnap, monthlyBuckets,
  ] = await Promise.all([
    count(tasks),
    Promise.all(STATUSES.map((s) => count(tasks.where('status', '==', s)))),
    // مدفوع المكتملة = مدفوع الكل (aggregate بالفهرس الرباعي) − مدفوع المفتوحة (51 مستند عندنا أصلًا)
    // − مدفوع الملغية/المرفوضة (~20 مستند). sum مباشر على status==done كان هيحتاج فهرس جديد.
    tasks.where('createdAt', '>=', Timestamp.fromMillis(0)).aggregate(MONEY_SUMS).get().then((r) => num(r.data().paid)),
    tasks.where('status', 'in', CLOSED_NOT_DONE).select('financialPaid', 'createdAt').get(),
    // إيراد الشهر بالتعريف القديم: done + completedAt في الشهر (فهرس status+completedAt موجود؛ ~130 مستند)
    tasks.where('status', '==', 'done').where('completedAt', '>=', Timestamp.fromMillis(monthStart)).select('financialPaid').get(),
    (async () => {
      const rated = tasks.where('clientFeedback.rating', '>', 0);
      const [all, excellent, poor, ratedSnap] = await Promise.all([
        rated.aggregate({ n: AggregateField.count(), avg: AggregateField.average('clientFeedback.rating') }).get(),
        count(tasks.where('clientFeedback.rating', '>=', 5)),
        count(tasks.where('clientFeedback.rating', '>', 0).where('clientFeedback.rating', '<', 3)),
        // المُقيَّمة بس (مش كل المهام) عشان متوسط كل مودريتور — العدد صغير جدًا
        rated.select('moderatorId', 'clientFeedback').get(),
      ]);
      const n = num(all.data().n);
      const byMod = new Map<string, { total: number; count: number }>();
      for (const d of ratedSnap.docs) {
        const x = d.data();
        const key = String(x.moderatorId || 'unknown');
        const cur = byMod.get(key) || { total: 0, count: 0 };
        cur.total += num((x.clientFeedback as { rating?: unknown } | undefined)?.rating);
        cur.count += 1;
        byMod.set(key, cur);
      }
      const ids = [...byMod.keys()].filter((k) => k !== 'unknown');
      const names = new Map<string, string>();
      if (ids.length) {
        const docs = await db.getAll(...ids.map((id) => db.collection('users').doc(id)), { fieldMask: ['name'] });
        for (const d of docs) if (d.exists) names.set(d.id, String(d.data()?.name || ''));
      }
      const byModerator = [...byMod.entries()]
        .map(([id, m]) => ({ name: names.get(id) || 'غير محدد', avg: Math.round((m.total / m.count) * 10) / 10, count: m.count }))
        .sort((a, b) => b.avg - a.avg);
      return { count: n, avg: n ? Math.round(num(all.data().avg) * 10) / 10 : 0, excellent, poor, good: Math.max(0, n - excellent - poor), byModerator };
    })(),
    count(db.collection('users').where('role', '==', 'designer')),
    count(db.collection('users').where('role', '==', 'moderator')),
    count(db.collection('users')),
    count(db.collection('clients')),
    db.collection('users').orderBy('createdAt', 'desc').limit(5).select('name', 'role', 'email', 'createdAt').get(),
    db.collection('users').where('role', '==', 'designer').select('name', 'email').get(),
    tasks.where('createdAt', '>=', Timestamp.fromMillis(windowStart)).select(...TASK_FIELDS).get(),
    tasks.where('status', 'in', OPEN).select(...OPEN_FIELDS).get(),
    tasks.orderBy('createdAt', 'desc').limit(5).select(...TASK_FIELDS).get(),
    db.collection('invoices').select('status', 'total', 'paidAmount', 'remainingAmount', 'issueDate', 'paidDate').get(),
    Promise.all(months.map(async (mo) => {
      const s = Timestamp.fromMillis(mo.start), e = Timestamp.fromMillis(mo.end);
      const [agg, clients] = await Promise.all([
        tasks.where('createdAt', '>=', s).where('createdAt', '<', e).aggregate({ n: AggregateField.count(), ...MONEY_SUMS }).get(),
        count(db.collection('clients').where('createdAt', '>=', s).where('createdAt', '<', e)),
      ]);
      const d = agg.data();
      const [yy, mm] = mo.ym.split('-').map(Number);
      return {
        ym: mo.ym, label: new Date(Date.UTC(yy, mm - 1, 15)).toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short' }),
        tasks: num(d.n), total: num(d.total), paid: num(d.paid), remaining: num(d.remaining), clients,
      } as MonthBucket;
    })),
  ]);

  // كل المصممين (زي الرسم القديم — كان بياخد كل user بدور designer): 4 عدّادات لكل واحد، فهرس designerId+status موجود
  const designers: DesignerRow[] = await Promise.all(designersSnap.docs.map(async (d) => {
    const base = tasks.where('designerId', '==', d.id);
    const [total, done, inProgress, pending] = await Promise.all([
      count(base), count(base.where('status', '==', 'done')), count(base.where('status', '==', 'in_progress')), count(base.where('status', '==', 'new')),
    ]);
    return { uid: d.id, name: String(d.data().name || d.data().email || d.id), total, done, inProgress, pending };
  }));

  const byStatus = Object.fromEntries(STATUSES.map((s, i) => [s, statusCounts[i]])) as Record<TaskStatus, number>;
  const openTasks = openSnap.docs.map((d) => lite(d.id, d.data()));
  const sumPaid = (rows: Array<{ financialPaid: number }>) => rows.reduce((a, r) => a + r.financialPaid, 0);
  // الطرح لازم يكون على نفس المجتمع بتاع الـ aggregate (اللي ليه createdAt) — مستند من غيره ما دخلش في paidAll أصلًا.
  const revenueDoneAllTime = paidAll
    - sumPaid(openTasks.filter((t) => t.createdAtMs > 0))
    - sumPaid(closedNotDoneSnap.docs.filter((d) => toMs(d.data().createdAt) > 0).map((d) => ({ financialPaid: num(d.data().financialPaid) })));
  let completedPaid = 0;
  for (const d of completedMonthSnap.docs) completedPaid += num(d.data().financialPaid);

  return {
    generatedAt: nowMs,
    bounds: { windowStartMs: windowStart, monthStartMs: monthStart, todayStartMs: todayStart, yesterdayStartMs: yesterdayStart },
    users: {
      total: usersTotal, designers: usersDesigners, moderators: usersModerators, clients: clientsCount,
      recent: recentUsersSnap.docs.map((d) => ({ id: d.id, name: String(d.data().name || ''), role: String(d.data().role || ''), email: String(d.data().email || ''), createdAtMs: toMs(d.data().createdAt) })),
    },
    tasks: {
      total: totalTasks, byStatus, revenueDoneAllTime,
      completedThisMonth: { count: completedMonthSnap.size, paid: completedPaid },
    },
    feedback,
    windowTasks: windowSnap.docs.map((d) => lite(d.id, d.data())),
    openTasks,
    recentTasks: recentSnap.docs.map((d) => lite(d.id, d.data())),
    invoices: invoicesSnap.docs.map((d) => { const x = d.data(); return { id: d.id, status: String(x.status || ''), total: num(x.total), paidAmount: num(x.paidAmount), remainingAmount: num(x.remainingAmount), issueDateMs: toMs(x.issueDate), paidDateMs: toMs(x.paidDate) }; }),
    monthly: monthlyBuckets,
    designers: designers.sort((a, b) => b.total - a.total),
  };
}
