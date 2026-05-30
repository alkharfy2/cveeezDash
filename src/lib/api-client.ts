'use client';
// Client-side fetch wrapper that attaches the current user's Firebase ID token.
// Use for every authenticated /api call from the browser so server guards
// (requireOperator) can verify the caller.
import { getAuth } from 'firebase/auth';

/**
 * Drop-in replacement for fetch() that adds `Authorization: Bearer <idToken>`
 * when a user is signed in. Any Authorization header you pass explicitly is kept.
 */
export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (!headers.has('Authorization')) {
    try {
      const auth = getAuth();
      // currentUser is null for a moment right after page load until Firebase
      // restores the persisted session. Without waiting, the first call (e.g.
      // sending a message) goes out tokenless → 401 unauthorized. Wait once.
      let user = auth.currentUser;
      if (!user) {
        user = await new Promise((resolve) => {
          const unsub = auth.onAuthStateChanged((u) => { unsub(); resolve(u); });
        });
      }
      if (user) {
        const token = await user.getIdToken();
        headers.set('Authorization', `Bearer ${token}`);
      }
    } catch {
      // No token available — proceed; protected routes will respond 401.
    }
  }
  return fetch(input, { ...init, headers });
}
