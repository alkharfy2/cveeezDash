import { NextRequest, NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { requireOperator } from '@/lib/api-auth';
import { changeUserStatus } from '@/lib/server/user-status';

/**
 * «Delete» a user — now ARCHIVES (owner decision ق32, Oct 2026: nothing is deleted). Admin-only.
 *
 * It used to delete the Firestore record AND the Firebase Auth identity. Now the account is
 * deactivated (Auth disabled + tokens revoked, so the person still cannot sign in) and marked
 * archived with who/when/why; the record, their history and the disabled Auth identity stay.
 * Re-activating from the users page restores it. The path/method stay so the UI keeps working.
 */
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  let body: { uid?: unknown; reason?: unknown };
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
      { error: 'cannot_delete_self', message: 'لا يمكنك أرشفة حسابك أنت.' },
      { status: 400 }
    );
  }

  const result = await changeUserStatus({
    db: getAdminDb(),
    auth: getAdminAuth(),
    uid,
    isActive: false,
    archive: true,
    actor: { uid: op.uid, name: op.name },
    reason: typeof body.reason === 'string' ? body.reason : null,
  });

  return NextResponse.json({ success: true, archived: true, ...result });
}
