'use client';
// Client-side fetch wrapper that attaches the current user's Firebase ID token.
// Use for every authenticated /api call from the browser so server guards
// (requireOperator) can verify the caller.
//
// Two failure modes this handles (both produced spurious "unauthorized" toasts):
//  1. Cold-start race — right after a hard reload `auth.currentUser` is null for
//     a moment while Firebase restores the persisted session, so the first call
//     would go out tokenless. We wait for the initial auth state to settle.
//  2. Expired token — Firebase ID tokens live ~1h. After device sleep or a
//     missed background refresh the cached token can be stale and the server
//     returns 401; previously it only "self-healed" much later when Firebase's
//     own background refresh eventually replaced the token. We now force-refresh
//     and retry the request once on a 401 for instant recovery.
import { getAuth, type User } from 'firebase/auth';

/** Resolve the signed-in user, waiting once for the initial auth state to settle. */
async function resolveUser(): Promise<User | null> {
  const auth = getAuth();
  if (auth.currentUser) return auth.currentUser;
  // currentUser is null for a moment right after page load until Firebase restores
  // the persisted session. Wait for the first auth-state callback — but bound the
  // wait so a pathological never-fires case (e.g. blocked IndexedDB in private mode)
  // can't hang the request forever; we then fall through to a tokenless fetch.
  await new Promise<void>((resolve) => {
    let unsub: (() => void) | undefined;
    const timer = setTimeout(() => { unsub?.(); resolve(); }, 4000);
    unsub = auth.onAuthStateChanged(() => { clearTimeout(timer); unsub?.(); resolve(); });
  });
  return auth.currentUser;
}

/** Clone init with an `Authorization: Bearer <idToken>` header for `user`. */
async function withAuthHeader(
  init: RequestInit,
  user: User,
  forceRefresh: boolean,
): Promise<RequestInit> {
  const headers = new Headers(init.headers || {});
  try {
    const token = await user.getIdToken(forceRefresh);
    headers.set('Authorization', `Bearer ${token}`);
  } catch {
    /* token unavailable — request will 401; nothing more we can do */
  }
  return { ...init, headers };
}

/**
 * Drop-in replacement for fetch() that adds `Authorization: Bearer <idToken>`
 * when a user is signed in, and transparently recovers from an expired token by
 * force-refreshing and retrying once on a 401. Any Authorization header passed
 * explicitly is preserved and disables the token logic.
 */
export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const hasExplicitAuth = new Headers(init.headers || {}).has('Authorization');
  if (hasExplicitAuth) return fetch(input, init);

  let user: User | null = null;
  try {
    user = await resolveUser();
  } catch {
    /* auth unavailable — fall through and let the route respond 401 */
  }
  if (!user) return fetch(input, init);

  const res = await fetch(input, await withAuthHeader(init, user, false));

  // Stale/expired token → force a fresh one and retry exactly once — but ONLY when
  // the server explicitly marks the 401 as retryable (x-auth-retryable). Our auth
  // guard sets that header and always runs BEFORE any side effect, so retrying it
  // can never re-trigger a send. A bare 401 from anywhere else (edge/proxy/infra, or
  // hypothetically after a successful send) is NOT retried → no duplicate messages.
  if (res.status === 401 && res.headers.get('x-auth-retryable') === '1') {
    return fetch(input, await withAuthHeader(init, user, true));
  }
  return res;
}
