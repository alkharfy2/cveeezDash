/**
 * Shared Admin Authentication & Authorization Utilities
 *
 * FIX #56: isUserAdmin() was duplicated in 4 files with identical logic.
 * FIX #57: verifyAdminAuth() was duplicated in 4 files with inconsistent logic.
 *
 * Unified here as the single source of truth.
 */

import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminDb } from '@/firebase/admin-config';
import { logger } from '@/lib/utils/logger';

// ============================================
// isUserAdmin — consistent admin status check
// ============================================

/**
 * Check whether a user has admin privileges.
 *
 * Checks:
 *  1. `admins/{userId}` document exists  → admin
 *  2. `users/{userId}.role === 'admin'`  → admin
 *
 * Returns false on any error (fail-closed).
 */
export async function isUserAdmin(userId: string): Promise<boolean> {
  try {
    const adminDoc = await adminDb.collection('admins').doc(userId).get();
    if (adminDoc.exists) return true;

    const userDoc = await adminDb.collection('users').doc(userId).get();
    return userDoc.data()?.role === 'admin';
  } catch (error) {
    logger.error('Error checking admin status:', error);
    return false;
  }
}

// ============================================
// verifyAdminAuth — request-level admin guard
// ============================================

export type VerifyAdminResult =
  | { ok: true; uid: string; email: string | null }
  | { ok: false; res: Response };

/**
 * Verify that a request comes from an authenticated admin user.
 *
 * 1. Extracts and verifies the Bearer token.
 * 2. Checks admin status via `isUserAdmin()`.
 * 3. Returns the user's UID and email on success, or a ready-to-return
 *    error Response on failure.
 */
export async function verifyAdminAuth(
  request: NextRequest
): Promise<VerifyAdminResult> {
  const authHeader =
    request.headers.get('authorization') ||
    request.headers.get('Authorization');

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      ok: false,
      res: NextResponse.json(
        { error: 'Missing Authorization header' },
        { status: 401 }
      ),
    };
  }

  try {
    const token = authHeader.replace('Bearer ', '');
    const decoded = await adminAuth.verifyIdToken(token);

    const isAdmin = await isUserAdmin(decoded.uid);
    if (!isAdmin) {
      return {
        ok: false,
        res: NextResponse.json(
          { error: 'Forbidden - Admin access required' },
          { status: 403 }
        ),
      };
    }

    return { ok: true, uid: decoded.uid, email: decoded.email ?? null };
  } catch {
    return {
      ok: false,
      res: NextResponse.json(
        { error: 'Invalid or expired token' },
        { status: 401 }
      ),
    };
  }
}
