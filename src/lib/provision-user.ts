// Shared staff-account provisioner — Firebase Auth account + `users/{uid}` doc.
// Built on the shared getAdminAuth()/getAdminDb() (consistent with academy routes).
// Reused by /api/admin/create-user AND the academy D8 activate handoff so the logic
// is not duplicated (CLAUDE.md). Idempotent on an existing email.
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { normalizePhoneNumberToE164 } from '@/lib/phone';

export interface ProvisionStaffInput {
  name: string;
  email: string;
  password: string;
  phoneNumber?: string;
  role: string;
}
export interface ProvisionStaffResult {
  uid: string;
  existing: boolean;
}

/**
 * Creates (or, if the email already exists, returns) a staff Firebase Auth account and its
 * users/{uid} doc with isActive:true. Throws on an invalid phone (caller maps to 400).
 */
export async function provisionStaffUser(input: ProvisionStaffInput): Promise<ProvisionStaffResult> {
  const auth = getAdminAuth();
  const db = getAdminDb();
  // Throws on an invalid non-empty phone; undefined/empty is allowed.
  const normalizedPhone = input.phoneNumber ? normalizePhoneNumberToE164(input.phoneNumber) : undefined;

  try {
    const rec = await auth.createUser({
      email: input.email,
      password: input.password,
      displayName: input.name,
      phoneNumber: normalizedPhone,
    });
    await db.collection('users').doc(rec.uid).set({
      uid: rec.uid,
      name: input.name,
      email: input.email,
      phoneNumber: normalizedPhone || '',
      role: input.role,
      isActive: true,
      createdAt: Timestamp.now(),
    });
    return { uid: rec.uid, existing: false };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('email-already-exists')) {
      const existing = await auth.getUserByEmail(input.email);
      return { uid: existing.uid, existing: true };
    }
    throw e;
  }
}
