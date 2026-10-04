// Shared (Admin SDK) moderator-performance aggregation.
//
// One source of truth used by THREE callers so their numbers always agree:
//  1) GET /api/moderator-performance        → live full-range aggregation (exact percentiles)
//  2) GET /api/cron/moderator-daily-rollup   → aggregates ONE day, serializes it to
//     `moderator_daily_stats/{YYYY-MM-DD}` (the scale path — see P6 in the plan)
//  3) the rollup read-path inside (1)        → re-builds a long range from those daily
//     docs instead of re-scanning whatsapp_messages (the biggest collection).
//
// Owner-confirmed semantics (MODERATOR_PERFORMANCE_REVAMP_PLAN.md): late reply = >30min;
// excellent rating = 5 / 'ممتاز'; coverage = rated ÷ conversations. Day buckets are UTC
// (matches dayKey) so a daily rollup lines up exactly with a live single-day query.

import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { pipelineStage } from '@/lib/whatsapp/pipeline-stage';

export const LATE_THRESHOLD_SEC = 30 * 60; // 30 minutes
export const UPSELL_THRESHOLD = 250;       // ATS base-price proxy

// Response-time histogram bucket upper bounds (seconds); last bucket is open (>60m).
// Order is fixed and mirrored on the client drill modal.
const BUCKET_BOUNDS = [60, 300, 900, 1800, 3600];           // <1m,1-5m,5-15m,15-30m,30-60m,>60m
const BUCKET_MIDS = [30, 180, 600, 1350, 2700, 5400];       // representative seconds per bucket

export interface DailyCell { msgs: number; revenue: number; tasks: number; converted: number; }

// Serializable per-moderator stats for ONE day — exactly what a rollup doc stores per uid.
export interface ModDayStats {
  uid: string;
  name: string;
  tasks: number;
  revenue: number;
  buyers: number;
  upsellTasks: number;
  pipeline: number;
  converted: number;
  conversations: number;
  activeConvs: number;
  msgsReplied: number;
  lateCount: number;
  respCount: number;
  respBuckets: number[]; // length 6
  ratingExcellent: number;
  ratingGood: number;
  ratingPoor: number;
  ratingTotal: number;
}

// In-memory aggregate: ModDayStats + raw response times (kept only in the live path so
// median/p90 are exact; empty after a rollup merge → percentiles come from buckets).
interface ModAgg extends ModDayStats { responseTimes: number[]; }

export interface ModRow {
  uid: string; name: string;
  tasks: number; revenue: number; avgTaskValue: number; buyers: number;
  upsellingRate: number; pipeline: number; converted: number; conversionRate: number;
  medianResponseSec: number; p90ResponseSec: number; respCount: number; respBuckets: number[];
  lateCount: number; lateRate: number;
  conversations: number; activeConvs: number; msgsReplied: number;
  ratingExcellent: number; ratingGood: number; ratingPoor: number; noRating: number;
  ratingTotal: number; ratingCoverage: number;
}

export interface ModeratorResponse {
  range: { start: number; end: number };
  moderators: ModRow[];
  team: {
    tasks: number; revenue: number; buyers: number; converted: number; pipeline: number;
    msgsReplied: number; ratingExcellent: number; ratingTotal: number; conversations: number;
    activeModerators: number;
  };
  daily: Array<{ date: string; mods: Record<string, DailyCell> }>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toMs(v: any): number {
  if (!v) return 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  if (v instanceof Date) return v.getTime();
  return 0;
}

function dayKey(ms: number): string {
  return new Date(ms).toISOString().split('T')[0];
}

function medianFromArray(arr: number[]): number {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

function percentileFromArray(arr: number[], p: number): number {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return Math.round(s[idx]);
}

function bucketsFromArray(arr: number[]): number[] {
  const b = [0, 0, 0, 0, 0, 0];
  for (const rt of arr) {
    let i = BUCKET_BOUNDS.findIndex(bound => rt < bound);
    if (i === -1) i = 5;
    b[i]++;
  }
  return b;
}

// Approximate percentile from a 6-bucket histogram (used only in rollup mode, where raw
// response times aren't retained). Returns the representative mid of the crossing bucket.
function percentileFromBuckets(buckets: number[], p: number): number {
  const total = buckets.reduce((s, x) => s + x, 0);
  if (total === 0) return 0;
  const target = (p / 100) * total;
  let cum = 0;
  for (let i = 0; i < buckets.length; i++) {
    cum += buckets[i];
    if (cum >= target) return BUCKET_MIDS[i];
  }
  return BUCKET_MIDS[BUCKET_MIDS.length - 1];
}

function emptyAgg(uid: string, name: string): ModAgg {
  return {
    uid, name,
    tasks: 0, revenue: 0, buyers: 0, upsellTasks: 0, pipeline: 0, converted: 0,
    conversations: 0, activeConvs: 0, msgsReplied: 0,
    lateCount: 0, respCount: 0, respBuckets: [0, 0, 0, 0, 0, 0],
    ratingExcellent: 0, ratingGood: 0, ratingPoor: 0, ratingTotal: 0,
    responseTimes: [],
  };
}

// Load the active moderators into a fresh aggregate map (seeded with zeros) so every
// active moderator appears even with no activity in the range — matches the live view.
export async function loadActiveModerators(db: Firestore): Promise<Map<string, ModAgg>> {
  const modSnap = await db.collection('users')
    .where('role', '==', 'moderator')
    .where('isActive', '==', true)
    .get();
  const mods = new Map<string, ModAgg>();
  for (const d of modSnap.docs) {
    const data = d.data();
    const uid = (data.uid as string) || d.id;
    mods.set(uid, emptyAgg(uid, (data.name as string) || (data.email as string) || uid));
  }
  return mods;
}

// Data-quality counters for one aggregation run. `tasksUnattributed` is the
// important one: a task whose moderatorId/createdBy is not an ACTIVE moderator is
// silently skipped below, so its revenue never reaches anybody's row. That is the
// failure mode to watch when a report "loses" a person (deactivated account,
// wrong role, task created by an admin).
export interface AggQuality {
  tasksScanned: number;
  tasksUnattributed: number;
  buyers: number;
}

interface RawAggregation {
  rawByUid: Map<string, ModAgg>;
  daily: Record<string, Record<string, DailyCell>>;
  quality: AggQuality;
}

// Core scan — identical to the original endpoint logic, parameterised by [startMs, endMs].
export async function aggregateRaw(db: Firestore, startMs: number, endMs: number): Promise<RawAggregation> {
  const startTs = Timestamp.fromMillis(startMs);
  const endTs = Timestamp.fromMillis(endMs);

  const mods = await loadActiveModerators(db);
  const modUids = new Set(mods.keys());

  const daily: Record<string, Record<string, DailyCell>> = {};
  const touchDaily = (dateKey: string, uid: string) => {
    if (!daily[dateKey]) daily[dateKey] = {};
    if (!daily[dateKey][uid]) daily[dateKey][uid] = { msgs: 0, revenue: 0, tasks: 0, converted: 0 };
    return daily[dateKey][uid];
  };

  // 2) Tasks
  const quality: AggQuality = { tasksScanned: 0, tasksUnattributed: 0, buyers: 0 };
  const tasksSnap = await db.collection('tasks')
    .where('createdAt', '>=', startTs).where('createdAt', '<=', endTs).get();
  for (const d of tasksSnap.docs) {
    const t = d.data();
    quality.tasksScanned++;
    const uid = (t.moderatorId as string) || (t.createdBy as string);
    const agg = uid ? mods.get(uid) : undefined;
    if (!agg) { quality.tasksUnattributed++; continue; }
    const total = Number(t.financialTotal) || 0;
    const paid = Number(t.financialPaid) || 0;
    agg.tasks++;
    agg.revenue += total;
    if (total > UPSELL_THRESHOLD) agg.upsellTasks++;
    // «اشتروا» = the client actually paid. This deliberately does NOT look at
    // `status`: the day bucket is keyed on createdAt, but the nightly rollup runs
    // at ~02:30 the NEXT morning, when a task created that day has essentially
    // never reached 'done' yet. Requiring status==='done' therefore froze buyers
    // at ~0 in every nightly doc, while the one-off backfill of Apr-16→Jun-13
    // (run 2026-06-15, on statuses that had long since matured) recorded real
    // numbers — which is what produced the fake "collapse" 143 → 74 → 2.
    // Payment is recorded when the order is taken, so this is stable at T+1.
    if (paid > 0) { agg.buyers++; quality.buyers++; }
    const cell = touchDaily(dayKey(toMs(t.createdAt)), uid);
    cell.tasks++;
    cell.revenue += total;
  }

  // 3) Pipeline — من **المحادثات** مش من مجموعة `leads` (اتشالت، أغسطس 2026).
  //
  // القديم كان بيقرا `leads` ويعمل `if (!uid) continue`. المقاس على الإنتاج:
  // 1,268 من 1,423 lead كان `assignedModerator` فيهم **فاضي**، فالشرط ده كان
  // بيتخطى 89% منهم — وعشان كده `pipeline` و`converted` كانوا **صفر لكل
  // مودريتور** في كل التقارير. وحتى الـ11% الباقيين مكانوش بيمثلوا غير 14% من
  // العملاء أصلاً.
  //
  // دلوقتي المصدر هو المحادثة نفسها: `assignedModerator` عليها بيتكتب من مسار
  // التوزيع، والمرحلة بتتشتق (`pipelineStage`). التغطية 100% بحكم البناء.
  //
  // القراءة بتستخدم نفس استعلام المحادثات في الخطوة (4) تحت — بس هي بتفلتر على
  // `firstMessageAt` وإحنا محتاجين اللي **اتباعوا** في الفترة كمان، فبنعدّ من
  // نفس الـsnapshot بدل استعلام تاني.
  //
  // ملاحظة: `converted` هنا = محادثات مرحلتها 'sold'. `buyers` فوق بيتحسب من
  // التاسكات المدفوعة. الرقمين ممكن يفرقوا شوية (بيع بلا تاسك، أو تاسك بلا
  // محادثة مربوطة) وده مقصود — مش نفس السؤال.

  // 4) Conversations (response time / late / active)
  const convSnap = await db.collection('whatsapp_conversations')
    .where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<=', endTs).get()
    .catch(() => ({ docs: [] as FirebaseFirestore.QueryDocumentSnapshot[] }));
  for (const d of convSnap.docs) {
    const c = d.data();
    const uid = c.assignedModerator as string;
    const agg = uid ? mods.get(uid) : undefined;
    if (!agg) continue;
    agg.conversations++;
    if (c.status === 'active') agg.activeConvs++;
    const rt = Number(c.responseTimeSeconds) || 0;
    if (rt > 0) {
      agg.responseTimes.push(rt);
      if (rt > LATE_THRESHOLD_SEC) agg.lateCount++;
    }
    // Pipeline + conversion (كان بيتقرا من `leads` وبيطلع صفر للكل — شوف (3) فوق).
    agg.pipeline++;
    if (pipelineStage(c as Parameters<typeof pipelineStage>[0]) === 'sold') {
      agg.converted++;
      touchDaily(dayKey(toMs(c.firstMessageAt)), uid).converted++;
    }
  }

  // 5) Outbound messages -> per-moderator reply count (AI senders excluded: not mod uids).
  const msgSnap = await db.collection('whatsapp_messages')
    .where('timestamp', '>=', startTs).where('timestamp', '<=', endTs).get()
    .catch(() => ({ docs: [] as FirebaseFirestore.QueryDocumentSnapshot[] }));
  for (const d of msgSnap.docs) {
    const m = d.data();
    if (m.direction !== 'outbound') continue;
    const uid = m.sentBy as string;
    if (!uid || !modUids.has(uid)) continue;
    const agg = mods.get(uid)!;
    agg.msgsReplied++;
    touchDaily(dayKey(toMs(m.timestamp)), uid).msgs++;
  }

  // 6) Feedback ratings
  const fbSnap = await db.collection('whatsapp_feedback')
    .where('createdAt', '>=', startTs).where('createdAt', '<=', endTs).get()
    .catch(() => ({ docs: [] as FirebaseFirestore.QueryDocumentSnapshot[] }));
  for (const d of fbSnap.docs) {
    const f = d.data();
    const uid = f.assignedModerator as string;
    const agg = uid ? mods.get(uid) : undefined;
    if (!agg) continue;
    agg.ratingTotal++;
    const rating = Number(f.rating) || 0;
    const label = (f.ratingLabel as string) || '';
    if (rating >= 5 || label === 'ممتاز') agg.ratingExcellent++;
    else if (label === 'ضعيف' || (rating > 0 && rating <= 2)) agg.ratingPoor++;
    else agg.ratingGood++;
  }

  return { rawByUid: mods, daily, quality };
}

// Build the client-facing response from raw aggregates. `bucketPercentiles` = derive
// median/p90 from histogram buckets (rollup mode, where raw times aren't kept).
export function buildResponse(
  rawByUid: Map<string, ModAgg>,
  daily: Record<string, Record<string, DailyCell>>,
  range: { start: number; end: number },
  opts: { bucketPercentiles?: boolean } = {}
): ModeratorResponse {
  const moderators: ModRow[] = Array.from(rawByUid.values()).map(a => {
    const hasArray = a.responseTimes.length > 0;
    const buckets = hasArray ? bucketsFromArray(a.responseTimes) : a.respBuckets;
    const respCount = hasArray ? a.responseTimes.length : a.respCount;
    const useBuckets = opts.bucketPercentiles || !hasArray;
    const medianResponseSec = useBuckets ? percentileFromBuckets(buckets, 50) : medianFromArray(a.responseTimes);
    const p90ResponseSec = useBuckets ? percentileFromBuckets(buckets, 90) : percentileFromArray(a.responseTimes, 90);
    return {
      uid: a.uid,
      name: a.name,
      tasks: a.tasks,
      revenue: a.revenue,
      avgTaskValue: a.tasks > 0 ? Math.round(a.revenue / a.tasks) : 0,
      buyers: a.buyers,
      upsellingRate: a.tasks > 0 ? Math.round((a.upsellTasks / a.tasks) * 100) : 0,
      pipeline: a.pipeline,
      converted: a.converted,
      conversionRate: a.pipeline > 0 ? Math.round((a.converted / a.pipeline) * 100) : 0,
      medianResponseSec,
      p90ResponseSec,
      respCount,
      respBuckets: buckets,
      lateCount: a.lateCount,
      lateRate: respCount > 0 ? Math.round((a.lateCount / respCount) * 100) : 0,
      conversations: a.conversations,
      activeConvs: a.activeConvs,
      msgsReplied: a.msgsReplied,
      ratingExcellent: a.ratingExcellent,
      ratingGood: a.ratingGood,
      ratingPoor: a.ratingPoor,
      noRating: Math.max(0, a.conversations - a.ratingTotal),
      ratingTotal: a.ratingTotal,
      ratingCoverage: a.conversations > 0 ? Math.round((a.ratingTotal / a.conversations) * 100) : 0,
    };
  }).sort((x, y) => y.revenue - x.revenue);

  const team = {
    tasks: moderators.reduce((s, m) => s + m.tasks, 0),
    revenue: moderators.reduce((s, m) => s + m.revenue, 0),
    buyers: moderators.reduce((s, m) => s + m.buyers, 0),
    converted: moderators.reduce((s, m) => s + m.converted, 0),
    pipeline: moderators.reduce((s, m) => s + m.pipeline, 0),
    msgsReplied: moderators.reduce((s, m) => s + m.msgsReplied, 0),
    ratingExcellent: moderators.reduce((s, m) => s + m.ratingExcellent, 0),
    ratingTotal: moderators.reduce((s, m) => s + m.ratingTotal, 0),
    conversations: moderators.reduce((s, m) => s + m.conversations, 0),
    activeModerators: moderators.length,
  };

  const dailySeries = Object.keys(daily).sort().map(date => ({ date, mods: daily[date] }));
  return { range, moderators, team, daily: dailySeries };
}

// Convenience: full live aggregation + response (used by the endpoint's default path).
export async function aggregateModeratorRange(db: Firestore, startMs: number, endMs: number): Promise<ModeratorResponse> {
  const { rawByUid, daily } = await aggregateRaw(db, startMs, endMs);
  return buildResponse(rawByUid, daily, { start: startMs, end: endMs });
}

// ── Rollup serialization (P6) ────────────────────────────────────────────────

// Shape of a `moderator_daily_stats/{YYYY-MM-DD}` document.
export interface DailyRollupDoc {
  date: string;
  generatedAt: number;
  mods: Record<string, ModDayStats>;
  cells: Record<string, DailyCell>; // per-uid daily cell for the trend series
  quality?: AggQuality;             // see checkRollupQuality — never used for display
}

// Data-quality gate for one rollup day. Returns the problems found, so a silent
// attribution hole shows up in the cron log instead of as a mystery dip in the
// dashboard months later. Pure — safe to unit-test.
export function checkRollupQuality(q: AggQuality): string[] {
  const problems: string[] = [];
  if (q.tasksScanned > 0 && q.buyers === 0) {
    problems.push(
      `buyers=0 while ${q.tasksScanned} task(s) exist — every task has financialPaid<=0, ` +
      `which usually means payments are not being written at task creation.`,
    );
  }
  if (q.tasksUnattributed > 0) {
    const share = Math.round((100 * q.tasksUnattributed) / Math.max(1, q.tasksScanned));
    problems.push(
      `${q.tasksUnattributed}/${q.tasksScanned} task(s) (${share}%) could not be attributed — ` +
      `their moderatorId/createdBy is not an active user with role="moderator", so their ` +
      `revenue is missing from every row.`,
    );
  }
  return problems;
}

function serializeDay(agg: ModAgg): ModDayStats {
  return {
    uid: agg.uid,
    name: agg.name,
    tasks: agg.tasks,
    revenue: agg.revenue,
    buyers: agg.buyers,
    upsellTasks: agg.upsellTasks,
    pipeline: agg.pipeline,
    converted: agg.converted,
    conversations: agg.conversations,
    activeConvs: agg.activeConvs,
    msgsReplied: agg.msgsReplied,
    lateCount: agg.lateCount,
    respCount: agg.responseTimes.length,
    respBuckets: bucketsFromArray(agg.responseTimes),
    ratingExcellent: agg.ratingExcellent,
    ratingGood: agg.ratingGood,
    ratingPoor: agg.ratingPoor,
    ratingTotal: agg.ratingTotal,
  };
}

// Aggregate exactly ONE UTC day and return a serializable rollup doc (cron write path).
export async function buildDailyRollup(db: Firestore, date: string, nowMs: number): Promise<DailyRollupDoc> {
  const startMs = Date.parse(`${date}T00:00:00.000Z`);
  const endMs = startMs + 86400000 - 1;
  const { rawByUid, daily, quality } = await aggregateRaw(db, startMs, endMs);
  const mods: Record<string, ModDayStats> = {};
  for (const agg of rawByUid.values()) {
    // store only moderators with any activity that day (keeps docs small);
    // zero-activity mods are zero-filled at read time from the users list.
    const s = serializeDay(agg);
    const active = s.tasks || s.pipeline || s.conversations || s.msgsReplied || s.ratingTotal;
    if (active) mods[agg.uid] = s;
  }
  for (const p of checkRollupQuality(quality)) {
    console.warn(`[moderator-daily-rollup] ${date}: ${p}`);
  }
  return { date, generatedAt: nowMs, mods, cells: daily[date] || {}, quality };
}

// Merge a set of daily rollup docs (+ optional live "today" raw) into a response.
// Percentiles are bucket-approximate here (long-range scale view) — documented in the UI.
/**
 * Rollups when every fully-past UTC day in the range has a  doc
 * (today is always aggregated live and merged in); otherwise the always-correct live
 * scan. Shared by /api/moderator-performance and the moderators cockpit so the two never
 * disagree about a moderator's reply count or response time.
 */
export async function aggregateModeratorRangeSmart(db: Firestore, startMs: number, endMs: number): Promise<ModeratorResponse & { source: 'rollup' | 'live' }> {
  const nowMs = Date.now();
  const todayKey = dayKey(nowMs);
  const startOfUtcDayMs = (ms: number) => Date.parse(`${dayKey(ms)}T00:00:00.000Z`);
  const dayKeys: string[] = [];
  for (let t = startOfUtcDayMs(startMs); t <= endMs; t += 86400000) dayKeys.push(dayKey(t));
  const pastDays = dayKeys.filter((d) => d < todayKey);
  if (pastDays.length > 0) {
    const snaps = await db.getAll(...pastDays.map((d) => db.collection('moderator_daily_stats').doc(d)));
    if (snaps.every((sn) => sn.exists)) {
      const docs = snaps.map((sn) => sn.data() as DailyRollupDoc);
      const seed = await loadActiveModerators(db);
      const todayRaw = dayKeys.includes(todayKey)
        ? await aggregateRaw(db, Math.max(startMs, startOfUtcDayMs(nowMs)), endMs)
        : null;
      return { ...buildResponseFromRollups(seed, docs, todayRaw, { start: startMs, end: endMs }), source: 'rollup' };
    }
  }
  return { ...(await aggregateModeratorRange(db, startMs, endMs)), source: 'live' };
}

export function buildResponseFromRollups(
  seed: Map<string, ModAgg>,
  docs: DailyRollupDoc[],
  todayRaw: RawAggregation | null,
  range: { start: number; end: number }
): ModeratorResponse {
  const merged = seed; // seeded from active moderators (zeros)
  const daily: Record<string, Record<string, DailyCell>> = {};

  const addDay = (mods: Record<string, ModDayStats>, cells: Record<string, DailyCell>, date: string) => {
    for (const [uid, s] of Object.entries(mods)) {
      let agg = merged.get(uid);
      if (!agg) { agg = emptyAgg(uid, s.name); merged.set(uid, agg); }
      agg.tasks += s.tasks; agg.revenue += s.revenue; agg.buyers += s.buyers;
      agg.upsellTasks += s.upsellTasks; agg.pipeline += s.pipeline; agg.converted += s.converted;
      agg.conversations += s.conversations; agg.activeConvs += s.activeConvs;
      agg.msgsReplied += s.msgsReplied; agg.lateCount += s.lateCount; agg.respCount += s.respCount;
      for (let i = 0; i < 6; i++) agg.respBuckets[i] += (s.respBuckets[i] || 0);
      agg.ratingExcellent += s.ratingExcellent; agg.ratingGood += s.ratingGood;
      agg.ratingPoor += s.ratingPoor; agg.ratingTotal += s.ratingTotal;
    }
    if (cells && Object.keys(cells).length) daily[date] = { ...cells };
  };

  for (const doc of docs) addDay(doc.mods, doc.cells, doc.date);

  // Fold today's live raw in as a bucketed day (so the range can end "today").
  if (todayRaw) {
    for (const agg of todayRaw.rawByUid.values()) {
      const s = serializeDay(agg);
      const active = s.tasks || s.pipeline || s.conversations || s.msgsReplied || s.ratingTotal;
      if (!active) continue;
      let m = merged.get(agg.uid);
      if (!m) { m = emptyAgg(agg.uid, agg.name); merged.set(agg.uid, m); }
      m.tasks += s.tasks; m.revenue += s.revenue; m.buyers += s.buyers;
      m.upsellTasks += s.upsellTasks; m.pipeline += s.pipeline; m.converted += s.converted;
      m.conversations += s.conversations; m.activeConvs += s.activeConvs;
      m.msgsReplied += s.msgsReplied; m.lateCount += s.lateCount; m.respCount += s.respCount;
      for (let i = 0; i < 6; i++) m.respBuckets[i] += (s.respBuckets[i] || 0);
      m.ratingExcellent += s.ratingExcellent; m.ratingGood += s.ratingGood;
      m.ratingPoor += s.ratingPoor; m.ratingTotal += s.ratingTotal;
    }
    for (const [date, cells] of Object.entries(todayRaw.daily)) daily[date] = { ...(daily[date] || {}), ...cells };
  }

  return buildResponse(merged, daily, range, { bucketPercentiles: true });
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-brand activity — replies + conversations for ONE brand across ALL its channels.
// Additive to the main (cveeez-only) report; powers the brand filter (Phase-6). Always live.
// ─────────────────────────────────────────────────────────────────────────────
export interface BrandActivityRow {
  uid: string; name: string; msgsReplied: number; conversations: number; activeConvs: number;
}

// A brand's OFFICIAL (non-gateway) collections — the whole collection IS that brand. Messenger
// (multi-page) and the gateway are always added on top, filtered by the doc's brandId.
const BRAND_OFFICIAL: Record<string, { msgCols: string[]; convCols: string[] }> = {
  cveeez: { msgCols: ['whatsapp_messages'], convCols: ['whatsapp_conversations'] },
  promptmaster: { msgCols: ['sales_whatsapp_messages'], convCols: ['sales_whatsapp_conversations'] },
};

export async function aggregateBrandActivity(
  db: Firestore, startMs: number, endMs: number, brand: string, moderators: Map<string, { name: string }>,
): Promise<BrandActivityRow[]> {
  const startTs = Timestamp.fromMillis(startMs);
  const endTs = Timestamp.fromMillis(endMs);
  const acc = new Map<string, { msgsReplied: number; conversations: number; activeConvs: number }>();
  for (const uid of moderators.keys()) acc.set(uid, { msgsReplied: 0, conversations: 0, activeConvs: 0 });
  const addMsg = (uid: unknown) => { const a = typeof uid === 'string' ? acc.get(uid) : undefined; if (a) a.msgsReplied++; };
  const addConv = (uid: unknown, active: boolean) => { const a = typeof uid === 'string' ? acc.get(uid) : undefined; if (a) { a.conversations++; if (active) a.activeConvs++; } };
  const empty = () => ({ docs: [] as FirebaseFirestore.QueryDocumentSnapshot[] });

  const off = BRAND_OFFICIAL[brand] || { msgCols: [], convCols: [] };
  for (const col of off.msgCols) {
    const snap = await db.collection(col).where('timestamp', '>=', startTs).where('timestamp', '<=', endTs).get().catch(empty);
    for (const d of snap.docs) { const m = d.data(); if (m.direction === 'outbound') addMsg(m.sentBy); }
  }
  for (const col of off.convCols) {
    const snap = await db.collection(col).where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<=', endTs).get().catch(empty);
    for (const d of snap.docs) { const c = d.data(); addConv(c.assignedModerator, c.status === 'active'); }
  }
  // Messenger pages of this brand (src/lib/messenger/pages.ts) — docs from before multi-page
  // support carry no brandId and are all the Cveeez page's.
  const mm = await db.collection('messenger_messages').where('timestamp', '>=', startTs).where('timestamp', '<=', endTs).get().catch(empty);
  for (const d of mm.docs) { const m = d.data(); if (m.direction === 'outbound' && (m.brandId || 'cveeez') === brand) addMsg(m.sentBy); }
  const mc = await db.collection('messenger_conversations').where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<=', endTs).get().catch(empty);
  for (const d of mc.docs) { const c = d.data(); if ((c.brandId || 'cveeez') === brand) addConv(c.assignedModerator, c.status === 'active'); }
  // Gateway numbers of this brand.
  const gm = await db.collection('gateway_messages').where('timestamp', '>=', startTs).where('timestamp', '<=', endTs).get().catch(empty);
  for (const d of gm.docs) { const m = d.data(); if (m.direction === 'outbound' && m.brandId === brand) addMsg(m.sentBy); }
  const gc = await db.collection('gateway_conversations').where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<=', endTs).get().catch(empty);
  for (const d of gc.docs) { const c = d.data(); if (c.brandId === brand) addConv(c.assignedModerator, c.status === 'active'); }

  return [...moderators.entries()]
    .map(([uid, m]) => ({ uid, name: m.name, ...(acc.get(uid) || { msgsReplied: 0, conversations: 0, activeConvs: 0 }) }))
    .sort((a, b) => (b.msgsReplied + b.conversations) - (a.msgsReplied + a.conversations));
}
