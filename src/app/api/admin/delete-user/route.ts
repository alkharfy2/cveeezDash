import { NextRequest, NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { requireOperator } from '@/lib/api-auth';

/**
 * Permanently delete a user — admin-only.
 *
 * Removes BOTH the Firestore record AND the Firebase Auth identity, so a deleted
 * user cannot re-authenticate (a doc-only delete would leave a live Auth account
 * that re-enters as a doc-less "client" ghost). An admin cannot delete themselves.
 */
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  let body: { uid?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const uid = typeof body.uid === 'string' ? body.uid.trim() : '';
  if (!uid) {
    return NextResponse.json({ error: 'uid_required' }, { status: 400 });
  }
  if (uid === op.uid) {
    return NextResponse.json(
      { error: 'cannot_delete_self', message: 'لا يمكنك حذف حسابك أنت.' },
      { status: 400 }
    );
  }

  const adminAuth = getAdminAuth();
  const db = getAdminDb();

  // Firestore record first.
  await db.collection('users').doc(uid).delete();

  // Then the Auth identity — a missing account (Firestore-only doc) is not an error.
  let authDeleted = true;
  try {
    await adminAuth.deleteUser(uid);
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code !== 'auth/user-not-found') authDeleted = false;
  }

  return NextResponse.json({ success: true, authDeleted });
}
