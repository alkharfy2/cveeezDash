import { NextRequest, NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { requireOperator } from '@/lib/api-auth';

/**
 * Activate / deactivate a user — the single source of truth for the "تعطيل" toggle.
 *
 * Deactivating does TWO things atomically from the admin's perspective:
 *  1. Sets users/{uid}.isActive = false  → the app's live lockout (useUser
 *     onSnapshot) and the API guards (requireOperator/requireStaff) react.
 *  2. Disables the Firebase Auth account (disabled: true) + revokes refresh
 *     tokens → the user can no longer sign in AT ALL, and any still-live session
 *     loses the ability to refresh, so direct Firestore-SDK access dies too.
 *
 * Admin-only, verified from the caller's ID token (not a body field). A deactivated
 * admin is already rejected by requireOperator (account_disabled), and an admin
 * cannot deactivate themselves (avoids locking the last admin out of the app).
 */
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  let body: { uid?: unknown; isActive?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const uid = typeof body.uid === 'string' ? body.uid.trim() : '';
  const isActive = body.isActive === true;
  if (!uid) {
    return NextResponse.json({ error: 'uid_required' }, { status: 400 });
  }
  if (!isActive && uid === op.uid) {
    return NextResponse.json(
      { error: 'cannot_deactivate_self', message: 'لا يمكنك تعطيل حسابك أنت.' },
      { status: 400 }
    );
  }

  const adminAuth = getAdminAuth();
  const db = getAdminDb();

  // Firestore mirror first — the app's live lockout keys off this.
  await db.collection('users').doc(uid).update({ isActive });

  // Identity layer: block (or restore) login at the root.
  try {
    await adminAuth.updateUser(uid, { disabled: !isActive });
    if (!isActive) {
      // Kill any live session's ability to refresh its token.
      await adminAuth.revokeRefreshTokens(uid);
    }
  } catch (err: unknown) {
    // The Firestore flag already changed (app + API are locked either way); surface
    // that the Auth account couldn't be toggled so the admin knows to retry.
    const message = err instanceof Error ? err.message : 'auth_update_failed';
    return NextResponse.json(
      { success: true, authUpdated: false, warning: message },
      { status: 200 }
    );
  }

  return NextResponse.json({ success: true, authUpdated: true });
}
