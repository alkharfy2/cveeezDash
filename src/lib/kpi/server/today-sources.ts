import { FieldPath, Filter, Timestamp, type Firestore, type Query } from 'firebase-admin/firestore';
import type { Operator } from '../../api-auth';
import { can } from '../../access/capabilities';
import { businessYmd, businessStartOfDayMsForYmd } from '../../tz';
import { cycleBounds, cycleKeyFor, nextYmd, TEAM_READ_CAP, TEAM_MONEY_CAP } from '../cycle';
import { saleLines, reviewedSaleLines, collectedSaleLines, moneyMillis, type SaleReview } from '../statement-money';
import { boundedPages } from './bounded-pages';
import { aggregateToday, type TodayDaily, type Decision, type TodayPayload, type SourceAvailability } from '../today-aggregations';
import { todayScope } from './today-api';
import { getLivePresenceSnapshot, type LivePresenceSnapshot } from '../../moderators/live-snapshot';
import { createTodayLiveSources, type LiveRows, type TodayLiveSources } from './today-live-sources';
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
// Exact evidence is necessary to flag receipt/SMS and duplicate task pairs.
export const MONEY_CAP = 3000;
type Bounds = { startMs: number; endMs: number };
type Load = ReturnType<typeof createTodaySourceLoader>['load'];

export function phoneVariants(raw: unknown): string[] {
  const local = String(raw ?? '').replace(/[^0-9]/g, '').replace(/^00/, '').replace(/^20(?=1\d{9}$)/, '0');
  if (!/^01\d{9}$/.test(local)) return raw ? [String(raw)] : [];
  const n = local.slice(1);
  return [local, '20' + n, '+20' + n, '0020' + n];
}

// Read full cycle evidence so a daily/personal projection retains suspicious pairs.
async function loadMoney(db: Firestore, load: Load, cycle: Bounds, day: Bounds, uid?: string, live?: TodayLiveSources) {
  const key = cycleKeyFor(cycle.startMs);
  const [tasks, orders, reviews] = await Promise.all([
    load<LiveRows | null>('tasks', () => live ? live.tasks(key) : boundedPages(db.collection('tasks').where('createdAt', '>=', new Date(cycle.startMs)).where('createdAt', '<', new Date(cycle.endMs))
      .orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc'), TEAM_MONEY_CAP, 'المبيعات تجاوزت حد القراءة'), null),
    load<LiveRows | null>('orders', () => live ? live.orders(key) : boundedPages(db.collection('orders').where('updatedAt', '>=', new Date(cycle.startMs))
      .orderBy('updatedAt').orderBy(FieldPath.documentId()), TEAM_MONEY_CAP, 'الطلبات تجاوزت حد القراءة'), null),
    load('saleReviews', async () => {
      if (live) return live.saleReviews(key);
      const rows = await db.collection('kpi_sale_reviews').where('cycleKey', '==', key).limit(TEAM_MONEY_CAP + 1).get();
      if (rows.docs.length > TEAM_MONEY_CAP) throw new RangeError('مراجعات المبيعات تجاوزت حد القراءة');
      return rows.docs.map(d => d.data() as SaleReview);
    }, null),
  ]);
  const none = { cycle: null, today: null, orders, tasks, lines: null };
  if (!tasks || !orders || !reviews) return none;
  if (uid && (tasks.docs.filter(d => d.data().moderatorId === uid).length > MONEY_CAP || orders.docs.filter(d => d.data().closerUid === uid).length > MONEY_CAP)) {
    await load('tasks', async () => { throw new RangeError('مبيعات الموظفة تجاوزت حد القراءة'); }, null);
    return none;
  }
  const lines = reviewedSaleLines(saleLines(tasks, orders, cycle), reviews);
  return { cycle: collectedSaleLines(lines, uid), today: collectedSaleLines(lines, uid, day, orders), orders, tasks, lines };
}
// 50 accounts × 7 days × 5, plus team rows.
export const DAILY_CAP = 2000;
/** Production wiring (see /api/today): one shared set of live listeners per server process. */
let liveSources: { db: Firestore; sources: TodayLiveSources } | null = null;
export function todayLiveSources(db: Firestore): TodayLiveSources {
  if (liveSources?.db !== db) liveSources = { db, sources: createTodayLiveSources(db, { money: TEAM_MONEY_CAP, statements: TEAM_READ_CAP, daily: DAILY_CAP }) };
  return liveSources.sources;
}

export async function loadToday(db: Firestore, viewer: Operator, now: number, deps: {
  snapshot?: () => Promise<LivePresenceSnapshot>;
  /** Shared live listeners instead of re-reading the cycle per request. Tests omit it. */
  live?: TodayLiveSources;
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
    const olderQuery = human.where('lastMessageAt', '<', Timestamp.fromMillis(now - WAITING_WINDOW_MS));
    // not-in excludes null/missing owners; separate AI/unassigned counts avoid human double-counting.
    const [waiting, older, aiAssigned, unassigned] = await Promise.all([
      load(collection + ':waiting', () => count(recent), 0),
      load(collection + ':older', () => count(olderQuery), 0),
      team ? load(collection + ':aiAssigned', () => count(base.where('assignedToAi', '==', true)), 0) : Promise.resolve(0),
      team ? load(collection + ':unassigned', () => count(base.where('assignedModerator', '==', null).where('assignedToAi', '==', false)), 0) : Promise.resolve(0),
    ]);
    const oldest = await load(collection + ':oldest', () => {
      if (!sources[collection + ':older'].available) throw new Error('مصدر الانتظار الأقدم غير متاح');
      return (older > 0 ? olderQuery : recent).orderBy('lastMessageAt', 'asc').limit(1).get();
    }, null);
    return { waiting, older, unassigned, oldest: oldest && oldest.docs.length ? moneyMillis(oldest.docs[0].data().lastMessageAt) : null, ai: aiAssigned };
  }));
  let daily: Query = db.collection('kpi_daily').where('ymd', '>=', nextYmd(today, -6)).where('ymd', '<=', today);
  if (uid) daily = daily.where('uid', '==', uid);
  const todayBounds = { startMs: businessStartOfDayMsForYmd(today), endMs: businessStartOfDayMsForYmd(nextYmd(today)) };
  const statements = db.collection('payroll_statements').where('cycleKey', '==', cycle);
  const live = deps.live;
  const [days, money, cards, snapshot, openTasks, pendingSwaps] = await Promise.all([
    // Personal scope stays a direct read: it is the viewer's own 7 rows.
    load<LiveRows | null>('daily', () => live && !uid ? live.teamDaily(nextYmd(today, -6), today) : daily.limit(DAILY_CAP + 1).get(), null),
    loadMoney(db, load, bounds, todayBounds, uid, live),
    load<LiveRows | null>('scores', () => live ? live.statements(cycle) : statements.limit(TEAM_READ_CAP + 1).get(), null),
    team ? load<LivePresenceSnapshot | null>('people', deps.snapshot ?? getLivePresenceSnapshot, null) : Promise.resolve(null),
    uid ? load('openTasks', () => count(db.collection('tasks').where('moderatorId', '==', uid)
      .where('status', 'in', ['new', 'in_progress', 'revision']).where('dueDate', '<=', new Date(todayBounds.endMs - 1))), 0) : Promise.resolve(0),
    uid ? load('pendingSwaps', () => count(db.collection('shift_swaps').where('colleagueUid', '==', uid).where('status', '==', 'pending')), 0) : Promise.resolve(0),
  ]);
  const salesByUid = team ? await load('strip', async () => {
    if (!money.lines || !money.orders) throw new RangeError('مصدر المبيعات غير متاح');
    return Object.fromEntries((snapshot?.rows ?? []).map(row => [row.uid, collectedSaleLines(money.lines!, row.uid, todayBounds, money.orders!)]));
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
    now, scope, days: days?.docs.map(d => d.data() as TodayDaily) ?? [], dailyComplete: days != null && days.size <= DAILY_CAP,
    waiting: waitingRows.reduce((s, r) => s + r.waiting, 0),
    olderWaiting: waitingRows.reduce((s, r) => s + r.older, 0),
    unassigned: team ? waitingRows.reduce((s, r) => s + r.unassigned, 0) : null, oldestMs: oldest.length ? Math.min(...oldest) : null,
    online: snapshot ? snapshot.rows.filter(row => ['online', 'idle'].includes(classifyTodayPresence(row, now))).length : null,
    aiWaiting: team ? waitingRows.reduce((s, r) => s + r.ai, 0) : null,
    collectedToday: money.today,
    cycleCollected: money.cycle,
    scores: cards != null && cards.size <= TEAM_READ_CAP ? cards.docs.filter(d => team || d.data().uid === uid)
      .map(d => d.data().snapshot?.kpi?.score).filter((v): v is number => typeof v === 'number') : [],
    viewerUid: uid, people: snapshot?.rows, salesByUid, openTasks, pendingSwaps,
    statements: cards != null && cards.size <= TEAM_READ_CAP ? cards.docs.map(d => ({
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
    money: combine(['tasks', 'orders', 'saleReviews']),
    ...(team ? { strip: days != null && days.size > DAILY_CAP ? { available: false, reason: 'read_cap' } : combine(['strip', 'daily', 'people', 'orders']), ranking: cards != null && cards.size > TEAM_READ_CAP
      ? { available: false, reason: 'read_cap' } : combine(['scores']) }
      : { ownToday: days != null && days.size > DAILY_CAP ? { available: false, reason: 'read_cap' } : combine(['daily']),
        rank: cards != null && cards.size > TEAM_READ_CAP ? { available: false, reason: 'read_cap' } : combine(['scores']) }),
  } };
}
