import { NextRequest, NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { requireOperator } from '@/lib/api-auth';
import { changeUserStatus } from '@/lib/server/user-status';

/**
 * Activate / deactivate a user — the single entry point for the «تعطيل» toggle.
 *
 * Deactivating locks the account everywhere (users/{uid}.isActive=false + Firebase Auth
 * disabled + refresh tokens revoked), redistributes the moderator's conversations and
 * reports open tasks / fixed salary back to the admin. Every change records who, when and
 * why (owner decision ق2, Oct 2026) — see src/lib/server/user-status.ts.
 *
 * Admin-only, verified from the caller's ID token (not a body field). An admin cannot
 * deactivate themselves (avoids locking the last admin out of the app).
 */
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  let body: { uid?: unknown; isActive?: unknown; reason?: unknown };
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

  const result = await changeUserStatus({
    db: getAdminDb(),
    auth: getAdminAuth(),
    uid,
    isActive,
    actor: { uid: op.uid, name: op.name },
    reason: typeof body.reason === 'string' ? body.reason : null,
  });

  if (!result.authUpdated) {
    // The Firestore flag already changed (app + API are locked either way); surface that the
    // Auth account couldn't be toggled so the admin knows to retry.
    return NextResponse.json({ success: true, authUpdated: false, warning: result.warning }, { status: 200 });
  }
  return NextResponse.json({ success: true, ...result });
}
