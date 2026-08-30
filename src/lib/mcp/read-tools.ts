/**
 * Layer A — specific, ergonomic READ tools for the cveeez business.
 *
 * Registered on BOTH the admin and the viewer MCP servers. Nothing here mutates
 * Firestore: every operation is a `.get()` / `.count()` / `.aggregate()`.
 *
 * Design constraints baked into every tool below:
 *  - Firestore has **no substring / full-text search**. Text lookups are
 *    prefix-only (`>= q`, `<= q + ''`) and case-sensitive.
 *  - Firestore needs a **composite index** for `equality-filter + orderBy(other field)`.
 *    Only the combinations listed in `firestore.indexes.json` exist, so any filter
 *    combination outside those is applied **in memory** over a bounded scan
 *    (see `MAX_SCAN`). Each tool description says when that happens.
 *  - `YYYY-MM-DD` inputs are converted to `Timestamp` before being compared against
 *    Firestore Timestamp fields. Comparing a string to a Timestamp silently matches
 *    nothing, so never pass the raw string into a `where()` on a Timestamp field.
 *    Date boundaries are **UTC** (`00:00:00.000Z` .. `23:59:59.999Z`).
 *  - Results are capped (`clampLimit`, default 25 / max 200) because the MCP client
 *    truncates tool results at ~120k characters.
 */

import { AggregateField, Timestamp } from 'firebase-admin/firestore';
import type {
  CollectionReference,
  DocumentReference,
  Query,
  QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { getAdminDb } from '@/lib/firebase-admin';
import { McpToolError } from './errors';
import { getCollectionMeta, type McpCollectionMeta } from './registry';
import { clampLimit, docToJson, guarded } from './serialize';

// ────────────────────────────────────────────────────────────────────────────
// Shared constants
// ────────────────────────────────────────────────────────────────────────────

/** Hard ceiling on documents pulled in a single tool call (before in-memory filtering). */
const MAX_SCAN = 500;

/**
 * Highest code point in the Unicode Private Use Area — the conventional upper
 * bound for a Firestore string PREFIX range (`>= q` AND `<= q + PREFIX_END`).
 */
const PREFIX_END = '';

const TASK_STATUSES = [
  'new',
  'in_progress',
  'submitted',
  'to_review',
  'done',
  'cancelled',
  'revision',
  'rejected',
] as const;

const LEAD_STAGES = ['new', 'in_conversation', 'thinking', 'sold', 'lost'] as const;
const LEAD_SOURCES = ['facebook', 'instagram', 'whatsapp', 'referral', 'website', 'other'] as const;
const CLIENT_TIERS = ['regular', 'silver', 'gold', 'vip', 'platinum'] as const;
const CONVERSATION_STATUSES = ['active', 'waiting', 'resolved'] as const;
const ESCALATION_STATUSES = ['pending', 'assigned', 'resolved'] as const;
const INVOICE_STATUSES = ['draft', 'sent', 'paid', 'cancelled'] as const;
const PAYMENT_PROVIDERS = ['vodafone', 'instapay', 'bank', 'kashier', 'other'] as const;
const MESSAGE_DIRECTIONS = ['inbound', 'outbound'] as const;
const USER_ROLES = [
  'admin',
  'moderator',
  'designer',
  'client',
  'team_leader',
  'designer_manager',
  'moderator_manager',
] as const;
const ACTIVITY_ENTITY_TYPES = ['task', 'client', 'user', 'payment', 'goal', 'reward', 'conversation'] as const;

/** Staff roles (excludes 'client'). Used for the active-staff head-count in get_dashboard_stats. */
const STAFF_ROLES = [
  'admin',
  'moderator',
  'designer',
  'team_leader',
  'designer_manager',
  'moderator_manager',
] as const;

type ChannelKey = 'official' | 'sales' | 'gateway' | 'messenger';

const CHANNELS: Record<ChannelKey, { conversations: string; messages: string; label: string }> = {
  official: {
    conversations: 'whatsapp_conversations',
    messages: 'whatsapp_messages',
    label: 'Official WhatsApp Business API inbox (doc id = digits-only client phone)',
  },
  sales: {
    conversations: 'sales_whatsapp_conversations',
    messages: 'sales_whatsapp_messages',
    label: 'PromptMaster sales WhatsApp number (doc id = digits-only client phone)',
  },
  gateway: {
    conversations: 'gateway_conversations',
    messages: 'gateway_messages',
    label: 'WAHA unofficial gateway / moderator personal numbers (doc id = `{session}__{phone}`)',
  },
  messenger: {
    conversations: 'messenger_conversations',
    messages: 'messenger_messages',
    label: 'Facebook Messenger (doc id = PSID; note `clientPhone` holds the PSID, not a phone)',
  },
};

/** Fields that must never leave the server regardless of registry config. */
const ALWAYS_STRIP = new Set([
  'passwordHash',
  'password',
  'fcmToken',
  'accessToken',
  'refreshToken',
  'apiKey',
  'token',
  'secret',
]);

// ────────────────────────────────────────────────────────────────────────────
// Small helpers
// ────────────────────────────────────────────────────────────────────────────

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

function assertYmd(value: string, label: string): string {
  if (!YMD_RE.test(value)) {
    throw new McpToolError(`${label} must be formatted 'YYYY-MM-DD' (received '${value}').`);
  }
  if (Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
    throw new McpToolError(`${label} is not a real calendar date: '${value}'.`);
  }
  return value;
}

/** `YYYY-MM-DD` -> Firestore Timestamp at 00:00:00.000 UTC of that day. */
function dayStartTs(value: string, label: string): Timestamp {
  return Timestamp.fromMillis(Date.parse(`${assertYmd(value, label)}T00:00:00.000Z`));
}

/** `YYYY-MM-DD` -> Firestore Timestamp at 23:59:59.999 UTC of that day (inclusive end). */
function dayEndTs(value: string, label: string): Timestamp {
  return Timestamp.fromMillis(Date.parse(`${assertYmd(value, label)}T23:59:59.999Z`));
}

function toYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Current calendar month in UTC, as an inclusive `YYYY-MM-DD` pair. */
function currentMonthRange(): { from: string; to: string } {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return {
    from: toYmd(new Date(Date.UTC(y, m, 1))),
    to: toYmd(new Date(Date.UTC(y, m + 1, 0))),
  };
}

/** Normalise any Firestore date-ish value to epoch millis, or null. */
function tsMillis(value: unknown): number | null {
  if (value instanceof Timestamp) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Heuristic: values < 1e12 are seconds, otherwise millis.
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

/** A "query" that looks like a phone number rather than a person's name. */
function looksLikePhone(value: string): boolean {
  const d = digitsOnly(value);
  return d.length >= 7 && d.length / Math.max(value.length, 1) > 0.6;
}

/**
 * Resolve collection metadata for redaction, and refuse collections the registry
 * marks as never-readable (defence in depth — the registry is the single source of truth).
 */
function metaFor(collection: string): McpCollectionMeta | undefined {
  const meta = getCollectionMeta(collection);
  if (meta && !meta.readable) {
    throw new McpToolError(`Collection '${collection}' is marked non-readable and cannot be exposed.`);
  }
  return meta;
}

function stripAlwaysSecret(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (ALWAYS_STRIP.has(k)) continue;
    out[k] = v;
  }
  return out;
}

function pick(doc: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in doc) out[k] = doc[k];
  }
  return out;
}

type RowFilter = (json: Record<string, unknown>, snap: QueryDocumentSnapshot) => boolean;

/** Combine optional predicates into one (all must pass). */
function allOf(filters: Array<RowFilter | null | undefined>): RowFilter | undefined {
  const active = filters.filter((f): f is RowFilter => typeof f === 'function');
  if (active.length === 0) return undefined;
  return (json, snap) => active.every((f) => f(json, snap));
}

/** In-memory inclusive range check on a Timestamp field. */
function rangeFilter(field: string, fromTs?: Timestamp, toTs?: Timestamp): RowFilter | undefined {
  if (!fromTs && !toTs) return undefined;
  return (_json, snap) => {
    const ms = tsMillis(snap.get(field));
    if (ms === null) return false;
    if (fromTs && ms < fromTs.toMillis()) return false;
    if (toTs && ms > toTs.toMillis()) return false;
    return true;
  };
}

/** In-memory equality check on a scalar field. */
function eqFilter(field: string, value: unknown): RowFilter | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return (_json, snap) => snap.get(field) === value;
}

interface PageResult {
  count: number;
  items: Record<string, unknown>[];
  nextCursor: string | null;
  /** How many raw documents Firestore returned before in-memory filtering. */
  scanned: number;
  /** True when the bounded scan was exhausted — more matches may exist beyond it. */
  scanCapped: boolean;
}

interface FetchPageOptions {
  query: Query;
  /** Collection used to resolve a `cursor` doc id. Pass null to disable cursors. */
  cursorSource: CollectionReference | null;
  meta?: McpCollectionMeta;
  limit?: number;
  cursor?: string;
  includeDeleted?: boolean;
  filter?: RowFilter;
  /**
   * Set when filters are applied in memory (no composite index supports the
   * combination) — widens the scan window to MAX_SCAN.
   */
  wideScan?: boolean;
  project?: (json: Record<string, unknown>) => Record<string, unknown>;
}

/**
 * One page of a query, with the shared soft-delete rule applied.
 *
 * Firestore cannot express "field absent OR != true", so we over-fetch
 * (limit * 2 + 10, capped at MAX_SCAN — or the full MAX_SCAN window when extra
 * in-memory filters are active), drop `deleted === true` docs in memory, then
 * slice down to the requested limit.
 */
async function fetchPage(opts: FetchPageOptions): Promise<PageResult> {
  const limit = clampLimit(opts.limit);
  let query = opts.query;

  if (opts.cursor) {
    if (!opts.cursorSource) {
      throw new McpToolError('This tool does not support a cursor.');
    }
    const cursorSnap = await opts.cursorSource.doc(opts.cursor).get();
    if (!cursorSnap.exists) {
      throw new McpToolError(
        `Cursor document '${opts.cursor}' no longer exists — restart the listing without a cursor.`,
      );
    }
    query = query.startAfter(cursorSnap);
  }

  const fetchCount = opts.wideScan || opts.filter ? MAX_SCAN : Math.min(limit * 2 + 10, MAX_SCAN);
  const snap = await query.limit(fetchCount).get();

  const items: Record<string, unknown>[] = [];
  let lastScannedId: string | null = null;
  let filledPage = false;

  for (const doc of snap.docs) {
    lastScannedId = doc.id;
    if (!opts.includeDeleted && doc.get('deleted') === true) continue;
    const json = stripAlwaysSecret(docToJson(doc, opts.meta));
    if (opts.filter && !opts.filter(json, doc)) continue;
    items.push(opts.project ? opts.project(json) : json);
    if (items.length >= limit) {
      filledPage = true;
      break;
    }
  }

  const scanExhausted = snap.size < fetchCount;
  const nextCursor = filledPage ? lastScannedId : scanExhausted ? null : lastScannedId;

  return {
    count: items.length,
    items,
    nextCursor,
    scanned: snap.size,
    scanCapped: !scanExhausted,
  };
}

async function countOf(query: Query): Promise<number> {
  const snap = await query.count().get();
  return snap.data().count;
}

// ────────────────────────────────────────────────────────────────────────────
// Registration
// ────────────────────────────────────────────────────────────────────────────

export function registerReadTools(server: McpServer): void {
  registerBusinessTools(server);
  registerInboxTools(server);
  registerMoneyTools(server);
  registerTeamTools(server);
}

// ── Business ────────────────────────────────────────────────────────────────

function registerBusinessTools(server: McpServer): void {
  server.registerTool(
    'get_dashboard_stats',
    {
      title: 'Business dashboard snapshot',
      description:
        'One-shot "how is the business doing" summary for a date range (defaults to the current UTC calendar month). ' +
        'Returns: task counts per status for tasks created inside the range (check `tasksByStatusScoped`: when false the composite index is not deployed yet and the counts fall back to ALL-TIME — `tasksByStatusNote` says which), ' +
        'tasks created inside the range, revenue collected in the range (SUM of tasks.financialPaid) and outstanding (SUM of financialRemaining), ' +
        'the number of unmatched sms_payments, active/unread official WhatsApp conversations, pending escalations, and the count of active staff accounts. ' +
        'Everything is computed with Firestore count()/sum() aggregates — no documents are transferred, so this is cheap and safe to call often. ' +
        'Money is in EGP. Date boundaries are UTC, not Africa/Cairo.',
      inputSchema: {
        from: z
          .string()
          .optional()
          .describe("Inclusive range start, 'YYYY-MM-DD' (UTC). Defaults to the 1st of the current month."),
        to: z
          .string()
          .optional()
          .describe("Inclusive range end, 'YYYY-MM-DD' (UTC). Defaults to the last day of the current month."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ from, to }) =>
      guarded(async () => {
        const db = getAdminDb();
        const fallback = currentMonthRange();
        const fromYmd = from ?? fallback.from;
        const toYmd = to ?? fallback.to;
        const startTs = dayStartTs(fromYmd, 'from');
        const endTs = dayEndTs(toYmd, 'to');
        if (startTs.toMillis() > endTs.toMillis()) {
          throw new McpToolError(`'from' (${fromYmd}) is after 'to' (${toYmd}).`);
        }

        const tasks = db.collection('tasks');
        const tasksInRange = tasks.where('createdAt', '>=', startTs).where('createdAt', '<=', endTs);

        // A multi-sum aggregate combined with a range filter needs a composite index
        // (createdAt + each summed field). That index is declared in firestore.indexes.json
        // but may not be deployed yet, so the sums degrade to null instead of failing the
        // whole tool — the counts below only need the default single-field index.
        // Task counts per status, RESTRICTED to the requested range. Needs the
        // composite index (status + createdAt); if it is not deployed yet we fall
        // back to all-time counts and say so, rather than failing the whole tool.
        // Previously this was unconditionally all-time, so every month returned
        // identical numbers and the range silently did nothing.
        const statusCountsInRange = async () => {
          try {
            const counts = await Promise.all(
              TASK_STATUSES.map(
                async (status) =>
                  [status, await countOf(tasksInRange.where('status', '==', status))] as const,
              ),
            );
            return { counts, scoped: true, note: 'Counts of tasks CREATED inside the requested range.' };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!/FAILED_PRECONDITION|requires an index/i.test(msg)) throw err;
            const counts = await Promise.all(
              TASK_STATUSES.map(async (status) => [status, await countOf(tasks.where('status', '==', status))] as const),
            );
            return {
              counts,
              scoped: false,
              note:
                'ALL-TIME counts — NOT restricted to the requested range, because the composite index ' +
                '(tasks: status + createdAt) is declared in firestore.indexes.json but not deployed yet. ' +
                'Deploy it and these become range-scoped automatically.',
            };
          }
        };

        const sumsInRange = async () => {
          try {
            const snap = await tasksInRange
              .aggregate({
                revenueCollected: AggregateField.sum('financialPaid'),
                outstanding: AggregateField.sum('financialRemaining'),
                contractedTotal: AggregateField.sum('financialTotal'),
              })
              .get();
            return { data: snap.data(), unavailable: null as string | null };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!/FAILED_PRECONDITION|requires an index/i.test(msg)) throw err;
            return {
              data: null,
              unavailable:
                'Money totals are unavailable: the composite index for aggregating ' +
                'financialPaid/financialRemaining/financialTotal over a createdAt range is not deployed yet. ' +
                'Counts below are still accurate. Deploy firestore.indexes.json to enable the sums.',
            };
          }
        };

        const [
          statusCounts,
          tasksCreated,
          rangeSums,
          unmatchedPayments,
          activeConversations,
          unreadConversations,
          pendingEscalations,
          activeStaff,
        ] = await Promise.all([
          statusCountsInRange(),
          countOf(tasksInRange),
          sumsInRange(),
          countOf(db.collection('sms_payments').where('isMatched', '==', false)),
          countOf(db.collection('whatsapp_conversations').where('status', '==', 'active')),
          countOf(db.collection('whatsapp_conversations').where('unreadCount', '>', 0)),
          countOf(db.collection('escalations').where('status', '==', 'pending')),
          // Count STAFF only (role !== 'client'). Two equality filters need no composite index.
          Promise.all(
            STAFF_ROLES.map((r) =>
              countOf(db.collection('users').where('role', '==', r).where('isActive', '==', true)),
            ),
          ).then((counts) => counts.reduce((sum, c) => sum + c, 0)),
        ]);

        const agg = rangeSums.data;

        return {
          range: { from: fromYmd, to: toYmd, boundaries: 'UTC, inclusive' },
          tasksByStatus: Object.fromEntries(statusCounts.counts),
          tasksByStatusScoped: statusCounts.scoped,
          tasksByStatusNote: statusCounts.note,
          inRange: {
            tasksCreated,
            revenueCollectedEGP: agg?.revenueCollected ?? null,
            outstandingEGP: agg?.outstanding ?? null,
            contractedTotalEGP: agg?.contractedTotal ?? null,
            ...(rangeSums.unavailable ? { moneyTotalsNote: rangeSums.unavailable } : {}),
          },
          payments: { unmatchedSmsPayments: unmatchedPayments },
          inbox: {
            activeOfficialConversations: activeConversations,
            unreadOfficialConversations: unreadConversations,
            pendingEscalations,
          },
          team: { activeStaff, note: 'Active staff head-count only — client accounts (role="client") are excluded.' },
        };
      }),
  );

  server.registerTool(
    'search_tasks',
    {
      title: 'Search tasks (orders)',
      description:
        'Find CV/service orders in the `tasks` collection. ' +
        'IMPORTANT search semantics: Firestore has no substring search. If `query` looks like a phone number (>=7 digits) it is matched as an EXACT `clientPhone` equality; otherwise it is a case-sensitive PREFIX match on `clientName` ("ahm" finds "ahmed", but "hmed" finds nothing and "Ahmed" != "ahmed"). ' +
        'Only some filter combinations have a composite index (clientPhone+createdAt, moderatorId+createdAt, designerId+createdAt); any additional filter you pass is applied in memory over the most recent 500 matching documents, so results can be incomplete for old data — narrow with `from`/`to` when that matters. ' +
        'Money fields are EGP: financialTotal / financialPaid / financialRemaining.',
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe('Free text. >=7 digits => exact clientPhone match; otherwise case-sensitive PREFIX of clientName.'),
        status: z.enum(TASK_STATUSES).optional().describe('Task workflow status. Applied in memory unless it is the only filter.'),
        moderatorId: z.string().optional().describe('Firebase uid of the assigned moderator (tasks.moderatorId).'),
        designerId: z.string().optional().describe('Firebase uid of the assigned designer (tasks.designerId).'),
        clientPhone: z.string().optional().describe('Exact client phone as stored (digits, usually with country code). Non-digits are stripped before matching.'),
        from: z.string().optional().describe("Inclusive createdAt lower bound, 'YYYY-MM-DD' (UTC)."),
        to: z.string().optional().describe("Inclusive createdAt upper bound, 'YYYY-MM-DD' (UTC)."),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs (deleted === true). Default false.'),
        limit: z.number().int().optional().describe('Max tasks to return. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` (last task id) from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const col = db.collection('tasks');
        const meta = metaFor('tasks');

        const fromTs = args.from ? dayStartTs(args.from, 'from') : undefined;
        const toTs = args.to ? dayEndTs(args.to, 'to') : undefined;

        const rawQuery = args.query?.trim();
        const phoneFromQuery = rawQuery && looksLikePhone(rawQuery) ? digitsOnly(rawQuery) : undefined;
        const namePrefix = rawQuery && !phoneFromQuery ? rawQuery : undefined;
        const explicitPhone = args.clientPhone ? digitsOnly(args.clientPhone) : undefined;
        const phone = explicitPhone ?? phoneFromQuery;

        let query: Query;
        let usedIndexPath: string;
        const memoryFilters: Array<RowFilter | undefined> = [];

        if (phone) {
          // Index: clientPhone ASC, createdAt DESC
          query = col.where('clientPhone', '==', phone).orderBy('createdAt', 'desc');
          usedIndexPath = 'clientPhone == ? ORDER BY createdAt DESC';
          memoryFilters.push(
            eqFilter('status', args.status),
            eqFilter('moderatorId', args.moderatorId),
            eqFilter('designerId', args.designerId),
            rangeFilter('createdAt', fromTs, toTs),
            namePrefix ? (_j, s) => String(s.get('clientName') ?? '').startsWith(namePrefix) : undefined,
          );
        } else if (namePrefix) {
          // Single-field range + orderBy on the same field: no composite index needed.
          query = col
            .where('clientName', '>=', namePrefix)
            .where('clientName', '<=', `${namePrefix}${PREFIX_END}`)
            .orderBy('clientName', 'asc');
          usedIndexPath = 'clientName PREFIX ORDER BY clientName ASC';
          memoryFilters.push(
            eqFilter('status', args.status),
            eqFilter('moderatorId', args.moderatorId),
            eqFilter('designerId', args.designerId),
            rangeFilter('createdAt', fromTs, toTs),
          );
        } else if (args.moderatorId) {
          // Index: moderatorId ASC, createdAt DESC
          query = col.where('moderatorId', '==', args.moderatorId).orderBy('createdAt', 'desc');
          usedIndexPath = 'moderatorId == ? ORDER BY createdAt DESC';
          memoryFilters.push(
            eqFilter('status', args.status),
            eqFilter('designerId', args.designerId),
            rangeFilter('createdAt', fromTs, toTs),
          );
        } else if (args.designerId) {
          // Index: designerId ASC, createdAt DESC
          query = col.where('designerId', '==', args.designerId).orderBy('createdAt', 'desc');
          usedIndexPath = 'designerId == ? ORDER BY createdAt DESC';
          memoryFilters.push(eqFilter('status', args.status), rangeFilter('createdAt', fromTs, toTs));
        } else {
          // Single-field createdAt range + orderBy createdAt: no composite index needed.
          let base: Query = col;
          if (fromTs) base = base.where('createdAt', '>=', fromTs);
          if (toTs) base = base.where('createdAt', '<=', toTs);
          query = base.orderBy('createdAt', 'desc');
          usedIndexPath = 'createdAt RANGE ORDER BY createdAt DESC';
          memoryFilters.push(eqFilter('status', args.status));
        }

        const filter = allOf(memoryFilters);
        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
          filter,
          wideScan: Boolean(filter),
        });

        return {
          ...page,
          queryPlan: usedIndexPath,
          inMemoryFilters: Boolean(filter),
        };
      }),
  );

  server.registerTool(
    'get_task',
    {
      title: 'Task dossier',
      description:
        'Full dossier for one task: the `tasks` document plus its latest 20 `taskComments`, all `rejections` (QC/designer rejections) and its `timeEntries` (designer time tracking). ' +
        'Use this instead of four separate calls. Returns `found: false` when the id does not exist.',
      inputSchema: {
        taskId: z.string().describe('Firestore document id of the task (tasks/{taskId}).'),
        commentLimit: z.number().int().optional().describe('How many of the newest comments to include. Default 20, max 100.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ taskId, commentLimit }) =>
      guarded(async () => {
        const db = getAdminDb();
        const taskMeta = metaFor('tasks');
        const snap = await db.collection('tasks').doc(taskId).get();
        if (!snap.exists) return { found: false, taskId };

        const comments = Math.min(Math.max(commentLimit ?? 20, 1), 100);
        const [commentSnap, rejectionSnap, timeSnap] = await Promise.all([
          // Index: taskId ASC, createdAt DESC
          db.collection('taskComments').where('taskId', '==', taskId).orderBy('createdAt', 'desc').limit(comments).get(),
          // Index: taskId ASC, createdAt DESC
          db.collection('rejections').where('taskId', '==', taskId).orderBy('createdAt', 'desc').limit(50).get(),
          // Index: taskId ASC, startTime DESC
          db.collection('timeEntries').where('taskId', '==', taskId).orderBy('startTime', 'desc').limit(100).get(),
        ]);

        const commentMeta = metaFor('taskComments');
        const rejectionMeta = metaFor('rejections');
        const timeMeta = metaFor('timeEntries');

        return {
          found: true,
          task: stripAlwaysSecret(docToJson(snap, taskMeta)),
          comments: commentSnap.docs.map((d) => stripAlwaysSecret(docToJson(d, commentMeta))),
          rejections: rejectionSnap.docs.map((d) => stripAlwaysSecret(docToJson(d, rejectionMeta))),
          timeEntries: timeSnap.docs.map((d) => stripAlwaysSecret(docToJson(d, timeMeta))),
        };
      }),
  );

  server.registerTool(
    'search_clients',
    {
      title: 'Search clients',
      description:
        'Search the `clients` customer master record. Same Firestore caveat as search_tasks: `query` is a case-sensitive PREFIX match on `name` (no substring search), while `phone` is an exact equality match on the stored digits. ' +
        '`clients` has no composite indexes, so at most one filter runs in the query and the rest are applied in memory over the most recent 500 scanned docs. ' +
        'Key fields: name, phone, totalSpent (EGP), totalTasks, completedTasks, tier, lastTaskDate.',
      inputSchema: {
        query: z.string().optional().describe('Case-sensitive PREFIX of the client name.'),
        phone: z.string().optional().describe('Exact phone match (non-digits are stripped before comparing).'),
        tier: z.enum(CLIENT_TIERS).optional().describe('Loyalty tier. Applied in memory unless it is the only filter.'),
        minTotalSpent: z.number().optional().describe('Only clients with totalSpent >= this value (EGP).'),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs. Default false.'),
        limit: z.number().int().optional().describe('Max clients to return. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` (last client id) from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const col = db.collection('clients');
        const meta = metaFor('clients');

        const namePrefix = args.query?.trim();
        const phone = args.phone ? digitsOnly(args.phone) : undefined;

        let query: Query;
        let plan: string;
        const memoryFilters: Array<RowFilter | undefined> = [];
        const minSpent = args.minTotalSpent;

        const spentFilter: RowFilter | undefined =
          typeof minSpent === 'number'
            ? (_j, s) => typeof s.get('totalSpent') === 'number' && (s.get('totalSpent') as number) >= minSpent
            : undefined;

        if (phone) {
          query = col.where('phone', '==', phone);
          plan = 'phone == ? (document-id order)';
          memoryFilters.push(
            eqFilter('tier', args.tier),
            spentFilter,
            namePrefix ? (_j, s) => String(s.get('name') ?? '').startsWith(namePrefix) : undefined,
          );
        } else if (namePrefix) {
          query = col
            .where('name', '>=', namePrefix)
            .where('name', '<=', `${namePrefix}${PREFIX_END}`)
            .orderBy('name', 'asc');
          plan = 'name PREFIX ORDER BY name ASC';
          memoryFilters.push(eqFilter('tier', args.tier), spentFilter);
        } else if (typeof minSpent === 'number') {
          query = col.where('totalSpent', '>=', minSpent).orderBy('totalSpent', 'desc');
          plan = 'totalSpent >= ? ORDER BY totalSpent DESC';
          memoryFilters.push(eqFilter('tier', args.tier));
        } else if (args.tier) {
          query = col.where('tier', '==', args.tier);
          plan = 'tier == ? (document-id order)';
        } else {
          query = col.orderBy('createdAt', 'desc');
          plan = 'ORDER BY createdAt DESC';
        }

        const filter = allOf(memoryFilters);
        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
          filter,
          wideScan: Boolean(filter),
        });

        return { ...page, queryPlan: plan, inMemoryFilters: Boolean(filter) };
      }),
  );

  server.registerTool(
    'get_client_360',
    {
      title: 'Customer 360 view',
      description:
        'Everything the system knows about one customer, keyed by phone: the `clients` master record, a recent subset of their `tasks`, `invoices`, `sales` and `leads` (tasks are ordered createdAt DESC; invoices/sales/leads are NOT strictly ordered because no composite index exists on those collections), plus whether an inbox thread exists on the official WhatsApp, sales WhatsApp or WAHA gateway channels. ' +
        'Phone matching tries several forms (raw input, digits-only, and the Egyptian local/E.164 forms 0XXXXXXXXXX / 20XXXXXXXXXX / +20XXXXXXXXXX) so a task stored under a differently-formatted number is still found. Soft-deleted / archived rows are excluded. ' +
        'Conversation threads are NOT returned in full — only their ids, channel and last message time. Call get_conversation_messages with those ids to read the actual chat. ' +
        'Messenger is intentionally excluded because messenger_conversations.clientPhone stores a Facebook PSID, not a phone number.',
      inputSchema: {
        phone: z
          .string()
          .describe(
            "Customer phone in any format. Several forms are matched (raw input, digits-only, +digits, and the Egyptian local/E.164 forms 0XXXXXXXXXX / 20XXXXXXXXXX / +20XXXXXXXXXX) because the gateway stores '+20…' while the official channel stores '20…' and tasks store the phone exactly as typed.",
          ),
        perSection: z.number().int().optional().describe('Max rows per related section (tasks/invoices/sales/leads). Default 20, max 50.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ phone, perSection }) =>
      guarded(async () => {
        const db = getAdminDb();
        const digits = digitsOnly(phone);
        if (digits.length < 6) throw new McpToolError(`'${phone}' does not contain enough digits to be a phone number.`);
        // Phone-format variants: raw input, digits-only, and the Egyptian local/E.164 forms.
        // Tasks store the phone exactly as typed, so the same variant set must drive every query.
        // Firestore 'in' filters cap at 10 values — dedupe, then slice to 10.
        const last10 = digits.slice(-10);
        const variants = [
          ...new Set(
            [
              phone.trim(),
              digits,
              `+${digits}`,
              `0${last10}`,
              `20${last10}`,
              `+20${last10}`,
            ].filter((v) => typeof v === 'string' && v.length > 0),
          ),
        ].slice(0, 10);
        const cap = Math.min(Math.max(perSection ?? 20, 1), 50);

        const [clientSnap, taskSnap, invoiceSnap, saleSnap, leadSnap, officialSnap, salesSnap, gatewaySnap] =
          await Promise.all([
            db.collection('clients').where('phone', 'in', variants).limit(5).get(),
            // Index: clientPhone ASC, createdAt DESC — 'in' + orderBy uses the same composite index.
            db.collection('tasks').where('clientPhone', 'in', variants).orderBy('createdAt', 'desc').limit(cap).get(),
            db.collection('invoices').where('clientPhone', 'in', variants).limit(cap).get(),
            db.collection('sales').where('clientPhone', 'in', variants).limit(cap).get(),
            db.collection('leads').where('clientPhone', 'in', variants).limit(cap).get(),
            db.collection('whatsapp_conversations').doc(digits).get(),
            db.collection('sales_whatsapp_conversations').doc(digits).get(),
            db.collection('gateway_conversations').where('clientPhone', 'in', variants).limit(10).get(),
          ]);

        const mapAll = (docs: QueryDocumentSnapshot[], collection: string) => {
          const meta = metaFor(collection);
          return docs
            .filter((d) => d.get('deleted') !== true && d.get('archived') !== true)
            .map((d) => stripAlwaysSecret(docToJson(d, meta)));
        };

        const threads: Array<Record<string, unknown>> = [];
        if (officialSnap.exists) {
          threads.push({
            channel: 'official',
            conversationId: officialSnap.id,
            lastMessageAt: docToJson(officialSnap, metaFor('whatsapp_conversations')).lastMessageAt ?? null,
            status: officialSnap.get('status') ?? null,
            unreadCount: officialSnap.get('unreadCount') ?? 0,
            assignedModerator: officialSnap.get('assignedModeratorName') ?? officialSnap.get('assignedModerator') ?? null,
          });
        }
        if (salesSnap.exists) {
          threads.push({
            channel: 'sales',
            conversationId: salesSnap.id,
            lastMessageAt: docToJson(salesSnap, metaFor('sales_whatsapp_conversations')).lastMessageAt ?? null,
            status: salesSnap.get('status') ?? null,
            unreadCount: salesSnap.get('unreadCount') ?? 0,
          });
        }
        const gatewayMeta = metaFor('gateway_conversations');
        for (const d of gatewaySnap.docs) {
          threads.push({
            channel: 'gateway',
            conversationId: d.id,
            brandId: d.get('brandId') ?? null,
            lastMessageAt: docToJson(d, gatewayMeta).lastMessageAt ?? null,
            status: d.get('status') ?? null,
            unreadCount: d.get('unreadCount') ?? 0,
          });
        }

        return {
          phone: { input: phone, digits, variantsTried: variants },
          client: clientSnap.empty ? null : stripAlwaysSecret(docToJson(clientSnap.docs[0], metaFor('clients'))),
          tasks: mapAll(taskSnap.docs, 'tasks'),
          invoices: mapAll(invoiceSnap.docs, 'invoices'),
          sales: mapAll(saleSnap.docs, 'sales'),
          leads: mapAll(leadSnap.docs, 'leads'),
          conversations: threads,
          note: 'Related sections are a recent subset — capped, and not strictly ordered where no composite index exists (tasks are createdAt DESC; invoices/sales/leads are unordered). Soft-deleted/archived rows are excluded. Use the dedicated tools for full paging.',
        };
      }),
  );

  server.registerTool(
    'get_leads',
    {
      title: 'List sales leads',
      description:
        'Read the `leads` sales pipeline (official channel). The `leads` collection has NO composite indexes, so at most one equality filter runs inside Firestore and everything else is applied in memory over the most recent 500 scanned docs. ' +
        'When you pass `from`/`to` the query is ordered by createdAt DESC; when you filter by stage/source/moderator without dates, rows come back in document-id order, NOT chronological order. ' +
        'Stages: new -> in_conversation -> thinking -> sold | lost.',
      inputSchema: {
        stage: z.enum(LEAD_STAGES).optional().describe('Pipeline stage.'),
        assignedModerator: z.string().optional().describe('Firebase uid stored in leads.assignedModerator.'),
        source: z.enum(LEAD_SOURCES).optional().describe('Where the lead came from.'),
        from: z.string().optional().describe("Inclusive createdAt lower bound, 'YYYY-MM-DD' (UTC)."),
        to: z.string().optional().describe("Inclusive createdAt upper bound, 'YYYY-MM-DD' (UTC)."),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs. Default false.'),
        limit: z.number().int().optional().describe('Max leads to return. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` (last lead id) from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const col = db.collection('leads');
        const meta = metaFor('leads');
        const fromTs = args.from ? dayStartTs(args.from, 'from') : undefined;
        const toTs = args.to ? dayEndTs(args.to, 'to') : undefined;

        let query: Query;
        let plan: string;
        const memoryFilters: Array<RowFilter | undefined> = [];

        if (fromTs || toTs) {
          let base: Query = col;
          if (fromTs) base = base.where('createdAt', '>=', fromTs);
          if (toTs) base = base.where('createdAt', '<=', toTs);
          query = base.orderBy('createdAt', 'desc');
          plan = 'createdAt RANGE ORDER BY createdAt DESC';
          memoryFilters.push(
            eqFilter('stage', args.stage),
            eqFilter('assignedModerator', args.assignedModerator),
            eqFilter('source', args.source),
          );
        } else if (args.stage) {
          query = col.where('stage', '==', args.stage);
          plan = 'stage == ? (document-id order)';
          memoryFilters.push(eqFilter('assignedModerator', args.assignedModerator), eqFilter('source', args.source));
        } else if (args.assignedModerator) {
          query = col.where('assignedModerator', '==', args.assignedModerator);
          plan = 'assignedModerator == ? (document-id order)';
          memoryFilters.push(eqFilter('source', args.source));
        } else if (args.source) {
          query = col.where('source', '==', args.source);
          plan = 'source == ? (document-id order)';
        } else {
          query = col.orderBy('createdAt', 'desc');
          plan = 'ORDER BY createdAt DESC';
        }

        const filter = allOf(memoryFilters);
        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
          filter,
          wideScan: Boolean(filter),
        });
        return { ...page, queryPlan: plan, inMemoryFilters: Boolean(filter) };
      }),
  );
}

// ── Inbox / conversations ───────────────────────────────────────────────────

function registerInboxTools(server: McpServer): void {
  const channelSchema = z
    .enum(['official', 'sales', 'gateway', 'messenger'])
    .describe(
      'Inbox channel. official = whatsapp_conversations (Business API). sales = sales_whatsapp_conversations (PromptMaster number). ' +
        'gateway = gateway_conversations (WAHA / moderator personal numbers, doc id `{session}__{phone}`). messenger = messenger_conversations (Facebook, doc id = PSID).',
    );

  server.registerTool(
    'list_conversations',
    {
      title: 'List inbox conversations',
      description:
        'List conversation threads on one channel, newest activity first (ORDER BY lastMessageAt DESC). ' +
        'Composite indexes only exist for the OFFICIAL channel (status, assignedModerator, tags) and for the SALES channel (tags); every other filter — and every filter on gateway/messenger — is applied in memory over the 500 most recent threads, so a very selective filter may return fewer rows than exist. ' +
        '`brandId` only applies to the gateway channel. `unreadOnly` is always an in-memory filter (unreadCount > 0).',
      inputSchema: {
        channel: channelSchema,
        status: z.enum(CONVERSATION_STATUSES).optional().describe('Thread state: active (open), waiting (awaiting client), resolved (closed).'),
        assignedModerator: z.string().optional().describe('Firebase uid in conversation.assignedModerator.'),
        tag: z
          .string()
          .optional()
          .describe("A single tag to require (array-contains). Common values: 'purchased', 'completed', 'bad_client', 'lost', 'spam', 'followed_up_no_reply'."),
        unreadOnly: z.boolean().optional().describe('Only threads with unreadCount > 0. Applied in memory.'),
        brandId: z.string().optional().describe("Gateway only: brand id such as 'cveeez', 'promptmaster', 'makkah-store', 'wazaef'. Applied in memory."),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs. Default false.'),
        limit: z.number().int().optional().describe('Max threads to return. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` (last conversation id) from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const channel = args.channel as ChannelKey;
        const collectionName = CHANNELS[channel].conversations;
        const col = db.collection(collectionName);
        const meta = metaFor(collectionName);

        // Only these filter+lastMessageAt combinations have a composite index.
        const indexed: Record<ChannelKey, Set<string>> = {
          official: new Set(['status', 'assignedModerator', 'tag']),
          sales: new Set(['tag']),
          gateway: new Set<string>(),
          messenger: new Set<string>(),
        };
        const supported = indexed[channel];

        let query: Query = col;
        let plan = 'ORDER BY lastMessageAt DESC';
        const memoryFilters: Array<RowFilter | undefined> = [];
        let queryFilterUsed: string | null = null;

        if (args.status && supported.has('status')) {
          query = query.where('status', '==', args.status);
          queryFilterUsed = 'status';
          plan = 'status == ? ORDER BY lastMessageAt DESC';
        } else if (args.assignedModerator && supported.has('assignedModerator')) {
          query = query.where('assignedModerator', '==', args.assignedModerator);
          queryFilterUsed = 'assignedModerator';
          plan = 'assignedModerator == ? ORDER BY lastMessageAt DESC';
        } else if (args.tag && supported.has('tag')) {
          query = query.where('tags', 'array-contains', args.tag);
          queryFilterUsed = 'tag';
          plan = 'tags array-contains ? ORDER BY lastMessageAt DESC';
        }

        if (args.status && queryFilterUsed !== 'status') memoryFilters.push(eqFilter('status', args.status));
        if (args.assignedModerator && queryFilterUsed !== 'assignedModerator') {
          memoryFilters.push(eqFilter('assignedModerator', args.assignedModerator));
        }
        if (args.tag && queryFilterUsed !== 'tag') {
          const wanted = args.tag;
          memoryFilters.push((_j, s) => {
            const tags = s.get('tags');
            return Array.isArray(tags) && tags.includes(wanted);
          });
        }
        if (args.unreadOnly) {
          memoryFilters.push((_j, s) => Number(s.get('unreadCount') ?? 0) > 0);
        }
        if (args.brandId) {
          memoryFilters.push(eqFilter('brandId', args.brandId));
        }

        query = query.orderBy('lastMessageAt', 'desc');

        const filter = allOf(memoryFilters);
        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
          filter,
          wideScan: Boolean(filter),
        });

        return { channel, collection: collectionName, queryPlan: plan, inMemoryFilters: Boolean(filter), ...page };
      }),
  );

  server.registerTool(
    'get_conversation',
    {
      title: 'Get one conversation thread',
      description:
        'Fetch a single conversation document plus its `notes` subcollection (moderator notes, newest first) where one exists. ' +
        'This returns thread METADATA only (status, tags, assigned moderator, lead score, service-window expiry, campaign attribution, ...) — call get_conversation_messages to read the chat itself.',
      inputSchema: {
        channel: channelSchema,
        conversationId: z
          .string()
          .describe(
            'Conversation document id. official/sales = digits-only phone. gateway = `{wahaSession}__{phone}`. messenger = Facebook PSID.',
          ),
        noteLimit: z.number().int().optional().describe('Max notes to include. Default 20, max 100.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ channel, conversationId, noteLimit }) =>
      guarded(async () => {
        const db = getAdminDb();
        const collectionName = CHANNELS[channel as ChannelKey].conversations;
        const meta = metaFor(collectionName);
        const ref = db.collection(collectionName).doc(conversationId);
        const snap = await ref.get();
        if (!snap.exists) return { found: false, channel, conversationId, collection: collectionName };

        const cap = Math.min(Math.max(noteLimit ?? 20, 1), 100);
        let notes: Record<string, unknown>[] = [];
        try {
          const noteSnap = await ref.collection('notes').orderBy('createdAt', 'desc').limit(cap).get();
          notes = noteSnap.docs.map((d) => stripAlwaysSecret(docToJson(d)));
        } catch {
          // The `notes` subcollection does not exist on every channel — treat as empty.
          notes = [];
        }

        return {
          found: true,
          channel,
          collection: collectionName,
          conversation: stripAlwaysSecret(docToJson(snap, meta)),
          notes,
        };
      }),
  );

  server.registerTool(
    'get_conversation_messages',
    {
      title: 'Read conversation messages',
      description:
        'Read the actual chat messages of one conversation, NEWEST FIRST (ORDER BY timestamp DESC). ' +
        'WARNING: the *_messages collections are by far the largest in this database and raw customer chat text is verbose — tool results are truncated at ~120k characters, so keep `limit` small (default 30, hard max 100) and page backwards with `before`. ' +
        'Only the useful fields are returned (id, direction, type, content, timestamp, status, sentBy) — not the whole document. ' +
        'The `direction` filter runs inside Firestore only on the official channel (composite index conversationId+direction+timestamp); on sales/gateway/messenger it is applied in memory, so a page may come back short.',
      inputSchema: {
        channel: channelSchema,
        conversationId: z.string().describe('The conversation id these messages belong to (messages store it in `conversationId`).'),
        limit: z.number().int().optional().describe('Max messages. Default 30, hard max 100 — results truncate above that.'),
        before: z
          .string()
          .optional()
          .describe("Only messages strictly older than this ISO-8601 datetime, e.g. '2026-07-01T12:00:00Z'. Use the oldest returned timestamp to page backwards."),
        direction: z.enum(MESSAGE_DIRECTIONS).optional().describe("'inbound' = from the customer, 'outbound' = sent by staff/AI."),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs. Default false.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ channel, conversationId, limit, before, direction, includeDeleted }) =>
      guarded(async () => {
        const db = getAdminDb();
        const ch = channel as ChannelKey;
        const collectionName = CHANNELS[ch].messages;
        const col = db.collection(collectionName);
        const meta = metaFor(collectionName);

        const cap = Math.min(Math.max(limit ?? 30, 1), 100);

        let beforeTs: Timestamp | undefined;
        if (before) {
          const ms = Date.parse(before);
          if (Number.isNaN(ms)) throw new McpToolError(`'before' is not a valid ISO-8601 datetime: '${before}'.`);
          beforeTs = Timestamp.fromMillis(ms);
        }

        // Composite index conversationId+direction+timestamp only exists on whatsapp_messages.
        const directionInQuery = Boolean(direction) && ch === 'official';

        let query: Query = col.where('conversationId', '==', conversationId);
        if (directionInQuery && direction) query = query.where('direction', '==', direction);
        if (beforeTs) query = query.where('timestamp', '<', beforeTs);
        query = query.orderBy('timestamp', 'desc');

        const memoryDirection: RowFilter | undefined =
          direction && !directionInQuery ? (_j, s) => s.get('direction') === direction : undefined;

        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: cap,
          includeDeleted,
          filter: memoryDirection,
          wideScan: Boolean(memoryDirection),
          project: (json) => pick(json, ['id', 'direction', 'type', 'content', 'timestamp', 'status', 'sentBy']),
        });

        // Explicit projection: this tool pages via `before` (ISO timestamp), not a doc-id
        // `cursor`, so do NOT leak page.nextCursor/scanned/scanCapped (the schema can't consume them).
        return {
          channel: ch,
          collection: collectionName,
          conversationId,
          order: 'timestamp DESC (newest first)',
          directionFilterInMemory: Boolean(memoryDirection),
          count: page.count,
          items: page.items,
        };
      }),
  );

  server.registerTool(
    'get_escalations',
    {
      title: 'List AI -> human escalations',
      description:
        'Read the `escalations` collection — cases where the sales AI handed a conversation to a human. ' +
        'No composite indexes exist here, so passing a filter returns rows in document-id order (not chronological); with no filter the list is ordered by createdAt DESC. ' +
        "Reasons: negative_sentiment, complex_question, payment_issue, explicit_request, long_conversation, high_value, vip_client, unknown_service.",
      inputSchema: {
        status: z.enum(ESCALATION_STATUSES).optional().describe("'pending' = nobody picked it up yet, 'assigned' = a moderator owns it, 'resolved' = closed."),
        assignedModerator: z.string().optional().describe('Firebase uid in escalations.assignedModerator.'),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs. Default false.'),
        limit: z.number().int().optional().describe('Max escalations. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const col = db.collection('escalations');
        const meta = metaFor('escalations');

        let query: Query;
        let plan: string;
        const memoryFilters: Array<RowFilter | undefined> = [];

        if (args.status) {
          query = col.where('status', '==', args.status);
          plan = 'status == ? (document-id order)';
          memoryFilters.push(eqFilter('assignedModerator', args.assignedModerator));
        } else if (args.assignedModerator) {
          query = col.where('assignedModerator', '==', args.assignedModerator);
          plan = 'assignedModerator == ? (document-id order)';
        } else {
          query = col.orderBy('createdAt', 'desc');
          plan = 'ORDER BY createdAt DESC';
        }

        const filter = allOf(memoryFilters);
        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
          filter,
          wideScan: Boolean(filter),
        });
        return { ...page, queryPlan: plan };
      }),
  );
}

// ── Money ───────────────────────────────────────────────────────────────────

function registerMoneyTools(server: McpServer): void {
  server.registerTool(
    'get_payments',
    {
      title: 'List incoming payments',
      description:
        'Read `sms_payments` — incoming payment SMS and Kashier gateway records, ordered by receivedAt DESC. ' +
        'The composite index (isMatched, receivedAt) means `matched` + `from`/`to` run efficiently inside Firestore; `provider` and `minAmount` are always applied in memory over the 500 most recent matching rows. ' +
        'Amounts are EGP in `extractedAmount` (may be null when parsing failed). `isMatched` / `matchStatus` say whether the payment has been tied to a task.',
      inputSchema: {
        matched: z.boolean().optional().describe('true = already linked to a task, false = still unmatched (the ones needing attention).'),
        provider: z.enum(PAYMENT_PROVIDERS).optional().describe('Payment rail the SMS came from. Applied in memory.'),
        from: z.string().optional().describe("Inclusive receivedAt lower bound, 'YYYY-MM-DD' (UTC)."),
        to: z.string().optional().describe("Inclusive receivedAt upper bound, 'YYYY-MM-DD' (UTC)."),
        minAmount: z.number().optional().describe('Only payments with extractedAmount >= this value (EGP). Applied in memory.'),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs. Default false.'),
        limit: z.number().int().optional().describe('Max payments. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const col = db.collection('sms_payments');
        const meta = metaFor('sms_payments');
        const fromTs = args.from ? dayStartTs(args.from, 'from') : undefined;
        const toTs = args.to ? dayEndTs(args.to, 'to') : undefined;

        let query: Query = col;
        let plan = 'ORDER BY receivedAt DESC';
        if (typeof args.matched === 'boolean') {
          query = query.where('isMatched', '==', args.matched);
          plan = 'isMatched == ? ORDER BY receivedAt DESC';
        }
        if (fromTs) query = query.where('receivedAt', '>=', fromTs);
        if (toTs) query = query.where('receivedAt', '<=', toTs);
        query = query.orderBy('receivedAt', 'desc');

        const minAmount = args.minAmount;
        const filter = allOf([
          eqFilter('provider', args.provider),
          typeof minAmount === 'number'
            ? (_j, s) => {
                const amount = s.get('extractedAmount');
                return typeof amount === 'number' && amount >= minAmount;
              }
            : undefined,
        ]);

        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
          filter,
          wideScan: Boolean(filter),
        });
        return { ...page, queryPlan: plan, currency: 'EGP' };
      }),
  );

  server.registerTool(
    'get_invoices',
    {
      title: 'List invoices',
      description:
        'Read the `invoices` collection. No composite indexes exist, so at most one equality filter runs in Firestore and the rest is filtered in memory over the 500 most recent scanned docs. ' +
        'Date filtering uses `createdAt` (every invoice has it) rather than issueDate. Amounts are in the invoice `currency` field (EGP/USD/SAR); see total, paidAmount and remainingAmount.',
      inputSchema: {
        status: z.enum(INVOICE_STATUSES).optional().describe('Invoice lifecycle status.'),
        clientPhone: z.string().optional().describe('Exact client phone (non-digits stripped before matching).'),
        from: z.string().optional().describe("Inclusive createdAt lower bound, 'YYYY-MM-DD' (UTC)."),
        to: z.string().optional().describe("Inclusive createdAt upper bound, 'YYYY-MM-DD' (UTC)."),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs. Default false.'),
        limit: z.number().int().optional().describe('Max invoices. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const col = db.collection('invoices');
        const meta = metaFor('invoices');
        const fromTs = args.from ? dayStartTs(args.from, 'from') : undefined;
        const toTs = args.to ? dayEndTs(args.to, 'to') : undefined;
        const phone = args.clientPhone ? digitsOnly(args.clientPhone) : undefined;

        let query: Query;
        let plan: string;
        const memoryFilters: Array<RowFilter | undefined> = [];

        if (phone) {
          query = col.where('clientPhone', '==', phone);
          plan = 'clientPhone == ? (document-id order)';
          memoryFilters.push(eqFilter('status', args.status), rangeFilter('createdAt', fromTs, toTs));
        } else if (fromTs || toTs) {
          let base: Query = col;
          if (fromTs) base = base.where('createdAt', '>=', fromTs);
          if (toTs) base = base.where('createdAt', '<=', toTs);
          query = base.orderBy('createdAt', 'desc');
          plan = 'createdAt RANGE ORDER BY createdAt DESC';
          memoryFilters.push(eqFilter('status', args.status));
        } else if (args.status) {
          query = col.where('status', '==', args.status);
          plan = 'status == ? (document-id order)';
        } else {
          query = col.orderBy('createdAt', 'desc');
          plan = 'ORDER BY createdAt DESC';
        }

        const filter = allOf(memoryFilters);
        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
          filter,
          wideScan: Boolean(filter),
        });
        return { ...page, queryPlan: plan };
      }),
  );

  server.registerTool(
    'get_salary_month',
    {
      title: 'Monthly payroll run',
      description:
        "Read one monthly payroll document `salaries/{YYYY-MM}` together with every `payroll_entries` row for that month (advances, penalties and bonuses, matched on monthKey). " +
        'The salary doc holds advertisingCost, additionalCosts, per-user designerPayouts / moderatorPayouts / managerPayouts and the `finalized` freeze flag. ' +
        'Payroll model: 30% of net profit to designers, 20% to moderators, ad spend carries +18% VAT, no manager salary line; a loss month zeroes pay. All amounts EGP.',
      inputSchema: {
        month: z.string().describe("Payroll month as 'YYYY-MM' (this is the salaries document id, e.g. '2026-07')."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ month }) =>
      guarded(async () => {
        if (!MONTH_RE.test(month)) {
          throw new McpToolError(`month must be formatted 'YYYY-MM' (received '${month}').`);
        }
        const db = getAdminDb();
        const [salarySnap, entrySnap] = await Promise.all([
          db.collection('salaries').doc(month).get(),
          db.collection('payroll_entries').where('monthKey', '==', month).limit(MAX_SCAN).get(),
        ]);

        const entryMeta = metaFor('payroll_entries');
        const entries = entrySnap.docs.map((d) => stripAlwaysSecret(docToJson(d, entryMeta)));

        return {
          month,
          salaryDocFound: salarySnap.exists,
          salary: salarySnap.exists ? stripAlwaysSecret(docToJson(salarySnap, metaFor('salaries'))) : null,
          payrollEntries: entries,
          payrollEntryCount: entries.length,
          payrollEntriesTruncated: entrySnap.size >= MAX_SCAN,
          currency: 'EGP',
        };
      }),
  );
}

// ── Team ────────────────────────────────────────────────────────────────────

function registerTeamTools(server: McpServer): void {
  server.registerTool(
    'list_users',
    {
      title: 'List staff and client accounts',
      description:
        'Read the `users` collection (staff + client accounts). Credential-shaped fields (fcmToken, passwordHash, tokens) are always stripped before returning. ' +
        '`users` has no composite indexes, so only one of `role` / `isActive` runs inside Firestore and the other is applied in memory. ' +
        'Useful fields: name, email, role, isActive, phoneNumber, allowedBrands (brand scoping; empty/absent = all brands), salaryType, attendanceProfile.',
      inputSchema: {
        role: z.enum(USER_ROLES).optional().describe('Account role.'),
        isActive: z.boolean().optional().describe('false = deactivated (locked out of the dashboard and Firebase Auth).'),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs. Default false.'),
        limit: z.number().int().optional().describe('Max users. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` (last uid) from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const col = db.collection('users');
        const meta = metaFor('users');

        let query: Query;
        let plan: string;
        const memoryFilters: Array<RowFilter | undefined> = [];

        if (args.role) {
          query = col.where('role', '==', args.role);
          plan = 'role == ? (document-id order)';
          if (typeof args.isActive === 'boolean') memoryFilters.push(eqFilter('isActive', args.isActive));
        } else if (typeof args.isActive === 'boolean') {
          query = col.where('isActive', '==', args.isActive);
          plan = 'isActive == ? (document-id order)';
        } else {
          query = col.orderBy('name', 'asc');
          plan = 'ORDER BY name ASC';
        }

        const filter = allOf(memoryFilters);
        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
          filter,
          wideScan: Boolean(filter),
        });
        return { ...page, queryPlan: plan };
      }),
  );

  server.registerTool(
    'get_attendance',
    {
      title: 'Employee attendance',
      description:
        'Read `employee_attendance` (document id `{YYYY-MM-DD}_{uid}`). Note the date field `ymd` is a STRING, so date ranges are plain string comparisons — no Timestamp conversion involved. ' +
        'Pass `date` + `uid` for a single record, `date` alone for a whole day (the `attendance_daily/{date}` precomputed roster snapshot is returned alongside it), or `uid` + `from`/`to` for one person over a period. ' +
        'The `uid` query (with or without `from`/`to`) orders by `ymd` DESC so the newest records come first — this needs the `employee_attendance (uid ASC, ymd DESC)` composite index deployed. ' +
        "Statuses: pending, present_offline (office), present_online (home), leave_planned, emergency, late_extended, absent. Deadline is 10:00 Africa/Cairo; Friday is off; over-quota home days cost 200 EGP/day via payroll_entries.",
      inputSchema: {
        date: z.string().optional().describe("A single day, 'YYYY-MM-DD'."),
        uid: z.string().optional().describe('Firebase uid of the employee.'),
        from: z.string().optional().describe("Inclusive range start, 'YYYY-MM-DD' (compared against the `ymd` string field)."),
        to: z.string().optional().describe("Inclusive range end, 'YYYY-MM-DD'."),
        limit: z.number().int().optional().describe('Max attendance rows. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const col = db.collection('employee_attendance');
        const meta = metaFor('employee_attendance');

        if (args.date && args.uid) {
          assertYmd(args.date, 'date');
          const snap = await col.doc(`${args.date}_${args.uid}`).get();
          return {
            mode: 'single',
            found: snap.exists,
            record: snap.exists ? stripAlwaysSecret(docToJson(snap, meta)) : null,
          };
        }

        let query: Query;
        let plan: string;
        const memoryFilters: Array<RowFilter | undefined> = [];

        if (args.date) {
          assertYmd(args.date, 'date');
          query = col.where('ymd', '==', args.date);
          plan = 'ymd == ? (document-id order)';
        } else if (args.uid) {
          // `ymd` is a STRING field (compare as strings — no Timestamp conversion). Pushing the
          // range into Firestore + orderBy('ymd','desc') keeps recent rows from falling off the
          // bounded scan. Needs the employee_attendance (uid ASC, ymd DESC) composite index.
          const from = args.from ? assertYmd(args.from, 'from') : undefined;
          const to = args.to ? assertYmd(args.to, 'to') : undefined;
          let base: Query = col.where('uid', '==', args.uid);
          if (from) base = base.where('ymd', '>=', from);
          if (to) base = base.where('ymd', '<=', to);
          query = base.orderBy('ymd', 'desc');
          plan =
            from || to
              ? 'uid == ? AND ymd RANGE ORDER BY ymd DESC (needs uid+ymd index)'
              : 'uid == ? ORDER BY ymd DESC (needs uid+ymd index)';
        } else if (args.from || args.to) {
          let base: Query = col;
          if (args.from) base = base.where('ymd', '>=', assertYmd(args.from, 'from'));
          if (args.to) base = base.where('ymd', '<=', assertYmd(args.to, 'to'));
          query = base.orderBy('ymd', 'desc');
          plan = 'ymd RANGE ORDER BY ymd DESC';
        } else {
          throw new McpToolError('Provide at least one of: date, uid, from, to.');
        }

        const filter = allOf(memoryFilters);
        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          filter,
          wideScan: Boolean(filter),
        });

        let roster: Record<string, unknown> | null = null;
        if (args.date && !args.uid) {
          const snap = await db.collection('attendance_daily').doc(args.date).get();
          roster = snap.exists ? stripAlwaysSecret(docToJson(snap, metaFor('attendance_daily'))) : null;
        }

        return { mode: 'list', queryPlan: plan, rosterSnapshot: roster, ...page };
      }),
  );

  server.registerTool(
    'get_activities',
    {
      title: 'Audit log (activities)',
      description:
        'Read the app-wide audit log `activities`, newest first. Composite indexes exist for (userId+createdAt), (type+createdAt), (entityType+entityId+createdAt) and (entityType+createdAt), so those combinations are chronological and efficient; anything else is filtered in memory over the 500 most recent rows. ' +
        "Activity types include task_created, task_updated, task_status_changed, task_assigned, task_completed, task_deleted, client_created, client_updated, payment_received, payment_updated, user_login, user_logout, file_uploaded, comment_added, notification_sent, bulk_action, conversation_opened, moderator_reply_sent, ai_reply_observed, ai_reply_intervened.",
      inputSchema: {
        userId: z.string().optional().describe('Firebase uid of the actor.'),
        entityType: z.enum(ACTIVITY_ENTITY_TYPES).optional().describe('Kind of object the activity is about.'),
        entityId: z.string().optional().describe('Id of the object (e.g. the taskId). Most efficient together with entityType.'),
        type: z.string().optional().describe("Activity type slug, e.g. 'task_status_changed' or 'moderator_reply_sent'."),
        includeDeleted: z.boolean().optional().describe('Include soft-deleted docs. Default false.'),
        limit: z.number().int().optional().describe('Max activities. Default 25, max 200.'),
        cursor: z.string().optional().describe('The `nextCursor` from the previous page.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      guarded(async () => {
        const db = getAdminDb();
        const col = db.collection('activities');
        const meta = metaFor('activities');

        let query: Query;
        let plan: string;
        const memoryFilters: Array<RowFilter | undefined> = [];

        if (args.entityType && args.entityId) {
          // Index: entityType ASC, entityId ASC, createdAt DESC
          query = col
            .where('entityType', '==', args.entityType)
            .where('entityId', '==', args.entityId)
            .orderBy('createdAt', 'desc');
          plan = 'entityType == ? AND entityId == ? ORDER BY createdAt DESC';
          memoryFilters.push(eqFilter('userId', args.userId), eqFilter('type', args.type));
        } else if (args.userId) {
          // Index: userId ASC, createdAt DESC
          query = col.where('userId', '==', args.userId).orderBy('createdAt', 'desc');
          plan = 'userId == ? ORDER BY createdAt DESC';
          memoryFilters.push(eqFilter('entityType', args.entityType), eqFilter('type', args.type));
        } else if (args.type) {
          // Index: type ASC, createdAt DESC
          query = col.where('type', '==', args.type).orderBy('createdAt', 'desc');
          plan = 'type == ? ORDER BY createdAt DESC';
          memoryFilters.push(eqFilter('entityType', args.entityType));
        } else if (args.entityType) {
          // Index: entityType ASC, createdAt ASC — the same index serves the reversed direction.
          query = col.where('entityType', '==', args.entityType).orderBy('createdAt', 'desc');
          plan = 'entityType == ? ORDER BY createdAt DESC';
        } else {
          query = col.orderBy('createdAt', 'desc');
          plan = 'ORDER BY createdAt DESC';
        }

        const filter = allOf(memoryFilters);
        const page = await fetchPage({
          query,
          cursorSource: col,
          meta,
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
          filter,
          wideScan: Boolean(filter),
        });
        return { ...page, queryPlan: plan };
      }),
  );

  server.registerTool(
    'get_moderator_performance',
    {
      title: 'Moderator performance (precomputed rollup)',
      description:
        'Aggregate moderator performance from the nightly `moderator_daily_stats` rollup (document id = `YYYY-MM-DD`, UTC). ' +
        'This reads at most one small document per day and sums them — it does NOT recompute from tasks/conversations, so it is cheap and matches the dashboard exactly. ' +
        'Defaults to the last 30 days; the range is hard-capped at 92 days. Days whose rollup has not run yet are reported in `missingDates` (the cron runs ~02:30). ' +
        'Per-moderator metrics: tasks, revenue (EGP), buyers, upsellTasks, pipeline, converted, conversations, activeConvs, msgsReplied, lateCount, respCount, ratingExcellent/Good/Poor/Total.',
      inputSchema: {
        from: z.string().optional().describe("Inclusive range start, 'YYYY-MM-DD' (UTC). Defaults to 29 days before `to`."),
        to: z.string().optional().describe("Inclusive range end, 'YYYY-MM-DD' (UTC). Defaults to today."),
        uid: z.string().optional().describe('Restrict the output to a single moderator uid.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ from, to, uid }) =>
      guarded(async () => {
        const db = getAdminDb();
        const toYmdStr = to ? assertYmd(to, 'to') : toYmd(new Date());
        const toMs = Date.parse(`${toYmdStr}T00:00:00.000Z`);
        const fromYmdStr = from ? assertYmd(from, 'from') : toYmd(new Date(toMs - 29 * 86400000));
        const fromMs = Date.parse(`${fromYmdStr}T00:00:00.000Z`);
        if (fromMs > toMs) throw new McpToolError(`'from' (${fromYmdStr}) is after 'to' (${toYmdStr}).`);

        const days = Math.round((toMs - fromMs) / 86400000) + 1;
        if (days > 92) {
          throw new McpToolError(`Range is ${days} days; the maximum is 92. Narrow 'from'/'to'.`);
        }

        const dates: string[] = [];
        for (let i = 0; i < days; i += 1) dates.push(toYmd(new Date(fromMs + i * 86400000)));

        const col = db.collection('moderator_daily_stats');
        const refs: DocumentReference[] = dates.map((d) => col.doc(d));
        const snaps = await db.getAll(...refs);

        const NUMERIC_KEYS = [
          'tasks',
          'revenue',
          'buyers',
          'upsellTasks',
          'pipeline',
          'converted',
          'conversations',
          'activeConvs',
          'msgsReplied',
          'lateCount',
          'respCount',
          'ratingExcellent',
          'ratingGood',
          'ratingPoor',
          'ratingTotal',
        ] as const;

        const totals = new Map<string, Record<string, number | string>>();
        const missingDates: string[] = [];
        const presentDates: string[] = [];

        for (let i = 0; i < snaps.length; i += 1) {
          const snap = snaps[i];
          if (!snap.exists) {
            missingDates.push(dates[i]);
            continue;
          }
          presentDates.push(dates[i]);
          const mods = snap.get('mods');
          if (!mods || typeof mods !== 'object') continue;
          for (const [modUid, raw] of Object.entries(mods as Record<string, unknown>)) {
            if (uid && modUid !== uid) continue;
            if (!raw || typeof raw !== 'object') continue;
            const row = raw as Record<string, unknown>;
            const acc = totals.get(modUid) ?? { uid: modUid, name: String(row.name ?? modUid) };
            if (typeof row.name === 'string' && row.name) acc.name = row.name;
            for (const key of NUMERIC_KEYS) {
              const value = row[key];
              if (typeof value === 'number' && Number.isFinite(value)) {
                acc[key] = (typeof acc[key] === 'number' ? (acc[key] as number) : 0) + value;
              } else if (!(key in acc)) {
                acc[key] = 0;
              }
            }
            totals.set(modUid, acc);
          }
        }

        const moderators = [...totals.values()].sort(
          (a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0),
        );

        const team: Record<string, number> = {};
        for (const key of NUMERIC_KEYS) {
          team[key] = moderators.reduce((sum, m) => sum + (Number(m[key]) || 0), 0);
        }

        return {
          range: { from: fromYmdStr, to: toYmdStr, days, boundaries: 'UTC' },
          source: 'moderator_daily_stats (nightly rollup, not recomputed)',
          datesWithData: presentDates.length,
          missingDates,
          moderators,
          team,
          currency: 'EGP',
        };
      }),
  );
}
