import { mcpMessageParentChecked } from './sanad-policy';
/**
 * Serialization, redaction and result-shaping helpers shared by every MCP tool.
 *
 * Firestore documents contain values (Timestamp, GeoPoint, DocumentReference,
 * Buffer) that `JSON.stringify` either throws on or renders uselessly. Everything
 * a tool returns goes through `toPlainJson` first, then gets size-capped by `ok()`
 * so a runaway query can never blow the model's context window.
 */

import type { McpCollectionMeta } from './registry';
import { isSanadProtectedConversation } from './sanad-policy';

/** Hard cap on the characters a single tool result may return to the model. */
export const MAX_RESULT_CHARS = 120000;
/** Page size used when a list tool's caller gives no `limit`. */
export const DEFAULT_LIMIT = 25;
/** Largest page size any list tool will honour. */
export const MAX_LIMIT = 200;

/** Shared ceiling for internal pagination past hidden documents. */
export const MCP_SCAN_BUDGET = { maxWindows: 4, maxDocuments: 1000 } as const;
export const MCP_SCAN_LIMITED_NOTE = 'وصلنا لحد البحث في الطلب ده. ضيّق نطاق البحث وجرب تاني.';

/** Deepest object/array nesting `toPlainJson` will walk before bailing out. */
const MAX_DEPTH = 12;

/**
 * Scrubs credential-shaped *values* out of an error message while keeping the
 * message itself useful.
 *
 * An earlier version discarded the whole message whenever it merely contained
 * the word "token" or "secret", which swallowed legitimate errors such as
 * `Collection "mcp_oauth_tokens" is not readable`. Redacting the value instead
 * of the sentence keeps the model able to correct itself.
 */
const SECRET_VALUE_PATTERNS: Array<[RegExp, string]> = [
  // "Bearer abc123…" / "bearer=abc123…"
  [/\b(bearer)[\s:=]+\S+/gi, '$1 [redacted]'],
  // key=value pairs whose key names a credential
  [/\b(token|secret|password|passwd|api[_-]?key|apikey|key|authorization|auth)\s*[:=]\s*"?[^\s"&,;)]{6,}"?/gi, '$1=[redacted]'],
  // bare high-entropy blobs: 28+ chars of base64url/hex that CONTAIN a digit.
  // The digit lookahead is what distinguishes a real credential (our tokens are
  // random base64url and always contain digits) from a long snake_case identifier
  // like a collection name (e.g. "sales_whatsapp_conversations"), which must stay
  // visible in error messages so the model can correct itself.
  [/\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{28,}\b/g, '[redacted]'],
];

/** Removes anything that looks like a live credential from an error message. */
function scrubSecrets(message: string): string {
  let out = message;
  for (const [re, replacement] of SECRET_VALUE_PATTERNS) out = out.replace(re, replacement);
  return out;
}

/** True for values we can walk into (objects and arrays, but not null). */
function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Recursively converts Firestore / Node values into JSON-safe plain data.
 *
 * Firestore types are detected **structurally** (duck-typing) rather than with
 * `instanceof`, because a Next.js build can end up with more than one copy of
 * `firebase-admin` loaded and instance identity then fails silently.
 *
 * - `Timestamp` (anything with `.toDate()`) → ISO 8601 string
 * - `Date` → ISO 8601 string
 * - `GeoPoint` (`_latitude`/`_longitude`) → `{ lat, lng }`
 * - `DocumentReference` (string `.path` + `.id`) → its `.path`
 * - `Buffer` / `Uint8Array` → `'<binary N bytes>'`
 * - functions / symbols / undefined → `null`
 *
 * Cycle-safe via a `WeakSet` (emits `'[circular]'`) and depth-capped at 12
 * (emits `'[max depth]'`).
 */
export function toPlainJson(value: unknown): unknown {
  return plain(value, new WeakSet<object>(), 0);
}

function plain(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (value === null || value === undefined) return null;

  const t = typeof value;
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'number') return Number.isFinite(value as number) ? value : null;
  if (t === 'bigint') return (value as bigint).toString();
  if (t === 'function' || t === 'symbol') return null;
  if (!isObjectLike(value)) return null;

  if (depth > MAX_DEPTH) return '[max depth]';

  // Binary before the cycle check: typed arrays are objects but never cyclic.
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    return `<binary ${(value as Buffer).length} bytes>`;
  }
  if (value instanceof Uint8Array) {
    return `<binary ${value.length} bytes>`;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }

  const obj = value as Record<string, unknown>;

  // Firestore Timestamp (structural: has toDate()).
  if (typeof obj.toDate === 'function') {
    try {
      const d = (obj.toDate as () => Date)();
      if (d instanceof Date && !Number.isNaN(d.getTime())) return d.toISOString();
    } catch {
      /* fall through to generic handling */
    }
  }

  // Firestore GeoPoint (structural).
  if (typeof obj._latitude === 'number' && typeof obj._longitude === 'number') {
    return { lat: obj._latitude, lng: obj._longitude };
  }
  if (typeof obj.latitude === 'number' && typeof obj.longitude === 'number' && !('_seconds' in obj)) {
    return { lat: obj.latitude, lng: obj.longitude };
  }

  // Firestore DocumentReference (structural: string path + string id).
  if (typeof obj.path === 'string' && typeof obj.id === 'string') {
    return obj.path;
  }

  if (seen.has(value)) return '[circular]';
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => plain(item, seen, depth + 1));
    }

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      out[key] = plain(obj[key], seen, depth + 1);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * The universal credential floor: top-level field names that must NEVER leave
 * either MCP server, on either layer, regardless of a collection's registry
 * `secretFields`.
 *
 * `redactSecrets` only knows the collection-specific `secretFields`, so a
 * generic `read_collection` / `read_document` on a collection whose registry
 * entry forgot to list (say) `fcmToken` would otherwise dump it to the
 * read-only viewer. Every document on both servers funnels through `docToJson`,
 * which strips these keys unconditionally — a belt-and-suspenders floor on top
 * of the per-collection `secretFields` and the read-tools' own guards.
 *
 * Matching is case-insensitive on the key name; the value is replaced with
 * `'[redacted]'` (not dropped) so a harmless field that merely shares a name —
 * e.g. a non-credential `token` — keeps its key visible in the result.
 */
export const ALWAYS_STRIP = new Set([
  'passwordHash',
  'password',
  'fcmToken',
  'accessToken',
  'refreshToken',
  'apiKey',
  'apikey',
  'api_key',
  'token',
  'secret',
  'privateKey',
  'clientSecret',
]);

/** Lowercased mirror of {@link ALWAYS_STRIP} for case-insensitive key matching. */
const ALWAYS_STRIP_LC = new Set(Array.from(ALWAYS_STRIP, (k) => k.toLowerCase()));

/**
 * Returns a copy of `data` with every field listed in `meta.secretFields`
 * replaced by the literal string `'[redacted]'`. Never mutates the input.
 * A no-op when `meta` is undefined or declares no secret fields.
 */
export function redactSecrets(
  data: Record<string, unknown>,
  meta?: McpCollectionMeta,
): Record<string, unknown> {
  const secrets = meta?.secretFields;
  if (!secrets || secrets.length === 0) return { ...data };

  const out: Record<string, unknown> = { ...data };
  for (const field of secrets) {
    if (Object.prototype.hasOwnProperty.call(out, field)) {
      out[field] = '[redacted]';
    }
  }
  return out;
}

/**
 * Converts a Firestore document snapshot into a JSON-safe object:
 * `{ id, _path, ...redacted + serialized fields }`.
 *
 * `_path` is included because subcollection docs are otherwise impossible to
 * address from the id alone. A snapshot with no data yields `{ id, _path, _missing: true }`.
 *
 * Two redaction passes run here: first the collection-specific `meta.secretFields`
 * (via `redactSecrets`), then the universal {@link ALWAYS_STRIP} credential floor.
 * Because EVERY tool on BOTH servers routes its documents through this function,
 * the floor guarantees credential-shaped keys never leak even from a generic read
 * on a collection whose registry entry omitted them.
 */
export function docToJson(
  snap: FirebaseFirestore.DocumentSnapshot,
  meta?: McpCollectionMeta,
): Record<string, unknown> {
  const data = snap.data();
  if (!data) {
    return { id: snap.id, _path: snap.ref.path, _missing: true };
  }
  // Both generic and dedicated MCP reads return data to a model. Never serialize protected text or derived notes.
  if (snap.ref.path.startsWith('gateway_messages/') && (data.privacy === 'sanad' || !mcpMessageParentChecked(snap))
    || /^gateway_conversations\/[^/]+\/notes\/sanad_/.test(snap.ref.path)) {
    return { id: snap.id, _path: snap.ref.path, privacy: 'sanad', _redacted: true };
  }
  if (snap.ref.path === 'sanad_config/gmail_reviewer') {
    return { id: snap.id, _path: snap.ref.path, _redacted: true };
  }
  const safeData = /^gateway_conversations\/[^/]+$/.test(snap.ref.path) && isSanadProtectedConversation(data)
    ? { ...data, lastMessage: '[sanad private preview]' } : data;
  const serialized = toPlainJson(redactSecrets(safeData as Record<string, unknown>, meta));
  const fields = isObjectLike(serialized) ? (serialized as Record<string, unknown>) : {};
  // Universal credential floor: redact any top-level key whose (case-insensitive)
  // name is in ALWAYS_STRIP, on top of the per-collection secretFields above.
  for (const key of Object.keys(fields)) {
    if (ALWAYS_STRIP_LC.has(key.toLowerCase())) {
      fields[key] = '[redacted]';
    }
  }
  return { id: snap.id, _path: snap.ref.path, ...fields };
}

/**
 * Wraps any plain payload into a successful MCP tool result.
 *
 * The payload is normalised with `toPlainJson`, pretty-printed, and truncated at
 * `MAX_RESULT_CHARS` with an explicit notice telling the model how to recover.
 * Never throws — unserializable input degrades to `String(payload)`.
 */
export function ok(payload: unknown): { content: Array<{ type: 'text'; text: string }> } {
  let text: string;
  try {
    const serialized = JSON.stringify(toPlainJson(payload), null, 2);
    text = typeof serialized === 'string' ? serialized : String(payload);
  } catch {
    try {
      text = String(payload);
    } catch {
      text = '[unserializable result]';
    }
  }

  if (text.length > MAX_RESULT_CHARS) {
    text =
      text.slice(0, MAX_RESULT_CHARS) +
      `\n\n[TRUNCATED] This result exceeded ${MAX_RESULT_CHARS} characters and was cut off mid-content, so the JSON above is incomplete. Re-run this tool with a smaller "limit", fewer fields, or narrower filters, and page through with "cursor".`;
  }

  return { content: [{ type: 'text', text }] };
}

/**
 * Converts any thrown value into an MCP error result. Never throws.
 *
 * Stack traces are never included, and any message that looks like it could
 * echo a credential is replaced wholesale with a generic rejection notice.
 */
export function fail(err: unknown): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  let msg: string;
  try {
    msg = err instanceof Error ? err.message : String(err);
    if (err && typeof err === 'object' && 'code' in err && err.code === 'recipient_suppressed') msg = `[recipient_suppressed] ${msg}`;
  } catch {
    msg = 'unknown error';
  }

  return { content: [{ type: 'text', text: `Error: ${scrubSecrets(msg)}` }], isError: true };
}

/**
 * Standard wrapper for every MCP tool callback body: runs `fn`, formats the
 * returned plain data with `ok()`, and converts any thrown error via `fail()`.
 */
export async function guarded<T>(
  fn: () => Promise<T>,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: true }> {
  try {
    return ok(await fn());
  } catch (e) {
    return fail(e);
  }
}

/**
 * Normalises a caller-supplied page size: missing/invalid/&lt;1 → `DEFAULT_LIMIT`,
 * otherwise floored and capped at `MAX_LIMIT`.
 */
export function clampLimit(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 1) return DEFAULT_LIMIT;
  return Math.min(Math.floor(limit), MAX_LIMIT);
}
