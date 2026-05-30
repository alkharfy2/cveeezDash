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
      const user = getAuth().currentUser;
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
