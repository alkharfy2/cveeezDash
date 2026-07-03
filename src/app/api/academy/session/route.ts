export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import {
  verifyPassword,
  verifyToken,
  createToken,
  academyConfigured,
  ACADEMY_COOKIE,
  SESSION_TTL_MS,
} from '@/lib/academy/auth';
import type { AcademyUser } from '@/lib/types/academy';

// POST — candidate login via invite token OR username+password. Sets httpOnly cookie.
export async function POST(request: Request) {
  // Fail cleanly (not an opaque 500) if the academy secret is missing — the very first test action.
  if (!academyConfigured()) {
    return NextResponse.json({ error: 'academy_not_configured' }, { status: 503 });
  }
  const body = await request.json().catch(() => ({}));
  const db = getAdminDb();

  let uid: string | null = null;

  if (typeof body?.token === 'string' && body.token) {
    const payload = verifyToken(body.token, 'invite');
    if (payload) uid = payload.uid;
  } else if (typeof body?.username === 'string' && typeof body?.password === 'string') {
    const snap = await db
      .collection('academy_users')
      .where('username', '==', body.username.trim())
      .limit(1)
      .get();
    if (!snap.empty) {
      const d = snap.docs[0];
      if (verifyPassword(body.password, (d.data() as AcademyUser).passwordHash || '')) uid = d.id;
    }
  }

  if (!uid) return NextResponse.json({ error: 'invalid_credentials' }, { status: 401 });

  const uref = db.collection('academy_users').doc(uid);
  const usnap = await uref.get();
  if (!usnap.exists) return NextResponse.json({ error: 'invalid_credentials' }, { status: 401 });
  const u = usnap.data() as AcademyUser;
  if (u.status === 'locked') return NextResponse.json({ error: 'account_locked' }, { status: 403 });

  const nextStatus = u.status === 'invited' ? 'in_progress' : u.status;
  await uref.update({ lastLoginAt: FieldValue.serverTimestamp(), status: nextStatus });

  const session = createToken(uid, 'session', SESSION_TTL_MS);
  const res = NextResponse.json({ ok: true, name: u.name, currentStage: u.currentStage, status: nextStatus });
  res.cookies.set(ACADEMY_COOKIE, session, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
  return res;
}
