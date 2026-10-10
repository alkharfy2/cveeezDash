import { AggregateField, Filter, Timestamp, type Firestore, type Query, type QuerySnapshot } from 'firebase-admin/firestore';
import type { Operator } from '../../api-auth';
import { can } from '../../access/capabilities';
import { businessYmd, businessStartOfDayMsForYmd } from '../../tz';
import { cycleBounds, cycleKeyFor, nextYmd } from '../cycle';
import { statementCollected, statementDuplicates, taskCollected, orderCollected, moneyMillis } from '../statement-money';
import { aggregateToday, type TodayDaily, type Decision, type TodayPayload, type SourceAvailability } from '../today-aggregations';
import { todayScope } from './today-api';
import { getLivePresenceSnapshot, type LivePresenceSnapshot } from '../../moderators/live-snapshot';
import { classifyTodayPresence } from '../../moderators/presence-classify';

// Catch at the source boundary so one failed query cannot reject the screen.
export function createTodaySourceLoader(log: (source: string, error: unknown) => void = (source, error) => console.error('[today:' + source + ']', error)) {
  const sources: Record<string, SourceAvailability> = {};
  async function load<T>(name: string, loader: () => Promise<T>, fallback: T): Promise<T> {
    try {
      const value = await loader();
      sources[name] = { available: true };
      return value;
    } catch (error) {
      sources[name] = { available: false, reason: 'source_failed' };
      log(name, error);
      return fallback;
    }
  }
  return { sources, load };
}

const CONVERSATIONS = ['whatsapp_conversations', 'sales_whatsapp_conversations', 'gateway_conversations', 'messenger_conversations'];
const WAITING_WINDOW_MS = 24 * 60 * 60 * 1000;
// Same aggregate shape as admin-overview's monthly buckets, so it rides the already-deployed
// (createdAt, financialPaid, financialRemaining, financialTotal) index — no new index, any task volume.
const MONEY_SUMS = { n: AggregateField.count(), total: AggregateField.sum('financialTotal'), paid: AggregateField.sum('financialPaid'), remaining: AggregateField.sum('financialRemaining') };
// Bounds the small exact-read sets (cycle orders, cancelled tasks, duplicate candidates); over it → «—», never a partial sum.
const MONEY_CAP = 150;
type Bounds = { startMs: number; endMs: number };
type Load = ReturnType<typeof createTodaySourceLoader>['load'];

export function phoneVariants(raw: unknown): string[] {
  const local = String(raw ?? '').replace(/[^0-9]/g, '').replace(/^00/, '').replace(/^20(?=1\d{9}$)/, '0');
  if (!/^01\d{9}$/.test(local)) return raw ? [String(raw)] : [];
  const n = local.slice(1);
  return [local, '20' + n, '+20' + n, '0020' + n];
}

// Statement basis (tasks by createdAt, orders by verified payments) without reading every task:
// team = aggregate sum − cancelled − task/order duplicates; personal = the moderator's own tasks.
async function loadMoney(db: Firestore, load: Load, cycle: Bounds, day: Bounds, uid?: string): Promise<{ cycle: number | null; today: number | null; orders: QuerySnapshot | null }> {
  const tasks = db.collection('tasks');
  const range = (q: Query, b: Bounds) => q.where('createdAt', '>=', new Date(b.startMs)).where('createdAt', '<', new Date(b.endMs));
  const within = (v: unknown, b: Bounds) => { const ms = moneyMillis(v); return ms >= b.startMs && ms < b.endMs; };
  const orders = await load('orders', () => db.collection('orders').where('updatedAt', '>=', new Date(cycle.startMs)).limit(MONEY_CAP + 1).get(), null);
  const none = { cycle: null, today: null, orders };
  if (orders == null || orders.size > MONEY_CAP) return none;
  if (uid) {
    // orderBy matches the deployed (moderatorId, createdAt DESC) index.
    const own = await load('tasks', () => range(tasks.where('moderatorId', '==', uid), cycle).orderBy('createdAt', 'desc').limit(MONEY_CAP + 1).get(), null);
    if (own == null || own.size > MONEY_CAP) return none;
    return { cycle: statementCollected(own, orders, cycle, uid), today: statementCollected(own, orders, day, uid, cycle), orders };
  }
  const phones = [...new Set(orders.docs.filter(o => orderCollected(o.data(), cycle.startMs, cycle.endMs) > 0).flatMap(o => phoneVariants(o.data().customer?.phone)))];
  const chunks: string[][] = [];
  for (let i = 0; i < phones.length; i += 30) chunks.push(phones.slice(i, i + 30));
  const [cycleAgg, dayAgg, cancelled, matches] = await Promise.all([
    load('tasks', () => range(tasks, cycle).aggregate(MONEY_SUMS).get(), null),
    load('tasks:today', () => range(tasks, day).aggregate(MONEY_SUMS).get(), null),
    load('tasks:cancelled', () => range(tasks.where('status', '==', 'cancelled'), cycle).limit(MONEY_CAP + 1).get(), null),
    load('tasks:duplicates', () => Promise.all(chunks.map(c => tasks.where('clientPhone', 'in', c).limit(MONEY_CAP + 1).get())), null),
  ]);
  if (!cycleAgg || !dayAgg || !cancelled || cancelled.size > MONEY_CAP || !matches || matches.some(m => m.size > MONEY_CAP)) return none;
  const byId = new Map(matches.flatMap(m => m.docs).filter(d => within(d.data().createdAt, cycle)).map(d => [d.id, d] as const));
  const matched = { docs: [...byId.values()] };
  const { excludedTasks } = statementDuplicates(matched, orders, cycle);
  const total = (paid: unknown, b: Bounds) => {
    const minus = cancelled.docs.filter(d => within(d.data().createdAt, b)).reduce((s, d) => s + Math.max(0, Number(d.data().financialPaid) || 0), 0)
      + matched.docs.filter(d => excludedTasks.has(d.id) && within(d.data().createdAt, b)).reduce((s, d) => s + taskCollected(d.data()), 0);
    return Math.max(0, (Number(paid) || 0) - minus) + orders.docs.reduce((s, d) => s + orderCollected(d.data(), b.startMs, b.endMs), 0);
  };
  return { cycle: total(cycleAgg.data().paid, cycle), today: total(dayAgg.data().paid, day), orders };
}
// 7 days × every staff member with activity + the team rows. 71 was hit on a normal day (≈10 people × 7),
// which made first reply «—» for everyone; the cap only guards a runaway read.
const DAILY_CAP = 200;
// Expected admin cold Today read: ~209 billed reads = ≈80 daily (cap 200) + 16 statements + 4 oldest
// + 1 reconciliation + 1 auth + ~80 money/strip docs (e.g. 30 orders, 5 cancelled,
// 5 duplicate candidates, 40 tasks today) + ~26 count/aggregate minimum charges.
// Presence/names reuse the live board's users cache + presence listener (no activities listener):
// a cold process pays ~20 user docs + ~20 presence docs + 1 cached shift-config doc once.
// Hard document caps exceed the expected estimate: 200 + 16 + 4 + 1 + 3*151
// + at most 20 duplicate-phone chunks*151. Overflow returns unknown sales, never partial sums.
// count() costs ceil(index entries / 1000), at least one; it is not a fixed one-read guarantee.
export async function loadToday(db: Firestore, viewer: Operator, now: number, deps: {
  snapshot?: () => Promise<LivePresenceSnapshot>;
} = {}): Promise<TodayPayload & { sources: Record<string, SourceAvailability> }> {
  const { sources, load } = createTodaySourceLoader();
  const scope = todayScope(viewer), team = scope === 'team';
  const access = viewer.access ?? viewer;
  const today = businessYmd(now), cycle = cycleKeyFor(now), bounds = cycleBounds(cycle);
  const uid = team ? undefined : viewer.uid;
  const count = async (q: Query) => (await q.count().get()).data().count;
  const waitingRows = await Promise.all(CONVERSATIONS.map(async collection => {
    const base = db.collection(collection).where('status', '==', 'active').where('lastMessageDirection', '==', 'inbound');
    // AI may hold a thread with a human uid; assignedToAi is authoritative where present.
    const human = team
      ? base.where('assignedModerator', 'not-in', ['AI', '']).where('assignedToAi', '==', false)
      : base.where('assignedModerator', '==', viewer.uid).where('assignedToAi', '==', false);
    // Keep older unanswered human threads visible as an independent count.
    const recent = human.where('lastMessageAt', '>=', Timestamp.fromMillis(now - WAITING_WINDOW_MS));
    // not-in excludes null/missing owners; separate AI/unassigned counts avoid human double-counting.
    const [waiting, older, oldest, aiAssigned, unassigned] = await Promise.all([
      load(collection + ':waiting', () => count(recent), 0),
      load(collection + ':older', () => count(human.where('lastMessageAt', '<', Timestamp.fromMillis(now - WAITING_WINDOW_MS))), 0),
      load(collection + ':oldest', () => recent.orderBy('lastMessageAt', 'asc').limit(1).get(), null),
      team ? load(collection + ':aiAssigned', () => count(base.where('assignedToAi', '==', true)), 0) : Promise.resolve(0),
      team ? load(collection + ':unassigned', () => count(base.where('assignedModerator', '==', null).where('assignedToAi', '==', false)), 0) : Promise.resolve(0),
    ]);
    return { waiting, older, unassigned, oldest: oldest && oldest.docs.length ? moneyMillis(oldest.docs[0].data().lastMessageAt) : null, ai: aiAssigned };
  }));
  let daily: Query = db.collection('kpi_daily').where('ymd', '>=', nextYmd(today, -6)).where('ymd', '<=', today);
  if (uid) daily = daily.where('uid', '==', uid);
  const todayBounds = { startMs: businessStartOfDayMsForYmd(today), endMs: businessStartOfDayMsForYmd(nextYmd(today)) };
  const statements = db.collection('payroll_statements').where('cycleKey', '==', cycle);
  const [days, money, cards, snapshot, openTasks, pendingSwaps] = await Promise.all([
    load('daily', () => daily.limit(DAILY_CAP).get(), null),
    loadMoney(db, load, bounds, todayBounds, uid),
    load('scores', () => statements.limit(16).get(), null),
    team ? load<LivePresenceSnapshot | null>('people', deps.snapshot ?? getLivePresenceSnapshot, null) : Promise.resolve(null),
    uid ? load('openTasks', () => count(db.collection('tasks').where('moderatorId', '==', uid)
      .where('status', 'in', ['new', 'in_progress', 'revision']).where('dueDate', '<=', new Date(todayBounds.endMs - 1))), 0) : Promise.resolve(0),
    uid ? load('pendingSwaps', () => count(db.collection('shift_swaps').where('colleagueUid', '==', uid).where('status', '==', 'pending')), 0) : Promise.resolve(0),
  ]);
  const salesByUid = team ? await load('strip', async () => {
    // One exact today task read for every moderator; orders are the same bounded cycle read as money.
    const tasks = await db.collection('tasks').where('createdAt', '>=', new Date(todayBounds.startMs))
      .where('createdAt', '<', new Date(todayBounds.endMs)).limit(MONEY_CAP + 1).get();
    const exact = tasks.size <= MONEY_CAP && money.orders != null && money.orders.size <= MONEY_CAP;
    return Object.fromEntries((snapshot?.rows ?? []).map(row => [row.uid, exact
      ? statementCollected(tasks, money.orders!, todayBounds, row.uid, bounds) : null]));
  }, {} as Record<string, number | null>) : undefined;
  const decisions: Decision[] = [];
  const rules = [
    ['finance.verifyPayments', 'دفعات مستنية تأكيد', '/dashboard/unverified-payments', db.collection('tasks').where(Filter.or(Filter.where('paymentVerificationStatus', '==', 'pending'), Filter.where('paymentVerified', '==', false)))],
    ['orders.manageStatus', 'طلبات مستنية تأكيد', '/dashboard/orders', db.collection('orders').where('status', '==', 'ordered')],
    ['orders.manageStatus', 'مرتجعات الدورة', '/dashboard/orders', db.collection('orders').where('status', '==', 'returned').where('createdAt', '>=', new Date(bounds.startMs)).orderBy('createdAt', 'desc')],
    ['attendance.requests', 'طلبات إجازة', '/dashboard/attendance/requests', db.collection('leave_requests').where('status', '==', 'pending')],
    ['pr.approve', 'اتفاقيات مستنية موافقة', '/dashboard/pr?pending=1', db.collection('pr_contacts').where('agreement.status', '==', 'pending')],
    ['shifts.manage', 'طلبات تبديل شيفت', '/dashboard/attendance/swaps', db.collection('shift_swaps').where('status', '==', 'pending')],
    ['settings.whatsapp', 'أرقام واتساب فاصلة', '/dashboard/whatsapp/numbers', db.collection('gateway_sessions').where('status', 'in', ['SCAN_QR_CODE', 'FAILED', 'STOPPED'])],
  ] as const;
  if (team) {
    const items = await Promise.all(rules.filter(([cap]) => can(access, cap)).map(async ([, label, href, q]) => {
      const source = href === '/dashboard/orders' ? href + ':' + label : href;
      const value = await load(source, () => count(q), 0);
      return { label, href, count: value, availability: sources[source] };
    }));
    decisions.push(...items);
    if (can(access, 'ledger.view')) {
      const log = await load('ledger', () => db.collection('ledger_reconciliation').doc(nextYmd(today, -1)).get(), null);
      if (log == null) decisions.push({ label: 'فروق مراجعة أمس', count: 0, href: '/dashboard/finance/ledger', availability: sources.ledger });
      if (log?.exists) decisions.push({ label: 'فروق مراجعة أمس', count: log.data()?.mismatches?.length ?? 0, href: '/dashboard/finance/ledger' });
    }
  }
  const oldest = waitingRows.map(r => r.oldest).filter((v): v is number => v != null && Number.isFinite(v));
  const payload = aggregateToday({
    now, scope, days: days?.docs.map(d => d.data() as TodayDaily) ?? [], dailyComplete: days != null && days.size < DAILY_CAP,
    waiting: waitingRows.reduce((s, r) => s + r.waiting, 0),
    olderWaiting: waitingRows.reduce((s, r) => s + r.older, 0),
    unassigned: team ? waitingRows.reduce((s, r) => s + r.unassigned, 0) : null, oldestMs: oldest.length ? Math.min(...oldest) : null,
    online: snapshot ? snapshot.rows.filter(row => ['online', 'idle'].includes(classifyTodayPresence(row, now))).length : null,
    aiWaiting: team ? waitingRows.reduce((s, r) => s + r.ai, 0) : null,
    collectedToday: money.today,
    cycleCollected: money.cycle,
    scores: cards != null && cards.size < 16 ? cards.docs.filter(d => team || d.data().uid === uid)
      .map(d => d.data().snapshot?.kpi?.score).filter((v): v is number => typeof v === 'number') : [],
    viewerUid: uid, people: snapshot?.rows, salesByUid, openTasks, pendingSwaps,
    statements: cards != null && cards.size < 16 ? cards.docs.map(d => ({
      uid: d.data().uid, name: d.data().snapshot?.name,
      score: typeof d.data().snapshot?.kpi?.score === 'number' && Number.isFinite(d.data().snapshot.kpi.score) ? d.data().snapshot.kpi.score : null,
    })) : [],
    decisions,
  });
  const combine = (names: string[]): SourceAvailability => names.map(name => sources[name]).find(status => status?.available === false) ?? { available: true };
  return { ...payload, sources: {
    ...sources,
    waiting: combine(CONVERSATIONS.map(c => c + ':waiting')),
    oldest: combine(CONVERSATIONS.map(c => c + ':oldest')),
    olderWaiting: combine(CONVERSATIONS.map(c => c + ':older')),
    ...(team ? { aiWaiting: combine(CONVERSATIONS.map(c => c + ':aiAssigned')), unassigned: combine(CONVERSATIONS.map(c => c + ':unassigned')) } : {}),
    money: combine(['tasks', 'orders', 'tasks:today', 'tasks:cancelled', 'tasks:duplicates']),
    ...(team ? { strip: days != null && days.size >= DAILY_CAP ? { available: false, reason: 'read_cap' } : combine(['strip', 'daily', 'people', 'orders']), ranking: cards != null && cards.size >= 16
      ? { available: false, reason: 'read_cap' } : combine(['scores']) }
      : { ownToday: days != null && days.size >= DAILY_CAP ? { available: false, reason: 'read_cap' } : combine(['daily']),
        rank: cards != null && cards.size >= 16 ? { available: false, reason: 'read_cap' } : combine(['scores']) }),
  } };
}