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
import { auth } from '@/firebase/config';

export interface CvEditorAuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  /**
   * Five ported call sites do `await user.getIdToken()` to authenticate a fetch.
   *
   * ⚠️ It MUST NOT delegate to the object `useUser()` returns. That object is
   * rebuilt from localStorage for a fast first paint, so it carries a user's
   * DATA and none of a FirebaseUser's METHODS — calling getIdToken on it throws
   * `a.getIdToken is not a function`, which is exactly how the PDF button
   * failed in production. The token comes from the live Auth instance instead.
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
      getIdToken: async (forceRefresh?: boolean) => {
        const live = auth.currentUser;
        if (!live) throw new Error('لازم تسجّل دخول تاني — الجلسة انتهت');
        return live.getIdToken(forceRefresh);
      },
    },
    loading: loading,
  };
}
