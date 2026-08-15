'use client';

/**
 * `useAuth()` — DASHBOARD SHIM for the ported cv-v2 editor.
 *
 * On cveeez.net this is a full auth context: the signed-in job seeker, their
 * tier, sign-in/out. The editor only ever reads `{ user }` from it — seven call
 * sites, all of them asking "who owns this CV?".
 *
 * Here the answer is different in kind. The CV belongs to a CLIENT who is not
 * logged in and never will be; the person at the keyboard is an employee. So
 * this maps the dashboard's staff identity onto the shape the editor expects,
 * which keeps those seven call sites unedited.
 *
 * ⚠️ The uid this returns is the MODERATOR's, not the client's. Nothing may use
 * it to decide document ownership — that is what `cv_documents.taskId` is for,
 * and every write goes through an Admin-SDK route that re-authorises against
 * the task. This exists so the editor can render, not so it can own data.
 */

import { useUser } from '@/firebase';

export interface CvEditorAuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  /**
   * Five ported call sites do `await user.getIdToken()` to authenticate a fetch.
   * Exposed so those files port unedited — and delegated to the live Firebase
   * user rather than cached, because a token is short-lived and a stale one
   * fails the request it was fetched for.
   */
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
}

export function useAuth(): { user: CvEditorAuthUser | null; loading: boolean } {
  const { user, loading } = useUser();
  if (!user) return { user: null, loading: loading };
  return {
    user: {
      uid: user.uid,
      email: user.email ?? null,
      displayName: user.displayName ?? user.name ?? null,
      getIdToken: (forceRefresh?: boolean) => user.getIdToken(forceRefresh),
    },
    loading: loading,
  };
}
