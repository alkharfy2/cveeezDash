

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
