/**
 * Platform request-body limits — the single source of truth for "how big a
 * request body may be before the HOST kills it".
 *
 * THE BUG THIS EXISTS TO PREVENT
 * ------------------------------
 * Vercel's serverless functions accept a request body of at most **4.5 MB**.
 * That limit is enforced at the platform edge, BEFORE our function code runs.
 * Several upload routes declared their own, larger caps (5 MB for CV import,
 * 8 MB for template-from-image, 25 MB for voice transcription) and validated
 * them INSIDE the handler — code that can never execute for an oversized body.
 *
 * The user-visible result depends on how the platform rejects it:
 *   • connection killed  → the browser's fetch rejects with a bare TypeError and
 *     the UI shows the raw string "Failed to fetch";
 *   • header-based 413   → the platform returns an HTML/plain-text error page,
 *     and any client that does `await res.json()` before checking `res.ok`
 *     throws a SyntaxError, showing the user JSON-parser garbage
 *     (`Unexpected token 'A', "An error o"... is not valid JSON`).
 * Neither is actionable, and both look like "the app is broken".
 *
 * Fix = agree on ONE number on both sides of the wire, check it on the client
 * before sending and via Content-Length on the server before buffering, and —
 * where the payload can legitimately be large — bypass the body entirely by
 * uploading directly to Firebase Storage and POSTing only a path.
 */

/** The documented hard limit. Nothing above this ever reaches our code. */
export const VERCEL_BODY_LIMIT_BYTES = 4.5 * 1024 * 1024;

/**
 * The number app code should actually enforce: 4 MB.
 *
 * The ~0.5 MB of headroom is NOT superstition. The platform limit applies to
 * the WHOLE request body, and a multipart upload carries more than the file:
 * part boundaries and headers per field, plus sibling fields — CV import sends
 * an `instructions` textarea of up to 4 000 characters alongside the file.
 * A client guard sitting exactly on the platform limit therefore still lets
 * requests through that the platform will reject.
 */
export const VERCEL_SAFE_BODY_BYTES = 4 * 1024 * 1024;

/**
 * Server-side pre-check. Returns true when the declared Content-Length is over
 * `limit`, so the route can answer with a proper JSON 413 that the client can
 * actually parse and translate — instead of letting the platform emit HTML.
 *
 * A missing/garbage header returns false: we then fall through to the existing
 * post-parse size check, which is the correct behaviour for chunked bodies.
 */
export function contentLengthExceeds(
  header: string | null | undefined,
  limit: number = VERCEL_SAFE_BODY_BYTES,
): boolean {
  const n = Number(header ?? 0);
  return Number.isFinite(n) && n > limit;
}

/**
 * Client-side guard for a direct multipart POST: does `fileBytes` plus the
 * other form fields still fit under the platform limit?
 *
 * `extraBytes` should cover any sibling text fields; the multipart envelope
 * itself is absorbed by the 0.5 MB headroom baked into VERCEL_SAFE_BODY_BYTES.
 */
export function fitsInRequestBody(fileBytes: number, extraBytes = 0): boolean {
  return fileBytes + extraBytes <= VERCEL_SAFE_BODY_BYTES;
}
