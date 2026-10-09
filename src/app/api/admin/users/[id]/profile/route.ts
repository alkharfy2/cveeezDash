import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb, getAdminAuth } from '@/lib/firebase-admin';
import { requireStaff, invalidateGuardUser } from '@/lib/api-auth';
import { createProfileHandler } from '@/lib/access/profile-handler';
import { finishUserStatusChange } from '@/lib/server/user-status';
export const PATCH = createProfileHandler({
  authenticate: requireStaff,
  database: getAdminDb,
  timestamp: () => FieldValue.serverTimestamp(),
  invalidate: invalidateGuardUser,
  afterStatus: (uid, isActive, actor, reason, before) => finishUserStatusChange({ db: getAdminDb(), auth: getAdminAuth(), uid, isActive, actor, reason }, before),
});
