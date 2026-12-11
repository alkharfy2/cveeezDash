import { assignConversation } from '@/lib/whatsapp/assign';
import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';

function isConversationAssignment(collection: string, parentPath: string | undefined, data: Record<string, unknown>): boolean {
  return !parentPath && ['whatsapp_conversations', 'sales_whatsapp_conversations', 'gateway_conversations', 'messenger_conversations'].includes(collection)
    && (typeof data.assignedModerator === 'string' || data.assignedModerator === null);
}

/**
 * Layer B — generic ("power") MCP tools: schema discovery, arbitrary reads and,
 * for the admin server only, arbitrary writes.
 *
 * SECURITY NOTE: every tool in this file runs through the Firebase **Admin SDK**,
 * which bypasses `firestore.rules` entirely. `./registry` is therefore the ONLY
 * enforcement layer that exists here — `readable`, `write: 'locked'`,
 * `lockedFields` and `secretFields` are what stand between a model and the
 * production database. Never reach Firestore in this file without first going
 * through `assertReadable` / `assertWritable` / `assertFieldsWritable`.
 *
 * The viewer server never even registers the mutating tools, so they do not
 * appear in `tools/list`; each write callback re-checks the role anyway.
 */

import { z } from 'zod';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';

import { getAdminDb } from '@/lib/firebase-admin';
import { McpToolError } from './errors';
import {
  MCP_COLLECTIONS,
  assertPathAllowed,
  assertFieldsWritable,
  assertReadable,
  assertWritable,
  type McpCollectionMeta,
} from './registry';
import { clampLimit, docToJson, guarded, MCP_SCAN_BUDGET, MCP_SCAN_LIMITED_NOTE, toPlainJson } from './serialize';
import { assertConversationWritable, assertMcpDocumentWritable, createMcpVisibilityChecker, isMcpDocumentVisible } from './sanad-policy';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpRole } from './oauth';
import { countMcpJobs, isSanadJobCollection } from './job-visibility';

/* -------------------------------------------------------------------------- */
/*  Shared schema pieces                                                       */
/* -------------------------------------------------------------------------- */

/** Every Firestore `where()` operator, exposed verbatim to the model. */
const WHERE_OPS = [
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  'array-contains',
  'array-contains-any',
  'in',
  'not-in',
] as const;

type WhereOp = (typeof WHERE_OPS)[number];

/** Operators whose value MUST be an array. */
const ARRAY_OPS: ReadonlySet<string> = new Set(['in', 'not-in', 'array-contains-any']);

/** Raw zod shape for one `where` clause. Wrapped in `z.object()` inside arrays. */
const filterSchema = {
  field: z
    .string()
    .min(1)
    .describe('Document field to filter on. Dotted paths reach into maps, e.g. "meta.source".'),
  op: z
    .enum(WHERE_OPS)
    .describe(
      'Firestore comparison operator. "in"/"array-contains-any" take an array of up to 30 values; "not-in" up to 10. ' +
        'NOTE: "!=" and "not-in" ALSO exclude documents that lack the field entirely (Firestore treats an absent field as non-matching), so to keep absent-field documents use "in" with the complement set instead of excluding.',
    ),
  value: z
    .union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(z.union([z.string(), z.number(), z.boolean()])),
    ])
    .describe(
      'Value to compare against. Date handling (only for fields the registry does NOT declare as plain strings): a full ISO-8601 datetime ' +
        '(e.g. "2026-07-01T00:00:00.000Z") becomes an exact Timestamp; a zone-less datetime (e.g. "2026-07-01T00:00:00") is read as UTC; ' +
        'a bare date (e.g. "2026-07-01") becomes a UTC day boundary chosen by the operator (">="/">" = start of day, "<="/"<" = end of day, ' +
        '"==" is expanded to match the whole day). Fields declared as strings (e.g. "ymd", "date") are compared verbatim.',
    ),
};

const filterObject = z.object(filterSchema);
type FilterInput = z.infer<typeof filterObject>;

const limitField = z
  .number()
  .int()
  .optional()
  .describe('Page size, 1-200. Defaults to 25. Values above 200 are clamped.');

const cursorField = z
  .string()
  .optional()
  .describe(
    'Pagination cursor: the "nextCursor" returned by the previous call (a document id, or a full document path for subcollection-group queries). Omit for the first page.',
  );

const includeDeletedField = z
  .boolean()
  .optional()
  .describe(
    'When true, soft-deleted documents (deleted === true) are included. Defaults to false, which hides them.',
  );

const parentPathField = z
  .string()
  .optional()
  .describe(
    'Parent document path for a subcollection, e.g. "tasks/abc123". Required to target one specific parent; omit to query the same-named subcollection across ALL parents (a collection-group query).',
  );

/* -------------------------------------------------------------------------- */
/*  Value coercion                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Full ISO-8601 datetime with an explicit zone (`Z` or `±HH:MM`) — exactly what
 * `toPlainJson` emits for a Firestore Timestamp, so a value copied out of a read
 * result and pasted into a filter round-trips correctly.
 */
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Zone-less datetime (`toPlainJson` never emits this — a caller typed it). Read as UTC. */
const ZONELESS_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?$/;

/** Bare calendar date with no time component. */
const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Converts date-like strings to Firestore Timestamps so comparisons against a
 * Timestamp field behave, and leaves everything else alone. Operator-aware:
 * a bare `YYYY-MM-DD` maps to the START of its UTC day for `>=`/`>` and the END
 * of its UTC day for `<=`/`<` (a bare-date `==` is handled by the caller via a
 * full-day range expansion). Full and zone-less datetimes keep their exact
 * instant (zone-less is assumed UTC).
 */
function coerceValue(value: unknown, op?: WhereOp): unknown {
  if (typeof value === 'string') {
    if (ISO_DATETIME.test(value)) {
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? value : Timestamp.fromDate(d);
    }
    if (ZONELESS_DATETIME.test(value)) {
      const d = new Date(`${value}Z`);
      return Number.isNaN(d.getTime()) ? value : Timestamp.fromDate(d);
    }
    if (BARE_DATE.test(value)) {
      const endOfDay = op === '<=' || op === '<';
      const suffix = endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z';
      const ms = Date.parse(`${value}${suffix}`);
      return Number.isNaN(ms) ? value : Timestamp.fromMillis(ms);
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => coerceValue(v, op));
  return value;
}

/**
 * Write-side counterpart of {@link coerceValue}: recursively converts a full
 * ISO-8601 datetime OR a bare `YYYY-MM-DD` string into a Firestore Timestamp
 * (start-of-day, UTC, for a bare date) so a value round-tripped out of a read
 * result is stored back as a Timestamp rather than a string. Everything else —
 * including zone-less datetimes and arbitrary numeric strings — is left as-is.
 */
function coerceWriteValue(value: unknown): unknown {
  if (typeof value === 'string') {
    if (ISO_DATETIME.test(value)) {
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? value : Timestamp.fromDate(d);
    }
    if (BARE_DATE.test(value)) {
      const ms = Date.parse(`${value}T00:00:00.000Z`);
      return Number.isNaN(ms) ? value : Timestamp.fromMillis(ms);
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(coerceWriteValue);
  if (value && typeof value === 'object') {
    // Only walk plain objects; never mutate exotic values a caller might pass.
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = coerceWriteValue(v);
    }
    return out;
  }
  return value;
}

/* -------------------------------------------------------------------------- */
/*  Path helpers                                                               */
/* -------------------------------------------------------------------------- */

function splitPath(path: string): string[] {
  return path.split('/').filter((s) => s.length > 0);
}

/**
 * Validates a `parentPath` points at a document (even number of segments).
 *
 * Also blocks `parentPath` from being used as a back door into a collection the
 * registry explicitly marks unreadable, or into the MCP server's own OAuth
 * credential store — checked for EVERY collection segment along the path (each
 * even index), not just the root, so a deep path cannot tunnel through an
 * unreadable collection. Unknown collections are allowed through: the registry
 * does not necessarily list every parent of a registered subcollection, and the
 * subcollection's own `readable` flag is the real gate.
 */
function assertParentPath(parentPath: string): string {
  assertPathAllowed(parentPath);
  const segments = splitPath(parentPath);
  if (segments.length === 0) {
    throw new McpToolError('parentPath must not be empty. Use a document path like "tasks/abc123".');
  }
  if (segments.length % 2 !== 0) {
    throw new McpToolError(
      `parentPath "${parentPath}" is not a document path. A document path has an even number of segments, e.g. "tasks/abc123" or "tasks/abc123/subthing/def456".`,
    );
  }
  return segments.join('/');
}

/** Validates a document id: a single non-empty segment, no slashes. */
function assertDocId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) throw new McpToolError('Document id must not be empty.');
  if (trimmed.includes('/')) {
    throw new McpToolError(
      `Document id "${id}" must not contain "/". To reach a subcollection document pass the parent document path in "parentPath" and the plain id in "id".`,
    );
  }
  if (trimmed === '.' || trimmed === '..') {
    throw new McpToolError(`Document id "${id}" is not a valid Firestore id.`);
  }
  // Firestore reserves ids matching __.*__ and rejects them with an opaque
  // gRPC INVALID_ARGUMENT; catch it here so the message is actionable.
  if (/^__.*__$/.test(trimmed)) {
    throw new McpToolError(
      `Document id "${id}" is reserved by Firestore (ids may not start and end with a double underscore). Choose a different id.`,
    );
  }
  if (Buffer.byteLength(trimmed, 'utf8') > 1500) {
    throw new McpToolError(`Document id is too long (Firestore allows at most 1500 bytes).`);
  }
  return trimmed;
}

/**
 * Resolves a single document reference, honouring `parentPath` for subcollections.
 * The caller is responsible for having run `assertReadable` / `assertWritable`.
 */
function resolveRef(
  collection: string,
  id: string,
  parentPath?: string,
): FirebaseFirestore.DocumentReference {
  const docId = assertDocId(id);
  const colId = assertDocId(collection);
  const parent = parentPath ? assertParentPath(parentPath) : undefined;
  assertPathAllowed(parent ? `${parent}/${colId}/${docId}` : `${colId}/${docId}`);
  const db = getAdminDb();
  if (parentPath) {
    return db.doc(parent!).collection(colId).doc(docId);
  }
  return db.collection(colId).doc(docId);
}

/* -------------------------------------------------------------------------- */
/*  Query building                                                             */
/* -------------------------------------------------------------------------- */

interface BuiltQuery {
  /** Filtered (and optionally ordered) query, without limit or cursor applied. */
  query: FirebaseFirestore.Query;
  /** Concrete collection reference, or null for a collection-group query. */
  colRef: FirebaseFirestore.CollectionReference | null;
  /** True when this spans every parent (subcollection without a parentPath). */
  isGroup: boolean;
  meta: McpCollectionMeta;
  /** Optional caveat surfaced to the caller (e.g. collection-group ordering). */
  note?: string;
}

/**
 * True when the registry declares this top-level field as a plain string, so a
 * date-shaped value must be compared verbatim rather than converted to a
 * Timestamp (e.g. `employee_attendance.ymd`, `attendance_daily.date`).
 */
function isDeclaredStringField(meta: McpCollectionMeta, field: string): boolean {
  const declared = meta.keyFields[field.split('.')[0]];
  return typeof declared === 'string' && declared.trim().toLowerCase().startsWith('string');
}

/** Builds the base (unpaged) query for a read/query tool call. */
function buildBaseQuery(input: {
  collection: string;
  filters?: FilterInput[];
  orderBy?: string;
  orderDirection?: 'asc' | 'desc';
  parentPath?: string;
  fields?: string[];
  includeDeleted?: boolean;
  /** Suppresses the registry's defaultOrderBy (used when sampling for shape inference). */
  noDefaultOrderBy?: boolean;
  cursor?: string;
}): BuiltQuery {
  if (input.parentPath) assertParentPath(input.parentPath);
  if (input.cursor?.includes('/')) assertParentPath(input.cursor);
  assertPathAllowed(input.collection);
  const meta = assertReadable(input.collection);
  const db = getAdminDb();
  const colId = assertDocId(input.collection);

  let colRef: FirebaseFirestore.CollectionReference | null = null;
  let query: FirebaseFirestore.Query;
  let isGroup = false;

  if (input.parentPath) {
    colRef = db.doc(assertParentPath(input.parentPath)).collection(colId);
    query = colRef;
  } else if (meta.scope === 'sub') {
    // Subcollection with no parent given → span every parent.
    isGroup = true;
    query = db.collectionGroup(colId);
  } else {
    colRef = db.collection(colId);
    query = colRef;
  }

  // A redacted (secretField) column must not be filterable / orderable /
  // projectable: those paths leak the value back through a count/order oracle.
  const secrets = new Set(meta.secretFields ?? []);
  const rejectSecret = (field: string): void => {
    if (secrets.has(field.split('.')[0])) {
      throw new McpToolError(
        `Field "${field}" on "${meta.name}" is redacted and cannot be filtered, ordered, or projected.`,
      );
    }
  };

  const filters = input.filters ?? [];
  if (filters.length > 10) {
    throw new McpToolError('At most 10 filters are allowed in a single query.');
  }
  for (const f of filters) {
    rejectSecret(f.field);
    if (ARRAY_OPS.has(f.op) && !Array.isArray(f.value)) {
      throw new McpToolError(
        `Operator "${f.op}" on field "${f.field}" requires an array value, e.g. ["a","b"].`,
      );
    }
    if (!ARRAY_OPS.has(f.op) && Array.isArray(f.value)) {
      throw new McpToolError(
        `Operator "${f.op}" on field "${f.field}" does not accept an array value. Use "in", "not-in" or "array-contains-any" for arrays.`,
      );
    }
    // Firestore's own disjunction limits, caught here with an actionable message
    // instead of a raw gRPC INVALID_ARGUMENT.
    if (Array.isArray(f.value)) {
      if ((f.op === 'in' || f.op === 'array-contains-any') && f.value.length > 30) {
        throw new McpToolError(
          `Operator "${f.op}" on field "${f.field}" accepts at most 30 values (got ${f.value.length}).`,
        );
      }
      if (f.op === 'not-in' && f.value.length > 10) {
        throw new McpToolError(
          `Operator "not-in" on field "${f.field}" accepts at most 10 values (got ${f.value.length}).`,
        );
      }
    }

    const coerce = !isDeclaredStringField(meta, f.field);
    if (coerce && f.op === '==' && typeof f.value === 'string' && BARE_DATE.test(f.value)) {
      // A bare date can never equal a Timestamp exactly, so an `==` would match
      // nothing. Expand it to the full UTC day it names.
      query = query
        .where(f.field, '>=', coerceValue(f.value, '>='))
        .where(f.field, '<=', coerceValue(f.value, '<='));
    } else {
      const value = coerce ? coerceValue(f.value, f.op as WhereOp) : f.value;
      query = query.where(f.field, f.op as WhereOp, value);
    }
  }

  const orderBy =
    input.orderBy ??
    // Only fall back to the registry default for a concrete collection with no
    // filters. A filter would need a composite index the caller never asked for,
    // and a collection-group query has no such index at all — either would fail
    // with FAILED_PRECONDITION.
    (!isGroup && filters.length === 0 && !input.noDefaultOrderBy ? meta.defaultOrderBy : undefined);

  let note: string | undefined;
  if (orderBy) {
    rejectSecret(orderBy);
    query = query.orderBy(orderBy, input.orderDirection ?? 'desc');
    if (isGroup) {
      note =
        'This is a collection-group query (no parentPath). Ordering it needs a collection-group composite index that may not exist in this project; if it fails with FAILED_PRECONDITION, drop orderBy.';
    }
  }

  if (input.fields && input.fields.length > 0) {
    for (const field of input.fields) rejectSecret(field);
    // `select()` drops every unlisted field, which would break the in-memory
    // soft-delete filter — so always keep `deleted` in the projection.
    const projection = new Set(input.fields);
    if (input.collection === 'gateway_messages') { projection.add('privacy'); projection.add('conversationId'); }
    if (input.collection === 'gateway_conversations') projection.add('sanad');
    if (isSanadJobCollection(input.collection)) projection.add('synthetic');
    if (!input.includeDeleted) projection.add('deleted');
    query = query.select(...projection);
  }

  return { query, colRef, isGroup, meta, note };
}

/** Resolves a pagination cursor into a snapshot usable with `startAfter`. */
async function cursorSnapshot(
  cursor: string,
  colRef: FirebaseFirestore.CollectionReference | null,
): Promise<FirebaseFirestore.DocumentSnapshot> {
  const raw = cursor.trim();
  if (!raw) throw new McpToolError('cursor must not be an empty string. Omit it for the first page.');
  if (raw.includes('/')) assertParentPath(raw);
  const db = getAdminDb();

  let snap: FirebaseFirestore.DocumentSnapshot;
  if (raw.includes('/')) {
    snap = await db.doc(assertParentPath(raw)).get();
  } else {
    if (!colRef) {
      throw new McpToolError(
        'For a collection-group query the cursor must be the full document path ("_path" of the last item from the previous page), not a bare id.',
      );
    }
    snap = await colRef.doc(assertDocId(raw)).get();
  }

  if (!snap.exists) {
    throw new McpToolError(
      `Cursor document "${cursor}" no longer exists, so pagination cannot resume from it. Re-run the query without a cursor.`,
    );
  }
  return snap;
}

interface PagedResult {
  count: number;
  items: Array<Record<string, unknown>>;
  nextCursor: string | null;
  hasMore?: boolean;
  scanLimited?: boolean;
  note?: string;
}

/** Runs a built query with paging + the soft-delete filter. */
async function runPagedQuery(
  built: BuiltQuery,
  opts: { limit?: number; cursor?: string; includeDeleted?: boolean },
): Promise<PagedResult> {
  const pageSize = clampLimit(opts.limit);

  // Firestore cannot express "field is absent OR != true", so soft-deleted docs
  // are filtered in memory. Over-fetch so a page mostly full of deleted docs
  // still returns a usable page, then slice back down to the requested size.
  const fetchLimit = opts.includeDeleted ? pageSize : Math.min(pageSize * 2 + 10, 500);

  let q = built.query;
  if (opts.cursor) {
    q = q.startAfter(await cursorSnapshot(opts.cursor, built.colRef));
  }
  // If an entire window is private, continue internally instead of returning
  // a protected document id/path as the pagination cursor.
  let snap: FirebaseFirestore.QuerySnapshot;
  let kept: FirebaseFirestore.QueryDocumentSnapshot[];
  let scanned = 0;
  let windows = 0;
  let scanExhausted = false;
  let scanLimited = false;
  const isVisible = createMcpVisibilityChecker();
  do {
    const windowLimit = Math.min(fetchLimit, MCP_SCAN_BUDGET.maxDocuments - scanned);
    snap = await q.limit(windowLimit).get();
    scanned += snap.size;
    windows++;
    scanExhausted = snap.size < windowLimit;
    kept = [];
    for (const doc of snap.docs) {
      try { assertPathAllowed(doc.ref.path); }
      catch { continue; }
      if (!opts.includeDeleted && doc.get('deleted') === true) continue;
      if (!await isVisible(doc)) continue;
      kept.push(doc);
    }
    if (kept.length || scanExhausted) break;
    if (windows >= MCP_SCAN_BUDGET.maxWindows || scanned >= MCP_SCAN_BUDGET.maxDocuments) {
      scanLimited = true;
      break;
    }
    q = q.startAfter(snap.docs[snap.docs.length - 1]);
  } while (true);

  const page = kept.slice(0, pageSize);
  const items = page.map((d) => docToJson(d, built.meta));
  const hasMore = !scanExhausted || kept.length > pageSize;
  const last = page[page.length - 1];
  const nextCursor = hasMore && last ? (built.isGroup ? last.ref.path : last.id) : null;

  return {
    count: items.length, items, nextCursor,
    ...(scanLimited ? { hasMore: true, scanLimited: true, note: MCP_SCAN_LIMITED_NOTE } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/*  Field-shape inference (describe_collection)                                */
/* -------------------------------------------------------------------------- */

function typeOfValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) return 'bytes';
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) {
    const inner = new Set(value.slice(0, 5).map(typeOfValue));
    return `array<${inner.size ? [...inner].join('|') : 'empty'}>`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toDate === 'function') return 'timestamp';
    if (typeof obj._latitude === 'number' && typeof obj._longitude === 'number') return 'geopoint';
    if (typeof obj.path === 'string' && typeof obj.id === 'string') return 'reference';
    return 'map';
  }
  return 'unknown';
}

/* -------------------------------------------------------------------------- */
/*  Registration                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Registers the generic Layer B tools on `server`.
 *
 * Read tools are registered for every role. Mutating tools are registered ONLY
 * when `role === 'admin'`, so a viewer client never sees them in `tools/list`.
 */
export function registerGenericTools(server: McpServer, role: McpRole): void {
  // The viewer server registers no write tools, so it must not advertise any
  // collection as writable — otherwise the model is told it can write here.
  const canWrite = role === 'admin';
  const readOnlyLockReason = 'This is the read-only viewer server; no write tools exist here.';

  /* ------------------------------ READ TOOLS ----------------------------- */

  server.registerTool(
    'list_collections',
    {
      title: 'List Firestore collections',
      description:
        'Start here. Lists every Firestore collection this server can reach, what it holds, and whether it is writable. Use the returned "name" values with the other tools, and check "indexedQueries" before combining filters with orderBy.',
      inputSchema: {
        domain: z
          .string()
          .optional()
          .describe(
            'Optional case-insensitive substring filter matched against each collection name and purpose, e.g. "task", "whatsapp", "payment". Omit to list everything.',
          ),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ domain }: { domain?: string }) =>
      guarded(async () => {
        const needle = domain?.trim().toLowerCase();
        const rows = MCP_COLLECTIONS.filter((c) => c.readable)
          .filter((c) =>
            needle
              ? c.name.toLowerCase().includes(needle) || c.purpose.toLowerCase().includes(needle)
              : true,
          )
          .map((c) => ({
            name: c.name,
            scope: c.scope,
            pattern: c.pattern ?? null,
            purpose: c.purpose,
            sensitivity: c.sensitivity,
            write: canWrite ? c.write : 'locked',
            lockReason: canWrite ? c.lockReason ?? null : c.lockReason ?? readOnlyLockReason,
            lockedFields: c.lockedFields ?? [],
            indexedQueries: c.indexedQueries ?? [],
          }));

        return {
          count: rows.length,
          filter: needle ?? null,
          collections: rows,
          note: canWrite
            ? 'Call describe_collection next to see the real field shape of a collection before querying it.'
            : 'This is the read-only viewer server: every collection is reported with write:"locked" because no write tool exists here. Call describe_collection next to see the real field shape of a collection before querying it.',
        };
      }),
  );

  server.registerTool(
    'describe_collection',
    {
      title: 'Describe a collection',
      description:
        'Returns the registry metadata for one collection plus a field map inferred from a few real documents (field name, type, how many sampled docs had it). Use this before writing filters so you use fields that actually exist. Secret fields are never returned.',
      inputSchema: {
        collection: z
          .string()
          .describe('Exact collection id, as returned by list_collections (case-sensitive).'),
        sampleSize: z
          .number()
          .int()
          .optional()
          .describe('How many documents to sample for shape inference. Default 3, max 10.'),
        parentPath: parentPathField,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({
      collection,
      sampleSize,
      parentPath,
    }: {
      collection: string;
      sampleSize?: number;
      parentPath?: string;
    }) =>
      guarded(async () => {
        const meta = assertReadable(collection);
        const size =
          typeof sampleSize === 'number' && Number.isFinite(sampleSize)
            ? Math.min(Math.max(Math.floor(sampleSize), 1), 10)
            : 3;

        // No ordering while sampling: orderBy silently excludes documents that
        // lack the field, which would defeat the point of shape inference.
        const built = buildBaseQuery({ collection, parentPath, noDefaultOrderBy: true });
        const snap = await built.query.limit(size).get();

        const secrets = new Set(meta.secretFields ?? []);
        const seen = new Map<string, { types: Set<string>; present: number }>();
        let sampledDocs = 0;
        const isVisible = createMcpVisibilityChecker();

        for (const doc of snap.docs) {
          try { assertPathAllowed(doc.ref.path); }
          catch { continue; }
          if (!await isVisible(doc)) continue;
          sampledDocs++;
          const data = doc.data() as Record<string, unknown>;
          for (const [key, value] of Object.entries(data)) {
            const entry = seen.get(key) ?? { types: new Set<string>(), present: 0 };
            entry.present += 1;
            entry.types.add(secrets.has(key) ? '[redacted]' : typeOfValue(value));
            seen.set(key, entry);
          }
        }

        const observedFields = [...seen.entries()]
          .sort((a, b) => b[1].present - a[1].present || a[0].localeCompare(b[0]))
          .map(([field, entry]) => ({
            field,
            type: [...entry.types].join(' | '),
            presentInSampled: entry.present,
          }));

        return {
          registry: toPlainJson({
            name: meta.name,
            scope: meta.scope,
            pattern: meta.pattern ?? null,
            purpose: meta.purpose,
            keyFields: meta.keyFields,
            sensitivity: meta.sensitivity,
            write: canWrite ? meta.write : 'locked',
            lockReason: canWrite ? meta.lockReason ?? null : meta.lockReason ?? readOnlyLockReason,
            lockedFields: meta.lockedFields ?? [],
            secretFields: meta.secretFields ?? [],
            defaultOrderBy: meta.defaultOrderBy ?? null,
            indexedQueries: meta.indexedQueries ?? [],
          }),
          sampledDocs,
          collectionGroup: built.isGroup,
          observedFields,
          note:
            sampledDocs === 0
              ? 'No documents were sampled, so observedFields is empty. The collection may be empty, or (for a subcollection) you may need to pass parentPath.'
              : 'observedFields reflects only the sampled documents. Firestore is schemaless — other documents may have different fields.',
        };
      }),
  );

  server.registerTool(
    'read_collection',
    {
      title: 'Read documents from a collection',
      description:
        'Reads a page of documents with optional filters and ordering. WARNING: combining "filters" with "orderBy" needs a matching composite index — without one Firestore throws FAILED_PRECONDITION. Check "indexedQueries" from list_collections first, or simply drop the orderBy. Soft-deleted documents are hidden unless includeDeleted is true.',
      inputSchema: {
        collection: z.string().describe('Exact collection id from list_collections.'),
        filters: z
          .array(filterObject)
          .max(10)
          .optional()
          .describe(
            'Up to 10 where-clauses, ANDed together. Firestore allows at most one field with a range/inequality operator unless a composite index covers the combination.',
          ),
        orderBy: z
          .string()
          .optional()
          .describe(
            'Field to sort by. Documents missing this field are excluded by Firestore. Omit to avoid composite-index errors when filters are present.',
          ),
        orderDirection: z
          .enum(['asc', 'desc'])
          .optional()
          .describe('Sort direction; defaults to "desc" (newest first) when orderBy is used.'),
        limit: limitField,
        cursor: cursorField,
        includeDeleted: includeDeletedField,
        parentPath: parentPathField,
        fields: z
          .array(z.string())
          .optional()
          .describe(
            'Only return these fields (Firestore projection). Strongly recommended on wide documents — it keeps results small and avoids truncation. The "deleted" field is always fetched internally for filtering.',
          ),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args: {
      collection: string;
      filters?: FilterInput[];
      orderBy?: string;
      orderDirection?: 'asc' | 'desc';
      limit?: number;
      cursor?: string;
      includeDeleted?: boolean;
      parentPath?: string;
      fields?: string[];
    }) =>
      guarded(async () => {
        const built = buildBaseQuery(args);
        const page = await runPagedQuery(built, {
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
        });
        return {
          collection: built.meta.name,
          collectionGroup: built.isGroup,
          ...(built.note ? { collectionGroupNote: built.note } : {}),
          ...page,
        };
      }),
  );

  server.registerTool(
    'read_document',
    {
      title: 'Read one document by id',
      description:
        'Fetches a single document by its id. Returns a clear "not found" result instead of an error when the document does not exist. Soft-deleted documents are still returned, flagged with a "_note".',
      inputSchema: {
        collection: z.string().describe('Exact collection id from list_collections.'),
        id: z.string().describe('Document id (a single path segment — must not contain "/").'),
        parentPath: parentPathField,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ collection, id, parentPath }: { collection: string; id: string; parentPath?: string }) =>
      guarded(async () => {
        const meta = assertReadable(collection);
        if (meta.scope === 'sub' && !parentPath) {
          throw new McpToolError(
            `"${meta.name}" is a subcollection (${meta.pattern ?? 'sub'}). Pass "parentPath" (e.g. the parent document path) to read a document from it.`,
          );
        }
        const ref = resolveRef(collection, id, parentPath);
        const snap = await ref.get();
        if (!snap.exists || !await isMcpDocumentVisible(snap)) {
          return {
            found: false,
            path: ref.path,
            message: `No document with id "${id}" in "${collection}".`,
          };
        }
        const doc = docToJson(snap, meta);
        if ((snap.get('deleted') as unknown) === true) {
          doc._note = 'this document is soft-deleted';
        }
        return { found: true, document: doc };
      }),
  );

  server.registerTool(
    'query_collection',
    {
      title: 'Compound query over a collection',
      description:
        'Multi-clause query tool: AND together several where-clauses (equality, ranges, in/array-contains) over one collection. Set countOnly to get just the number of matches via a cheap Firestore aggregate that never truncates. Composite-index rules apply: filters + orderBy may throw FAILED_PRECONDITION unless the index exists.',
      inputSchema: {
        collection: z.string().describe('Exact collection id from list_collections.'),
        filters: z
          .array(filterObject)
          .max(10)
          .optional()
          .describe(
            'Up to 10 where-clauses, ANDed together. ISO-8601 datetime strings are converted to Timestamps automatically, so date ranges work with "<"/">=".',
          ),
        orderBy: z
          .string()
          .optional()
          .describe('Field to sort by. Ignored when countOnly is true. Requires a composite index when combined with filters.'),
        orderDirection: z
          .enum(['asc', 'desc'])
          .optional()
          .describe('Sort direction; defaults to "desc".'),
        countOnly: z
          .boolean()
          .optional()
          .describe(
            'When true, returns only { count } using a Firestore aggregate query. Cheap and never truncated. NOTE: an aggregate cannot skip soft-deleted documents, so the count includes them.',
          ),
        limit: limitField,
        cursor: cursorField,
        includeDeleted: includeDeletedField,
        parentPath: parentPathField,
        fields: z
          .array(z.string())
          .optional()
          .describe('Only return these fields (Firestore projection). Ignored when countOnly is true.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args: {
      collection: string;
      filters?: FilterInput[];
      orderBy?: string;
      orderDirection?: 'asc' | 'desc';
      countOnly?: boolean;
      limit?: number;
      cursor?: string;
      includeDeleted?: boolean;
      parentPath?: string;
      fields?: string[];
    }) =>
      guarded(async () => {
        if (args.cursor?.includes('/')) assertParentPath(args.cursor);
        if (args.countOnly && (args.collection === 'gateway_conversations' || args.collection === 'gateway_messages' || args.collection === 'notes')) {
          assertReadable(args.collection);
          if (args.parentPath) assertParentPath(args.parentPath);
          throw new McpToolError('Aggregate counts are unavailable for conversations and notes with private Sanad records. Use a paged read.');
        }
        if (args.countOnly) {
          // No orderBy / projection / cursor: aggregates only need the filters.
          const counted = buildBaseQuery({
            collection: args.collection,
            filters: args.filters,
            parentPath: args.parentPath,
          });
          if (isSanadJobCollection(args.collection)) return {
            collection: counted.meta.name, collectionGroup: counted.isGroup,
            count: await countMcpJobs(getAdminDb(), counted.query),
            note: 'Synthetic simulator jobs are excluded, including when real documents omit the marker. Soft-deleted documents are included.',
          };
          // Counts stay server-side aggregates: reading every document of a collection group to filter
          // paths would bill one read per document. Credential collections keep no subcollections
          // (sanad_oauth* are flat documents), so a group count can never include them.
          const agg = await counted.query.count().get();
          return {
            collection: counted.meta.name,
            collectionGroup: counted.isGroup,
            count: agg.data().count,
            note: 'Aggregate count includes soft-deleted documents; Firestore cannot exclude a possibly-absent field in an aggregate.',
          };
        }

        const built = buildBaseQuery(args);
        const page = await runPagedQuery(built, {
          limit: args.limit,
          cursor: args.cursor,
          includeDeleted: args.includeDeleted,
        });
        return {
          collection: built.meta.name,
          collectionGroup: built.isGroup,
          ...(built.note ? { collectionGroupNote: built.note } : {}),
          ...page,
        };
      }),
  );

  /* ------------------------------ WRITE TOOLS ---------------------------- */
  // Registered for the admin server only, so the viewer's tools/list is
  // read-only by construction. Each callback re-checks the role anyway.
  if (role !== 'admin') return;

  /** Defence in depth: a viewer role must never reach a mutation body. */
  function assertAdmin(): void {
    if (role !== 'admin') {
      throw new McpToolError('This tool requires the admin MCP server; the current token is read-only.');
    }
  }

  /** Adds a default field only when it is absent and not write-locked. */
  function withDefault(
    data: Record<string, unknown>,
    meta: McpCollectionMeta,
    field: string,
    value: unknown,
  ): void {
    if (Object.prototype.hasOwnProperty.call(data, field)) return;
    if (meta.lockedFields?.includes(field)) return;
    data[field] = value;
  }

  server.registerTool(
    'create_document',
    {
      title: 'Create a document',
      description:
        'Creates a new document in a writable collection. Adds createdAt and createdVia:"mcp" when absent. If you pass an explicit id, the write fails rather than overwriting an existing document — use update_document to change one. Full ISO-8601 datetime strings and bare "YYYY-MM-DD" dates are stored as Firestore Timestamps (so they round-trip with reads); everything else is stored as given.',
      inputSchema: {
        collection: z.string().describe('Exact collection id. Must not be write-locked in the registry.'),
        data: z
          .record(z.unknown())
          .describe('Field map to store. Locked fields listed by list_collections are rejected.'),
        id: z
          .string()
          .optional()
          .describe('Optional explicit document id. Omit to let Firestore generate one.'),
        parentPath: parentPathField,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({
      collection,
      data,
      id,
      parentPath,
    }: {
      collection: string;
      data: Record<string, unknown>;
      id?: string;
      parentPath?: string;
    }) =>
      guarded(async () => {
        assertAdmin();
        const meta = assertWritable(collection);
        if (!data || Object.keys(data).length === 0) {
          throw new McpToolError('"data" must contain at least one field.');
        }
        assertFieldsWritable(meta, data);

        const payload: Record<string, unknown> = {
          ...(coerceWriteValue(data) as Record<string, unknown>),
            ...(!parentPath && ['whatsapp_conversations', 'sales_whatsapp_conversations', 'gateway_conversations', 'messenger_conversations'].includes(collection)
              && (typeof data.assignedModerator === 'string' || data.assignedModerator === null)
              ? assignmentLogFields(data.assignedModerator, 'mcp') : {}),
        };
        withDefault(payload, meta, 'createdAt', Timestamp.now());
        withDefault(payload, meta, 'createdVia', 'mcp');

        if (parentPath) assertParentPath(parentPath);
        if (id) assertDocId(id);
        assertPathAllowed(collection);
        const db = getAdminDb();
        const colId = assertDocId(collection);
        const colRef = parentPath
          ? db.doc(assertParentPath(parentPath)).collection(colId)
          : db.collection(colId);

        if (parentPath) await assertMcpDocumentWritable(await db.doc(assertParentPath(parentPath)).get());
        if (id) {
          const ref = colRef.doc(assertDocId(id));
          try {
            if (isConversationAssignment(collection, parentPath, payload)) {
              const result = await (async () => {
                const assignmentDb = db;
                const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection, conversationId: ref.id, to: payload.assignedModerator as string | null, name: payload.assignedModeratorName as string | undefined, reason: 'mcp' };
                return assignmentDb.runTransaction(async tx => {
                  const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
                  const currentSnap = await tx.get(assignmentRef);
                  assertConversationWritable(collection, currentSnap.data() ?? {});
                  const callerPatch: Record<string, unknown> = payload;
                  const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
                  const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx, createIfMissing: true });
                  if (!currentSnap.exists) tx.set(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) }, { merge: true });
                  return result;
                });
              })();
              if (!result.changed) throw new McpToolError(result.reason === 'already_exists' ? 'Document already exists' : result.reason);
            } else await ref.create(payload);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (/already exists/i.test(msg)) {
              throw new McpToolError(
                `Document already exists at "${ref.path}". Nothing was written. Use update_document to modify it.`,
              );
            }
            throw e;
          }
          return { created: true, id: ref.id, path: ref.path, collection: meta.name };
        }

        let ref;
        if (isConversationAssignment(collection, parentPath, payload)) {
          ref = colRef.doc();
          const result = await (async () => {
            const assignmentDb = db;
            const assignmentParams = { collection, conversationId: ref.id, to: payload.assignedModerator as string | null, name: payload.assignedModeratorName as string | undefined, reason: 'mcp' };
            return assignmentDb.runTransaction(async tx => {
              const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
              const currentSnap = await tx.get(assignmentRef);
              assertConversationWritable(collection, currentSnap.data() ?? {});
              const callerPatch: Record<string, unknown> = payload;
              const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
              const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx, createIfMissing: true });
              tx.set(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) }, { merge: true });
              return result;
            });
          })();
          if (!result.changed) throw new McpToolError(result.reason);
        } else ref = await colRef.add(payload);
        return { created: true, id: ref.id, path: ref.path, collection: meta.name };
      }),
  );

  server.registerTool(
    'update_document',
    {
      title: 'Update a document',
      description:
        'Updates an existing document. By default the given fields are merged into it and everything else is left alone. Passing merge:false REPLACES THE WHOLE DOCUMENT — every field you do not send is permanently lost. Adds updatedAt. Fails if the document does not exist.',
      inputSchema: {
        collection: z.string().describe('Exact collection id. Must not be write-locked in the registry.'),
        id: z.string().describe('Document id (no "/").'),
        data: z
          .record(z.unknown())
          .describe('Fields to write. Must not be empty. Locked fields are rejected.'),
        parentPath: parentPathField,
        merge: z
          .boolean()
          .optional()
          .describe(
            'Default true (merge into the existing document). Set false ONLY to intentionally replace the entire document, discarding all fields you did not send.',
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({
      collection,
      id,
      data,
      parentPath,
      merge,
    }: {
      collection: string;
      id: string;
      data: Record<string, unknown>;
      parentPath?: string;
      merge?: boolean;
    }) =>
      guarded(async () => {
        assertAdmin();
        const meta = assertWritable(collection);
        if (!data || Object.keys(data).length === 0) {
          throw new McpToolError('"data" must contain at least one field — nothing to update.');
        }
        assertFieldsWritable(meta, data);

        const doMerge = merge !== false;
        if (!doMerge && meta.lockedFields && meta.lockedFields.length > 0) {
          // A whole-document replace wipes every field not in the payload,
          // including registry-locked fields (e.g. tasks.financialPaid). That
          // defeats field-level locks, so refuse it for lock-bearing collections.
          throw new McpToolError(
            `"${meta.name}" has field-level locks (${meta.lockedFields
              .map((f) => `"${f}"`)
              .join(', ')}) that a full-document replace (merge:false) cannot honour — every field you do not send, including the locked ones, would be permanently wiped. Retry with merge:true (the default), which preserves the fields you omit.`,
          );
        }

        const ref = resolveRef(collection, id, parentPath);
        const snap = await ref.get();
        await assertMcpDocumentWritable(snap);
        if (!snap.exists) {
          throw new McpToolError(
            `No document at "${ref.path}". Nothing was written. Use create_document to create it.`,
          );
        }

        const payload: Record<string, unknown> = {
          ...(coerceWriteValue(data) as Record<string, unknown>),
            ...(!parentPath && ['whatsapp_conversations', 'sales_whatsapp_conversations', 'gateway_conversations', 'messenger_conversations'].includes(collection)
              && (typeof data.assignedModerator === 'string' || data.assignedModerator === null)
              ? assignmentLogFields(data.assignedModerator, 'mcp') : {}),
        };
        withDefault(payload, meta, 'updatedAt', Timestamp.now());

        if (isConversationAssignment(collection, parentPath, payload)) {
          // Assignment writes preserve all existing data even when the old generic replace switch is supplied.
          const result = await (async () => {
            const assignmentDb = getAdminDb();
            const assignmentParams = { collection, conversationId: id, to: payload.assignedModerator as string | null, name: payload.assignedModeratorName as string | undefined, reason: 'mcp' };
            return assignmentDb.runTransaction(async tx => {
              const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
              const currentSnap = await tx.get(assignmentRef);
              assertConversationWritable(collection, currentSnap.data() ?? {});
              const callerPatch: Record<string, unknown> = payload;
              const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
              const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
              if (currentSnap.exists) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
              return result;
            });
          })();
          if (!result.changed) throw new McpToolError(result.reason);
        } else if (doMerge) {
          await ref.set(payload, { merge: true });
        } else {
          await ref.set(payload);
        }

        return {
          updated: true,
          id: ref.id,
          path: ref.path,
          mode: doMerge ? 'merge' : 'replace (all unsent fields were removed)',
          fields: Object.keys(payload),
        };
      }),
  );

  server.registerTool(
    'soft_delete_document',
    {
      title: 'Soft-delete a document',
      description:
        'Use this whenever deletion is requested. The document is hidden from BOTH MCP reads (deleted:true) AND the real dashboard UI (archived:true) but is fully recoverable — it also stamps deletedAt/deletedVia/deletedReason/archivedAt and removes nothing. Reverse it with restore_document.',
      inputSchema: {
        collection: z.string().describe('Exact collection id. Must not be write-locked in the registry.'),
        id: z.string().describe('Document id (no "/").'),
        parentPath: parentPathField,
        reason: z
          .string()
          .optional()
          .describe('Short human-readable reason, stored on the document as deletedReason.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({
      collection,
      id,
      parentPath,
      reason,
    }: {
      collection: string;
      id: string;
      parentPath?: string;
      reason?: string;
    }) =>
      guarded(async () => {
        assertAdmin();
        const meta = assertWritable(collection);
        const ref = resolveRef(collection, id, parentPath);
        const snap = await ref.get();
        await assertMcpDocumentWritable(snap);
        if (!snap.exists) {
          throw new McpToolError(`No document at "${ref.path}". Nothing was changed.`);
        }

        const now = Timestamp.now();
        const payload: Record<string, unknown> = {
          deleted: true,
          deletedAt: now,
          deletedVia: 'mcp',
          deletedReason: reason ?? null,
          // The dashboard hides rows via `archived`, not `deleted`, so set both
          // or the row stays visible in the real UI.
          archived: true,
          archivedAt: now,
        };
        assertFieldsWritable(meta, payload);

        await ref.set(payload, { merge: true });
        return {
          softDeleted: true,
          id: ref.id,
          path: ref.path,
          recoverable: true,
          howToUndo: `restore_document with collection "${meta.name}" and id "${ref.id}"`,
        };
      }),
  );

  server.registerTool(
    'restore_document',
    {
      title: 'Restore a soft-deleted document',
      description:
        'Undoes soft_delete_document: clears deleted/deletedAt/deletedVia/deletedReason AND archived/archivedAt so the document reappears in both MCP reads and the dashboard UI. Has no effect on documents that were never soft-deleted.',
      inputSchema: {
        collection: z.string().describe('Exact collection id. Must not be write-locked in the registry.'),
        id: z.string().describe('Document id (no "/").'),
        parentPath: parentPathField,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ collection, id, parentPath }: { collection: string; id: string; parentPath?: string }) =>
      guarded(async () => {
        assertAdmin();
        const meta = assertWritable(collection);
        const ref = resolveRef(collection, id, parentPath);
        const snap = await ref.get();
        await assertMcpDocumentWritable(snap);
        if (!snap.exists) {
          throw new McpToolError(`No document at "${ref.path}". Nothing was changed.`);
        }

        const wasDeleted = (snap.get('deleted') as unknown) === true;
        const payload: Record<string, unknown> = {
          deleted: false,
          deletedAt: FieldValue.delete(),
          deletedVia: FieldValue.delete(),
          deletedReason: FieldValue.delete(),
          // Mirror soft_delete: also clear the dashboard's `archived` flag.
          archived: false,
          archivedAt: FieldValue.delete(),
          restoredAt: Timestamp.now(),
        };
        assertFieldsWritable(meta, payload);

        await ref.set(payload, { merge: true });
        return {
          restored: true,
          id: ref.id,
          path: ref.path,
          wasSoftDeleted: wasDeleted,
        };
      }),
  );

  server.registerTool(
    'hard_delete_document',
    {
      title: 'Permanently delete a document',
      description:
        'DISABLED by the owner: nothing is ever permanently deleted. Always use soft_delete_document instead.',
      inputSchema: {
        collection: z.string().describe('Exact collection id. Must not be write-locked in the registry.'),
        id: z.string().describe('Document id (no "/").'),
        parentPath: parentPathField,
        confirm: z
          .literal(true)
          .describe(
            'Must be exactly true. Set it only after the user has explicitly asked for permanent, unrecoverable deletion.',
          ),
        reason: z
          .string()
          .min(10)
          .describe(
            'Required audit note, at least 10 characters, explaining why permanent deletion (rather than soft delete) was requested.',
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({
      collection,
      id,
      parentPath,
      confirm,
      reason,
    }: {
      collection: string;
      id: string;
      parentPath?: string;
      confirm: true;
      reason: string;
    }) =>
      guarded(async () => {
        assertAdmin();
        // Owner rule (2026-10-08, DASHBOARD_V2_PLAN.md ق31): nothing in this database is ever
        // permanently deleted — not from the dashboard and not from here. The tool stays
        // registered so existing clients get a clear answer instead of "unknown tool".
        void collection; void id; void parentPath; void confirm; void reason;
        throw new McpToolError(
          'Permanent deletion is disabled by the owner (nothing is ever deleted). Use soft_delete_document to archive the record instead — it stays recoverable.',
        );
      }),
  );
}
