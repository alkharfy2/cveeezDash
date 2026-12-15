import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { canonicalCustomerKey } from '../customer-key';
import { buildTimeline, assignedAtFor, holderAt } from '../assignments';
import { isDeepStrictEqual } from 'node:util';
import { Timestamp, FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { getAdminDb } from '../../firebase-admin';
import type { ShiftOverrides } from '../../shift-overrides';
import { shiftWindows, lastShiftWait } from '../shift-windows';
import { getShiftConfig } from '../../shift-service';
import type { WeekSchedule, ShiftName } from '../../shift-types';
import { businessYmd, businessStartOfDayMsForYmd, businessWeekday, businessHour } from '../../tz';
import { cycleKeyFor, nextYmd, KPI_EPOCH_MS } from '../cycle';
import { classifyActor } from '../actor';
import { computeEpisodes, replyDelayMinutes, type Episode, type EpisodeMessage, type ShiftWindow } from '../episodes';
import { activeTime, type Interval } from '../active-time';
import { computeQuietAvailableIntervals } from '../quiet-time';

export const SOURCES = [
  {
    collection: 'whatsapp_messages',
    conversations: 'whatsapp_conversations',
    brand: 'cveeez',
    channel: 'cveeez'
  },
  {
    collection: 'sales_whatsapp_messages',
    conversations: 'sales_whatsapp_conversations',
    brand: 'promptmaster',
    channel: 'promptmaster'
  },
  {
    collection: 'gateway_messages',
    conversations: 'gateway_conversations',
    brand: '',
    channel: 'gateway'
  },
  {
    collection: 'messenger_messages',
    conversations: 'messenger_conversations',
    brand: 'cveeez',
    channel: 'messenger'
  }];
export function millis(v: unknown): number {
  if (typeof v === 'number') {
    return v;
  }
  if (typeof v === 'string') {
    return Date.parse(v);
  }
  return (v as {
    toMillis?: () => number;
  })?.toMillis?.() ?? 0;
}
export function toMessage(d: QueryDocumentSnapshot): EpisodeMessage {
  const v = d.data();
  const text = typeof v.content?.text === 'string' ? v.content.text
    : typeof v.text === 'string' ? v.text
      : typeof v.body === 'string' ? v.body : '';
  return {
    id: d.id,
    direction: v.direction,
    atMs: millis(v.timestamp),
    ...(v.direction === 'inbound' ? { seenMs: Math.max(millis(v.timestamp), millis(v.createdAt)) } : {}),
    actor: classifyActor(v),
    uid: v.sentBy,
    text,
    textLength: text.trim().length,
    contentType: v.type ?? v.contentType ?? 'text'
  };
}
export interface ReplyEvent extends Episode {
  collection: string;
  conversationId: string;
  brand: string;
  channel: string;
  ymd: string;
  cycleKey: string;
  version: 1;
  computedAt: number;
  metricUid: string | null;
  uids: string[];
  superseded?: boolean;
  supersededAt?: number | null;
}
export interface Daily {
  uid: string;
  ymd: string;
  cycleKey: string;
  firstReplies: {
    count: number;
    sumSec: number;
    buckets: number[];
  };
  placeholders: number;
  unanswered: number;
  aiFirstExcluded: number;
  replyDelayMinutes: number;
  humanMessages: number;
  customers: string[];
  customersIncomplete?: boolean;
  activeIntervals: {
    s: number;
    e: number;
  }[];
  activeMinutes: number;
  activeMinutesFromReplies: number;
  quietMinutes: number;
  presenceAvailable: boolean;
  lateStartMinutes: number;
  byBrand: Record<string, {
    firstReplies: number;
    sumSec: number;
    humanMessages: number;
  }>;
  version: 1;
  computedAt: number;
}
export async function createContext(deadline = Date.now() + 240000) {
  const db = getAdminDb();
  const config = await getShiftConfig();
  const overrides: ShiftOverrides = new Map();
  const overrideDays = new Map<string, Promise<void>>();
  async function loadOverrides(from: string, to: string) {
    // shift() consults adjacent days; overnight windows also use the preceding schedule.
    for (let day = nextYmd(from, -2); day <= nextYmd(to); day = nextYmd(day)) {
      let pending = overrideDays.get(day);
      if (!pending) {
        const ymd = day;
        pending = (async () => {
          check();
          const docs = await db.collection('shift_overrides')
            .where(FieldPath.documentId(), '>=', ymd + '__')
            .where(FieldPath.documentId(), '<', nextYmd(ymd) + '__').get();
          for (const d of docs.docs) overrides.set(d.id, d.data().shift);
        })();
        overrideDays.set(ymd, pending);
      }
      await pending;
    }
  }
  const windowCache = new Map<string, ShiftWindow[]>();
  // Shift schedules only matter for the people who reply to customers.
  const users = await db.collection('users').where('role', 'in', ['moderator', 'team_leader', 'moderator_manager']).get();
  const schedules = new Map<string, WeekSchedule>();
  users.forEach(d => schedules.set(d.id, d.data().shiftSchedule ?? {}));
  /** Has a weekly schedule or a loaded one-off shift override (neither → the on-shift wait can't be measured). */
  function scheduled(uid: string) {
    return Object.values(schedules.get(uid) ?? {}).some(day => Object.values(day ?? {}).some(Boolean))
      || [...overrides.keys()].some(key => key.endsWith('__' + uid));
  }
  function check() {
    if (Date.now() >= deadline) {
      throw new Error('KPI deadline reached; cursor retained for retry');
    }
  }
  function windows(uid: string, ymd: string): ShiftWindow[] {
    const cached = windowCache.get(uid + '__' + ymd);
    if (cached) {
      return cached;
    }
    const out = shiftWindows(config, schedules.get(uid), uid, ymd, overrides);
    windowCache.set(uid + '__' + ymd, out);
    return out;
  }
  function shift(uid: string, t: number) {
    const ymd = businessYmd(t);
    const all = [...windows(uid, nextYmd(ymd, -1)), ...windows(uid, ymd), ...windows(uid, nextYmd(ymd))];
    const merged: ShiftWindow[] = [];
    for (const w of all) {
      const last = merged[merged.length - 1];
      if (last && last.endMs === w.startMs) {
        last.endMs = w.endMs;
      }
      else {
        merged.push({ ...w });
      }
    }
    return merged.find(w => w.startMs <= t && t < w.endMs) ?? null;
  }
  async function pages(q: Query) {
    const docs: QueryDocumentSnapshot[] = [];
    let last: QueryDocumentSnapshot | undefined;
    for (;;) {
      check();
      const snap = await (last ? q.startAfter(last) : q).limit(500).get();
      docs.push(...snap.docs);
      if (snap.size < 500) {
        break;
      }
      last = snap.docs[snap.size - 1];
    }
    return docs;
  }
  return {
    db,
    check,
    windows,
    scheduled,
    loadOverrides,
    shift,
    pages,
    dayEvents: new Map<string, Map<string, ReplyEvent>>()
  };
}
function isTimestamp(v: unknown): v is Timestamp {
  return !!v && typeof (v as Timestamp).toMillis === 'function' && typeof (v as Timestamp).nanoseconds === 'number';
}
export interface Cursor {
  lastCreatedMs: number;
  /** Full-precision `createdAt` of the last scanned message (ms alone would re-scan it every run). */
  lastCreatedAt?: Timestamp;
  lastId?: string;
}
export interface TeamCounters {
  episodes: number;
  answered: number;
  unanswered: number;
  unattributed: number;
  aiFirstExcluded: number;
  placeholders: number;
}
export function eventUids(e: Episode): string[] {
  return [
    ...new Set([e.replierUid, e.assigneeUid, ...Object.keys(e.placeholderUids ?? {})]
      .filter((uid): uid is string => !!uid))].sort();
}
function stableEvent(e: Record<string, unknown> | ReplyEvent | undefined) {
  if (!e) {
    return undefined;
  }
  const { computedAt, ...stable } = e;
  return stable;
}
async function eventsForDay(ctx: Context, ymd: string, overlay: Map<string, ReplyEvent>) {
  let cached = ctx.dayEvents.get(ymd);
  if (!cached) {
    const saved = await ctx.pages(ctx.db.collection('reply_events').where('ymd', '==', ymd));
    cached = new Map(saved.map(d => [d.id, d.data() as ReplyEvent]));
    ctx.dayEvents.set(ymd, cached);
  }
  const events = new Map(cached);
  for (const [id, event] of overlay) {
    events.delete(id);
    if (event.ymd === ymd) {
      events.set(id, event);
    }
  }
  return new Map([...events].filter(([, e]) => e.superseded !== true));
}
async function recomputeTeam(ctx: Context, ymd: string, apply: boolean, overlay: Map<string, ReplyEvent>) {
  ctx.check();
  const counters: TeamCounters = {
    episodes: 0,
    answered: 0,
    unanswered: 0,
    unattributed: 0,
    aiFirstExcluded: 0,
    placeholders: 0,
  };
  for (const e of (await eventsForDay(ctx, ymd, overlay)).values()) {
    counters.episodes++;
    counters[e.unanswered ? 'unanswered' : 'answered']++;
    counters.unattributed += Number(e.excluded === 'unattributed');
    counters.aiFirstExcluded += Number(e.excluded === 'ai_first_off_shift');
    counters.placeholders += e.placeholders;
  }
  const value = {
    uid: '_team',
    ymd,
    cycleKey: cycleKeyFor(businessStartOfDayMsForYmd(ymd)),
    ...counters,
    computedAt: Date.now(),
    version: 1
  };
  const ref = ctx.db.collection('kpi_daily').doc(ymd + '___team');
  const old = (await ref.get()).data();
  if (apply && !isDeepStrictEqual(stableEvent(old), stableEvent(value))) {
    await ref.set(value);
  }
}
type Context = Awaited<ReturnType<typeof createContext>>;
export async function recomputeDaily(
  ctx: Context,
  ymd: string,
  uid: string,
  apply: boolean,
  overlay: Map<string, ReplyEvent> = new Map(),
) {
  const { db, pages } = ctx;
  const events = await eventsForDay(ctx, ymd, overlay);
  const d: Daily = {
    uid,
    ymd,
    cycleKey: cycleKeyFor(businessStartOfDayMsForYmd(ymd)),
    firstReplies: {
      count: 0,
      sumSec: 0,
      buckets: Array(121).fill(0)
    },
    placeholders: 0,
    unanswered: 0,
    aiFirstExcluded: 0,
    replyDelayMinutes: 0,
    humanMessages: 0,
    customers: [],
    activeIntervals: [],
    activeMinutes: 0,
    activeMinutesFromReplies: 0,
    quietMinutes: 0,
    presenceAvailable: false,
    lateStartMinutes: 0,
    byBrand: {},
    computedAt: Date.now(),
    version: 1
  };
  const customers = new Set<string>();
  function brand(b: string) {
    return d.byBrand[b]
      ?? (d.byBrand[b] = {
        firstReplies: 0,
        sumSec: 0,
        humanMessages: 0
      });
  }
  for (const e of events.values()) {
    d.placeholders += e.placeholderUids?.[uid] ?? 0;
    if (e.unanswered && e.assigneeUid === uid) {
      d.unanswered++;
    }
    if (e.replierUid !== uid) {
      continue;
    }
    if (e.excluded) {
      if (e.excluded === 'ai_first_off_shift') {
        d.aiFirstExcluded++;
      }
      continue;
    }
    if (e.unanswered) {
      continue;
    }
    const sec = e.waitSec ?? 0;
    d.firstReplies.count++;
    d.firstReplies.sumSec += sec;
    d.firstReplies.buckets[Math.min(120, Math.floor(sec / 5))]++;
    d.replyDelayMinutes += replyDelayMinutes(e);
    brand(e.brand).firstReplies++;
    brand(e.brand).sumSec += sec;
  }
  const start = businessStartOfDayMsForYmd(ymd), end = businessStartOfDayMsForYmd(nextYmd(ymd));
  const messages: EpisodeMessage[] = [];
  for (const source of SOURCES) {
    const rows = await pages(db.collection(source.collection)
      .where('sentBy', '==', uid)
      .where(
        'timestamp',
        '>=',
        Timestamp.fromMillis(start - 600000)
      )
      .where(
        'timestamp',
        '<',
        Timestamp.fromMillis(end)
      )
      .orderBy('timestamp'));
    for (const row of rows) {
      const m = toMessage(row);
      if (m.direction !== 'outbound' || m.actor !== 'human') {
        continue;
      }
      messages.push(m);
      if (m.atMs < start) {
        continue;
      }
      d.humanMessages++;
      brand(row.data().brandId || source.brand || 'unknown').humanMessages++;
      if (row.data().conversationId) {
        customers.add(canonicalCustomerKey(source.collection, row.data().conversationId));
      }
    }
  }
  d.customersIncomplete = customers.size > 2000;
  d.customers = [...customers].sort().slice(0, 2000);
  const clockDays = [...events.values()].filter(e => e.unanswered && e.assigneeUid === uid).map(e => businessYmd(e.clockStartMs));
  const daysToLoad = [ymd, ...clockDays].sort();
  await ctx.loadOverrides(daysToLoad[0], daysToLoad[daysToLoad.length - 1]);
  const windows = ctx.windows(uid, ymd);
  const [presenceDoc, attendanceDoc] = await Promise.all([
    db.collection('presence_minutes').doc(ymd + '_' + uid).get(),
    db.collection('employee_attendance').doc(ymd + '_' + uid).get(),
  ]);
  d.presenceAvailable = presenceDoc.exists;
  // تأخير البداية = اللي سجل الحضور نفسه قاله، بالحرف. الحساب الموازي القديم (سماح 10
  // ثابت ومن غير الإجازات/«مد ربع ساعة») كان بيوري «متأخر» في لوحة اليوم لنفس الحضور اللي
  // صفحة الحضور شايفاه في الميعاد — فالمودريتور يشوف رقمين مختلفين لنفس اليوم.
  const checkIn = millis(attendanceDoc.data()?.checkInAt);
  const recordedLate = Number(attendanceDoc.data()?.lateMinutes);
  if (checkIn && windows.length) d.lateStartMinutes = Number.isFinite(recordedLate) && recordedLate > 0 ? recordedLate : 0;
  const waiting: Interval[] = [];
  for (const e of events.values()) {
    if (e.unanswered && e.assigneeUid === uid) {
      const window = ctx.shift(uid, e.clockStartMs);
      if (window) waiting.push([e.clockStartMs, window.endMs]);
    } else if (!e.unanswered && e.replierUid === uid && e.replyAtMs != null) {
      waiting.push([e.clockStartMs, e.replyAtMs]);
    }
  }
  const open = presenceDoc.data()?.open;
  const quiet = presenceDoc.exists
    ? computeQuietAvailableIntervals(Array.isArray(open) ? open : [], waiting, windows, start)
    : [];
  d.activeMinutesFromReplies = activeTime(uid, messages, windows).totalMinutes;
  const active = activeTime(uid, messages, windows, quiet);
  d.quietMinutes = active.totalMinutes - d.activeMinutesFromReplies;
  d.activeIntervals = active.intervals.map(([s, e]) => ({ s, e }));
  d.activeMinutes = active.totalMinutes;
  const ref = db.collection('kpi_daily').doc(ymd + '__' + uid);
  const old = (await ref.get()).data();
  const stable = (v: Record<string, unknown>) => ({ ...v, computedAt: 0 });
  if (apply && (!old || !isDeepStrictEqual(stable(old), stable(d as unknown as Record<string, unknown>)))) {
    await ref.set(d);
  }
  return d;
}
export async function processKpi(options: {
  apply?: boolean;
  fromMs?: number;
  toMs?: number;
  deadline?: number;
  progress?: Record<string, Cursor>;
} = {}) {
  const apply = options.apply ?? true;
  const ctx = await createContext(options.deadline);
  const end = options.toMs ?? Date.now() - 120000;
  let scanned = 0;
  let eventCount = 0;
  let dailyCount = 0;
  let sample: Daily | undefined;
  const progress = options.progress ?? {};
  let more = false;
  const overlay = new Map<string, ReplyEvent>();
  const affected = new Set<string>();
  const affectedDays = new Set<string>();
  function affect(e: ReplyEvent) {
    for (const ymd of [businessYmd(e.firstInboundMs), businessYmd(e.replyAtMs ?? e.firstInboundMs)]) {
      affectedDays.add(ymd);
      for (const uid of eventUids(e)) {
        affected.add(ymd + '__' + uid);
      }
    }
  }
  const cursors = new Map<string, Cursor>();
  for (const source of SOURCES) {
    ctx.check();
    const cursorRef = ctx.db.collection('kpi_cursor').doc(source.collection);
    const saved = options.fromMs === undefined ? (await cursorRef.get()).data() : undefined;
    // Legacy provider-time cursors cannot safely resume receipt-time scans.
    const receiptCursor = typeof saved?.lastCreatedMs === 'number' ? saved : undefined;
    // The hourly cron only continues from a cursor the backfill wrote (scripts/kpi-backfill.mts
    // --apply). Before that it does nothing, instead of crawling from October in 500-row steps.
    if (options.fromMs === undefined && !progress[source.collection] && !receiptCursor) {
      console.warn('[kpi] no cursor for', source.collection, '— run scripts/kpi-backfill.mts --apply first');
      continue;
    }
    const cursor = progress[source.collection] ?? receiptCursor ?? { lastCreatedMs: options.fromMs ?? KPI_EPOCH_MS };
    const startTs = isTimestamp(cursor.lastCreatedAt)
      ? cursor.lastCreatedAt
      : Timestamp.fromMillis(cursor.lastCreatedMs);
    let q = ctx.db.collection(source.collection)
      .where('createdAt', '>=', startTs)
      .where(
        'createdAt',
        '<',
        Timestamp.fromMillis(end)
      )
      .orderBy('createdAt')
      .orderBy(FieldPath.documentId());
    if (cursor.lastId) {
      q = q.startAfter(startTs, cursor.lastId);
    }
    const rows = (await q.limit(500).get()).docs;
    scanned += rows.length;
    more ||= rows.length === 500;
    const eligible = rows.filter(d => millis(d.data().timestamp) >= KPI_EPOCH_MS);
    const touched = new Set(eligible.map(d => d.data().conversationId).filter(Boolean));
    for (const conversationId of touched) {
      ctx.check();
      const touchedAt = Math.min(...eligible
        .filter(d => d.data().conversationId === conversationId)
        .map(d => millis(d.data().timestamp)));
      const base = ctx.db.collection(source.collection).where('conversationId', '==', conversationId);
      const oldEvents = await ctx.pages(ctx.db.collection('reply_events')
        .where('collection', '==', source.collection).where(
          'conversationId',
          '==',
          conversationId
        ));
      const oldById = new Map(oldEvents.map(d => [d.id, d.data() as ReplyEvent]));
      const boundary = [...oldById.values()].filter(e => !e.superseded && e.startMs <= touchedAt)
        .sort((a, b) => b.startMs - a.startMs)[0];
      // Not bounded by KPI_EPOCH_MS: a conversation open since September must find its real
      // episode start, otherwise the first October inbound would be an invented boundary.
      const cap = touchedAt - 14 * 86400000;
      let from = boundary?.startMs ?? Math.max(cap, touchedAt - 48 * 3600000);
      let docs = await ctx.pages(base.where('timestamp', '>=', Timestamp.fromMillis(from))
        .where(
          'timestamp',
          '<',
          Timestamp.fromMillis(end)
        ).orderBy('timestamp'));
      // ق44: reuse a proven boundary, otherwise extend with a bounded lookback.
      while (!boundary) {
        ctx.check();
        if (from <= cap) {
          console.warn('[kpi] lookback cap reached', source.collection, gatewayLogRef(conversationId));
          break;
        }
        const previous = (await base.where('timestamp', '<', Timestamp.fromMillis(from))
          .orderBy('timestamp', 'desc').limit(1).get()).docs[0];
        if (!previous
          || (docs[0]?.data().direction === 'inbound'
            &&
            millis(docs[0].data().timestamp) - millis(previous.data().timestamp) >= 86400000)) {
          break;
        }
        const earlier = Math.max(cap, Math.min(from - 48 * 3600000, millis(previous.data().timestamp)));
        const prefix = await ctx.pages(base.where('timestamp', '>=', Timestamp.fromMillis(earlier))
          .where(
            'timestamp',
            '<',
            Timestamp.fromMillis(from)
          ).orderBy('timestamp'));
        docs = [...prefix, ...docs];
        from = earlier;
      }
      const conv = (await ctx.db.collection(source.conversations).doc(conversationId).get()).data() ?? {};
      const messages = docs.map(toMessage);
      for (let i = 0; i < messages.length; i++) {
        const v = docs[i].data();
        if (v.assigneeUid) {
          messages[i].assigneeUid = v.assigneeUid;
        }
        if (v.assignedAtMs) {
          messages[i].assignedAtMs = millis(v.assignedAtMs);
        }
      }
      // Only episodes inside the recomputed window can change; older days stay as they are.
      for (const old of oldById.values()) {
        if (old.startMs >= from) {
          affect(old);
        }
      }
      if (messages.length) {
        const days = messages.map(m => businessYmd(m.atMs)).sort();
        await ctx.loadOverrides(days[0], days[days.length - 1]);
      }
      const newIds = new Set<string>();
      const timeline = buildTimeline(conv);
      const offShiftWait = (uid: string, fromMs: number, toMs: number) =>
        ctx.scheduled?.(uid) ? lastShiftWait(ymd => ctx.windows(uid, ymd), fromMs, toMs) : undefined;
      for (const e of computeEpisodes(messages, ctx.shift, { assignedAtFor: assignedAtFor(timeline), offShiftWait })) {
        const firstSeen = messages.find(m => m.direction === 'inbound' && m.atMs === e.firstInboundMs);
        const holder = holderAt(timeline, firstSeen?.seenMs ?? e.firstInboundMs);
        // An AI/unassigned holder and episodes before the first record earn no human attribution.
        delete e.assigneeUid;
        if (holder && holder !== 'AI') e.assigneeUid = holder;
        const ymd = businessYmd(e.replyAtMs ?? e.firstInboundMs);
        const event: ReplyEvent = {
          ...e,
          collection: source.collection,
          conversationId,
          brand: docs.find(d => millis(d.data().timestamp) === e.firstInboundMs)?.data().brandId || conv.brandId || source.brand
            || 'unknown',
          channel: source.channel,
          ymd,
          cycleKey: cycleKeyFor(e.replyAtMs ?? e.firstInboundMs),
          version: 1,
          computedAt: Date.now(),
          metricUid: e.replierUid ?? e.assigneeUid ?? null,
          uids: eventUids(e),
          superseded: false,
          supersededAt: null
        };
        const id = source.collection + '__' + conversationId + '__' + e.startMs;
        newIds.add(id);
        const stored = {
          ...event,
          replyAtMs: e.replyAtMs ?? null,
          replierUid: e.replierUid ?? null,
          waitSec: e.waitSec ?? null,
          excluded: e.excluded ?? null,
          assigneeUid: e.assigneeUid ?? null
        };
        overlay.set(id, event);
        if (apply && !isDeepStrictEqual(stableEvent(oldById.get(id)), stableEvent(stored))) {
          await ctx.db.collection('reply_events').doc(id).set(stored, { merge: true });
        }
        eventCount++;
        affect(event);
      }
      for (const [id, old] of oldById) {
        if (old.startMs >= from && !newIds.has(id) && !old.superseded) {
          const fields = { superseded: true, supersededAt: Date.now() };
          overlay.set(id, { ...old, ...fields });
          affect(old);
          if (apply) {
            await ctx.db.collection('reply_events').doc(id).set(fields, { merge: true });
          }
        }
      }
    }
    // Every actual sender/day must be refreshed, even when the first reply occurred earlier.
    for (const row of eligible) {
      affectedDays.add(businessYmd(millis(row.data().timestamp)));
      const m = toMessage(row);
      if (m.direction === 'outbound' && m.actor === 'human' && m.uid) {
        affected.add(businessYmd(m.atMs) + '__' + m.uid);
        if (businessYmd(m.atMs + 600000) !== businessYmd(m.atMs)) {
          affected.add(businessYmd(m.atMs + 600000) + '__' + m.uid);
        }
      }
    }
    const last = rows[rows.length - 1];
    const lastCreated = last?.data().createdAt;
    const next: Cursor = !last
      ? { lastCreatedMs: end }
      : isTimestamp(lastCreated)
        ? { lastCreatedMs: lastCreated.toMillis(), lastCreatedAt: lastCreated, lastId: last.id }
        : { lastCreatedMs: millis(lastCreated), lastId: last.id };
    progress[source.collection] = next;
    cursors.set(source.collection, next);
  }
  for (const key of affected) {
    ctx.check();
    const [ymd, ...parts] = key.split('__');
    affectedDays.add(ymd);
    const d = await recomputeDaily(ctx, ymd, parts.join('__'), apply, overlay);
    sample ??= d;
    dailyCount++;
  }
  for (const ymd of affectedDays) {
    await recomputeTeam(ctx, ymd, apply, overlay);
  }
  if (apply && options.fromMs === undefined) {
    for (const [collection, cursor] of cursors) {
      await ctx.db.collection('kpi_cursor').doc(collection).set(cursor);
    }
  }
  return {
    scanned,
    eventCount,
    dailyCount,
    sample,
    progress,
    more
  };
}

