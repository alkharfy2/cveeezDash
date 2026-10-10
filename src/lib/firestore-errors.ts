// Classifying Firestore (gRPC) failures so routes can tell "this is fine" from "we are down".
//
// Why this exists: when the Firestore daily quota is exhausted, EVERY Admin-SDK call throws —
// including the `users` lookup inside requireOperator/requireStaff that gates every single API
// route. Handlers that didn't catch it returned a non-JSON 500, so the inbox could only show its
// generic "الرسالة لم تُرسل" and nobody could tell a quota outage from a bad phone number.
//
// Firestore surfaces gRPC status codes as a numeric `code` on the error.
const GRPC_ALREADY_EXISTS = 6;
const GRPC_RESOURCE_EXHAUSTED = 8;
const GRPC_FAILED_PRECONDITION = 9;

function grpcCode(err: unknown): number | null {
  if (err && typeof err === 'object' && 'code' in err) {
    const c = (err as { code?: unknown }).code;
    if (typeof c === 'number') return c;
  }
  return null;
}

function errText(err: unknown): string {
  return err instanceof Error ? `${err.name} ${err.message}` : String(err);
}

/**
 * True for the "document already exists" failure of a `.create()`. This is the ONLY failure an
 * idempotency-lock create() may treat as success — every other error means the lock was never
 * taken, and swallowing it silently drops the caller's work.
 */
export function isAlreadyExistsError(err: unknown): boolean {
  return grpcCode(err) === GRPC_ALREADY_EXISTS || /ALREADY_EXISTS/i.test(errText(err));
}

/**
 * True when Firestore refused the call for quota/rate reasons (`8 RESOURCE_EXHAUSTED: Quota
 * exceeded.`). On the free plan this fires once the daily read/write allowance is gone and stays
 * on until the quota resets at midnight US/Pacific.
 */
export function isFirestoreQuotaError(err: unknown): boolean {
  return grpcCode(err) === GRPC_RESOURCE_EXHAUSTED || /RESOURCE_EXHAUSTED|Quota exceeded/i.test(errText(err));
}

/**
 * True when a query needs a composite index that is not deployed (yet): `9 FAILED_PRECONDITION:
 * The query requires an index`. Lets new read paths fall back while `firebase deploy` catches up.
 */
export function isMissingIndexError(err: unknown): boolean {
  return grpcCode(err) === GRPC_FAILED_PRECONDITION && /index/i.test(errText(err)) || /requires an index/i.test(errText(err));
}

/** Operator-facing text for a quota outage — actionable, and not a raw gRPC string. */
export const FIRESTORE_QUOTA_MESSAGE =
  'قاعدة البيانات وصلت للحد اليومي — الرسالة لم تُرسل. بلّغ الإدارة فورًا (Firebase quota).';

/**
 * Maps a thrown Firestore/route error to the message an operator should actually see.
 * Falls back to the raw message for anything we haven't classified.
 */
export function toOperatorErrorMessage(err: unknown, fallback = 'خطأ غير معروف'): string {
  if (isFirestoreQuotaError(err)) return FIRESTORE_QUOTA_MESSAGE;
  return err instanceof Error ? err.message : fallback;
}
