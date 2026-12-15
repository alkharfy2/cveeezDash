// Server-side auth guards for /api routes.
// Verifies the caller is a logged-in operator via their Firebase ID token.
import { createCapabilityGuard } from '@/lib/access/guard';
import { type AccessConfig } from '@/lib/access/capabilities';
import { NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { isFirestoreQuotaError, FIRESTORE_QUOTA_MESSAGE } from '@/lib/firestore-errors';
import { isSecretEqual } from '@/lib/server/cron-auth';

export const OPERATOR_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];

// Every internal staff role (operators + designers + designer_manager). Used by
// read-only routes that any logged-in team member may call, e.g. the live
// moderators board.
export const STAFF_ROLES = ['admin', 'moderator', 'designer', 'team_leader', 'designer_manager', 'moderator_manager'];

export interface Operator {
  uid: string;
  role: string;
  name: string;
  access?: AccessConfig;
}

// A 401 from these guards is emitted BEFORE any route side effect (the guard is
// the first statement in every handler), so the client may safely retry it once
// with a refreshed token. The `x-auth-retryable` marker tells apiFetch to retry
// ONLY these — never a 401 that could have originated after a send, which would
// risk delivering a duplicate WhatsApp message. A 403 (wrong role) is NOT marked:
// refreshing the token cannot change the role.
function retryableUnauthorized(error: string): NextResponse {
  return NextResponse.json({ error }, { status: 401, headers: { 'x-auth-retryable': '1' } });
}

interface GuardUser extends AccessConfig { role?: string; name?: string; isActive?: boolean }

// Per-uid memo of the guard fields. These guards run as the first statement of essentially every
// authenticated API route, so this one document was re-read on every request the dashboard made —
// measured at 943 requests per 30 minutes across just the four hottest endpoints, i.e. tens of
// thousands of reads a day spent re-answering "what is this user's role" for the same handful of
// people. The TTL bounds user-document role/deactivation changes. Privileged guards also check
// Firebase Auth revocation/disablement, cached separately for at most the same 60 seconds.
const guardUserCache = new Map<string, { at: number; value: GuardUser }>();
const GUARD_USER_TTL_MS = 60_000;
const guardAuthCache = new Map<string, { at: number; valid: Promise<boolean | null> }>();

async function verifyGuardToken(token: string, checkRevoked: boolean) {
  // Always verify this token's signature and expiry before trusting its uid or auth_time.
  const auth = getAdminAuth();
  const decoded = await auth.verifyIdToken(token);
  if (!checkRevoked) return decoded;

  const key = `${decoded.uid}:${decoded.auth_time}`;
  const now = Date.now();
  let hit = guardAuthCache.get(key);
  if (!hit || now - hit.at >= GUARD_USER_TTL_MS) {
    hit = {
      at: now,
      valid: auth.verifyIdToken(token, true).then(() => true, (error: unknown) => {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        return code === 'auth/id-token-revoked' || code === 'auth/user-disabled'
          || code === 'auth/user-not-found' ? false : null;
      }),
    };
    guardAuthCache.set(key, hit);
    if (guardAuthCache.size > 500) {
      for (const [cachedKey, entry] of guardAuthCache) {
        if (now - entry.at >= GUARD_USER_TTL_MS) guardAuthCache.delete(cachedKey);
      }
      // Also bound memory when more than 500 sessions are checked within one TTL.
      for (const cachedKey of guardAuthCache.keys()) {
        if (guardAuthCache.size <= 500) break;
        guardAuthCache.delete(cachedKey);
      }
    }
  }
  const valid = await hit.valid;
  // Infrastructure failures deny only this request; the next request must retry Auth.
  if (valid === null && guardAuthCache.get(key) === hit) guardAuthCache.delete(key);
  if (!valid) return null;
  return decoded;
}

/**
 * Loads the caller's user doc WITHOUT letting an infrastructure failure escape as an uncaught
 * throw. Both guards run as the first statement of essentially every API route, so an unhandled
 * Firestore outage here crashed the whole handler into a non-JSON 500 — which the inbox could
 * only render as the generic "الرسالة لم تُرسل", hiding the real cause from everyone.
 * Returns the user data, or a NextResponse the guard must return as-is.
 */
async function loadUserDoc(uid: string, fresh = false): Promise<GuardUser | NextResponse> {
  const hit = guardUserCache.get(uid);
  if (!fresh && hit && Date.now() - hit.at < GUARD_USER_TTL_MS) return hit.value;

  try {
    const snap = await getAdminDb().collection('users').doc(uid).get();
    const value = (snap.data() || {}) as GuardUser;
    guardUserCache.set(uid, { at: Date.now(), value });
    return value;
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      console.error('[api-auth] Firestore quota exhausted — refusing request', err);
      // 503, not 500: this is a transient capacity failure, and marking it as such keeps it
      // distinguishable from a genuine auth rejection in logs and on the client.
      return NextResponse.json({ error: FIRESTORE_QUOTA_MESSAGE, code: 'firestore_quota' }, { status: 503 });
    }
    console.error('[api-auth] user lookup failed', err);
    return NextResponse.json({ error: 'تعذّر التحقق من الحساب — حاول تاني', code: 'auth_lookup_failed' }, { status: 503 });
  }
}

/**
 * Require a logged-in operator (admin / moderator / team_leader / moderator_manager).
 * Sensitive routes opt into Firebase Auth revocation/disablement checks with checkRevoked.
 *
 * Returns the verified Operator on success, or a NextResponse (401/403) that the
 * caller must return immediately:
 *
 *   const op = await requireOperator(request);
 *   if (op instanceof NextResponse) return op;
 *   // ...use op.uid / op.name / op.role
 */
export async function requireOperator(request: Request, options: { checkRevoked?: boolean } = {}): Promise<Operator | NextResponse> {
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return retryableUnauthorized('unauthorized');

  const decoded = await verifyGuardToken(token, options.checkRevoked === true).catch(() => null);
  if (!decoded?.uid) return retryableUnauthorized('invalid_token');

  const data = await loadUserDoc(decoded.uid);
  if (data instanceof NextResponse) return data;
  if (data.isActive === false) {
    return NextResponse.json({ error: 'account_disabled' }, { status: 403 });
  }
  if (!data.role || !OPERATOR_ROLES.includes(data.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  return {
    uid: decoded.uid,
    role: data.role,
    name: data.name || decoded.name || 'Unknown',
    access: data,
  };
}

/**
 * Require any logged-in internal staff member (incl. designers). For read-only
 * routes that the whole team may view, like the live moderators board.
 */
export async function requireStaff(request: Request): Promise<Operator | NextResponse> {
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return retryableUnauthorized('unauthorized');

  const decoded = await getAdminAuth().verifyIdToken(token).catch(() => null);
  if (!decoded?.uid) return retryableUnauthorized('invalid_token');

  const data = await loadUserDoc(decoded.uid);
  if (data instanceof NextResponse) return data;
  if (data.isActive === false) {
    return NextResponse.json({ error: 'account_disabled' }, { status: 403 });
  }
  if (!data.role || !STAFF_ROLES.includes(data.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  return {
    uid: decoded.uid,
    role: data.role,
    name: data.name || decoded.name || 'Unknown',
    access: data,
  };
}

/** Any active signed-in account. The caller must enforce resource/role scope. */
export async function requireAuthenticatedUser(request: Request): Promise<Operator | NextResponse> {
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return retryableUnauthorized('unauthorized');
  const decoded = await getAdminAuth().verifyIdToken(token).catch(() => null);
  if (!decoded?.uid) return retryableUnauthorized('invalid_token');
  const data = await loadUserDoc(decoded.uid);
  if (data instanceof NextResponse) return data;
  if (data.isActive === false) return NextResponse.json({ error: 'account_disabled' }, { status: 403 });
  if (!data.role || ![...STAFF_ROLES, 'client'].includes(data.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  return { uid: decoded.uid, role: data.role, name: data.name || decoded.name || 'Unknown', access: data };
}

/**
 * Like requireOperator, but also accepts a trusted server-to-server secret
 * (INTERNAL_API_SECRET or CRON_SECRET) for routes that may be triggered by
 * cron jobs / internal services in addition to operators.
 */
export async function requireOperatorOrSecret(request: Request): Promise<Operator | NextResponse> {
  // Read on every call; trim INTERNAL_API_SECRET to tolerate pasted trailing CRLF.
  const internalSecret = (process.env.INTERNAL_API_SECRET || '').trim();
  const cronSecret = process.env.CRON_SECRET;
  const headerSecret =
    request.headers.get('x-internal-auth') ||
    (request.headers.get('authorization') || '').replace('Bearer ', '');

  if (internalSecret && isSecretEqual(headerSecret, internalSecret)) {
    return { uid: 'system', role: 'admin', name: 'System' };
  }
  if (cronSecret && isSecretEqual(headerSecret, cronSecret)) {
    return { uid: 'system', role: 'admin', name: 'System' };
  }
  return requireOperator(request);
}

/**
 * Like requireOperatorOrSecret, but ALSO accepts the designer assigned to the
 * given task. Designers have role 'designer' (not an OPERATOR_ROLE), so the
 * standard guards would 403 a designer's own valid token — needed for actions a
 * designer legitimately triggers on their task (e.g. submit-to-review alert).
 * Order: internal/cron secret → operator → the task's assigned designer.
 */
export async function requireTaskActorOrSecret(request: Request, taskId: string, options: { checkRevoked?: boolean } = {}): Promise<Operator | NextResponse> {
  const internalSecret = (process.env.INTERNAL_API_SECRET || '').trim();
  const cronSecret = process.env.CRON_SECRET;
  const headerSecret =
    request.headers.get('x-internal-auth') ||
    (request.headers.get('authorization') || '').replace('Bearer ', '');
  if (internalSecret && isSecretEqual(headerSecret, internalSecret)) {
    return { uid: 'system', role: 'admin', name: 'System' };
  }
  if (cronSecret && isSecretEqual(headerSecret, cronSecret)) {
    return { uid: 'system', role: 'admin', name: 'System' };
  }

  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return retryableUnauthorized('unauthorized');

  const decoded = await verifyGuardToken(token, options.checkRevoked === true).catch(() => null);
  if (!decoded?.uid) return retryableUnauthorized('invalid_token');

  const data = await loadUserDoc(decoded.uid);
  if (data instanceof NextResponse) return data;

  if (data.isActive === false) {
    return NextResponse.json({ error: 'account_disabled' }, { status: 403 });
  }

  // Operators are always allowed.
  if (data.role && OPERATOR_ROLES.includes(data.role)) {
    return { uid: decoded.uid, role: data.role, name: data.name || decoded.name || 'Unknown', access: data };
  }

  // Otherwise, allow the designer assigned to this task.
  try {
    const taskSnap = await getAdminDb().collection('tasks').doc(taskId).get();
    const designerId = taskSnap.data()?.designerId as string | undefined;
    if (designerId && designerId === decoded.uid) {
      return { uid: decoded.uid, role: data.role || 'designer', name: data.name || decoded.name || 'Designer', access: data };
    }
  } catch {
    /* fall through to forbidden */
  }

  return NextResponse.json({ error: 'forbidden' }, { status: 403 });
}

export function invalidateGuardUser(uid: string) {
  guardUserCache.delete(uid);
  for (const key of guardAuthCache.keys()) {
    if (key.startsWith(`${uid}:`)) guardAuthCache.delete(key);
  }
}

export const requireCapability = createCapabilityGuard({
  verifyToken: token => getAdminAuth().verifyIdToken(token),
  loadUser: uid => loadUserDoc(uid),
});
