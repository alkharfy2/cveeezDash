// Server-side guard for /api/academy/* routes — SERVER ONLY.
// Resolves the current candidate from the httpOnly session cookie. Because a
// candidate never holds a Firebase token, they can never satisfy requireOperator,
// and an operator token never carries an academy session cookie — the two auth
// systems are disjoint.
import { cookies } from 'next/headers';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyToken, ACADEMY_COOKIE } from '@/lib/academy/auth';
import type { AcademyPrincipal, AcademyUser } from '@/lib/types/academy';

export async function getCandidate(): Promise<AcademyPrincipal | null> {
  const token = (await cookies()).get(ACADEMY_COOKIE)?.value;
  if (!token) return null;
  const payload = verifyToken(token, 'session');
  if (!payload) return null;

  const snap = await getAdminDb().collection('academy_users').doc(payload.uid).get();
  if (!snap.exists) return null;
  const u = snap.data() as AcademyUser;
  if (u.status === 'locked') return null;

  return {
    uid: snap.id,
    name: u.name,
    username: u.username,
    status: u.status,
    currentStage: u.currentStage,
  };
}
