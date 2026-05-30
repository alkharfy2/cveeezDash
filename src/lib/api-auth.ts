// Server-side auth guards for /api routes.
// Verifies the caller is a logged-in operator via their Firebase ID token.
import { NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';

export const OPERATOR_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];

export interface Operator {
  uid: string;
  role: string;
  name: string;
}

/**
 * Require a logged-in operator (admin / moderator / team_leader / moderator_manager).
 *
 * Returns the verified Operator on success, or a NextResponse (401/403) that the
 * caller must return immediately:
 *
 *   const op = await requireOperator(request);
 *   if (op instanceof NextResponse) return op;
 *   // ...use op.uid / op.name / op.role
 */
export async function requireOperator(request: Request): Promise<Operator | NextResponse> {
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const decoded = await getAdminAuth().verifyIdToken(token).catch(() => null);
  if (!decoded?.uid) return NextResponse.json({ error: 'invalid_token' }, { status: 401 });

  const snap = await getAdminDb().collection('users').doc(decoded.uid).get();
  const data = (snap.data() || {}) as { role?: string; name?: string };
  if (!data.role || !OPERATOR_ROLES.includes(data.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  return {
    uid: decoded.uid,
    role: data.role,
    name: data.name || decoded.name || 'Unknown',
  };
}

/**
 * Like requireOperator, but also accepts a trusted server-to-server secret
 * (INTERNAL_API_SECRET or CRON_SECRET) for routes that may be triggered by
 * cron jobs / internal services in addition to operators.
 */
export async function requireOperatorOrSecret(request: Request): Promise<Operator | NextResponse> {
  const headerSecret =
    request.headers.get('x-internal-auth') ||
    (request.headers.get('authorization') || '').replace('Bearer ', '');

  if (process.env.INTERNAL_API_SECRET && headerSecret === process.env.INTERNAL_API_SECRET) {
    return { uid: 'system', role: 'admin', name: 'System' };
  }
  if (process.env.CRON_SECRET && headerSecret === process.env.CRON_SECRET) {
    return { uid: 'system', role: 'admin', name: 'System' };
  }
  return requireOperator(request);
}
