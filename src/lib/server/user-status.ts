// Server-only. The ONE place a user is activated, deactivated or archived.
//
// Owner decisions (2026-10-08, DASHBOARD_V2_PLAN.md ق2 + ق32):
//  · nobody is deactivated automatically; every manual change records WHO, WHEN and WHY
//    (fields on the user doc for the UI + an append-only audit_log entry for history);
//  · «delete» no longer exists — it ARCHIVES: the account is deactivated and hidden, the
//    Firestore record and the (disabled) Auth identity are kept.
//
// Deactivating locks the account at every layer: users/{uid}.isActive=false (live UI lockout +
// API guards) and Firebase Auth disabled + refresh tokens revoked. The departing moderator's
// conversations are redistributed and open tasks/fixed salary are reported back, exactly as
// /api/admin/set-user-active did before this was extracted.

import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import type { Auth } from 'firebase-admin/auth';
import { recordAudit } from '@/lib/audit/audit-log';

export interface UserStatusChange {
  db: Firestore;
  auth: Auth;
  uid: string;
  isActive: boolean;
  actor: { uid: string; name?: string | null };
  reason?: string | null;
  /** Also archive (the old «delete»): deactivate + hide from the users list. */
  archive?: boolean;
}

export interface UserStatusResult {
  authUpdated: boolean;
  warning?: string;
  reassigned: number | null;
  openTasks: number | null;
  fixedSalary: number | null;
}

const OPEN_TASK_STATUSES = ['new', 'in_progress', 'revision', 'submitted', 'to_review'];

export async function changeUserStatus(c: UserStatusChange): Promise<UserStatusResult> {
  const { db, auth, uid, isActive, actor } = c;
  const reason = (c.reason ?? '').toString().trim().slice(0, 500) || null;
  const ref = db.collection('users').doc(uid);
  const before = (await ref.get()).data() || {};
  const now = Timestamp.now();

  const statusFields: Record<string, unknown> = isActive
    ? { isActive: true, reactivatedAt: now, reactivatedBy: actor.uid, reactivatedByName: actor.name ?? null }
    : {
        isActive: false,
        deactivatedAt: now,
        deactivatedBy: actor.uid,
        deactivatedByName: actor.name ?? null,
        deactivationReason: reason,
      };
  if (c.archive) {
    Object.assign(statusFields, { archivedAt: now, archivedBy: actor.uid, archiveReason: reason });
  } else if (isActive && before.archivedAt) {
    // Re-activating an archived account un-archives it (the record was never removed).
    Object.assign(statusFields, { archivedAt: null, unarchivedAt: now, unarchivedBy: actor.uid });
  }

  // Firestore mirror first — the app's live lockout keys off this.
  await ref.update(statusFields);
  await recordAudit({
    action: c.archive ? 'user.archive' : isActive ? 'user.activate' : 'user.deactivate',
    actorUid: actor.uid,
    actorName: actor.name ?? null,
    target: { collection: 'users', id: uid },
    reason,
    before: { isActive: before.isActive ?? null, archivedAt: before.archivedAt ?? null },
    after: { isActive, archived: !!c.archive },
  });

  return finishUserStatusChange(c, before);
}

/** Apply the identity and workload effects after an atomic profile/audit write. */
export async function finishUserStatusChange(c: UserStatusChange, before: Record<string, any>): Promise<UserStatusResult> {
  const { db, auth, uid, isActive } = c;
  // Identity layer: block (or restore) login at the root.
  try {
    await auth.updateUser(uid, { disabled: !isActive });
    if (!isActive) await auth.revokeRefreshTokens(uid);
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    // A Firestore-only record has no Auth account to toggle — that is not a failure.
    if (code !== 'auth/user-not-found') {
      const warning = err instanceof Error ? err.message : 'auth_update_failed';
      return { authUpdated: false, warning, reassigned: null, openTasks: null, fixedSalary: null };
    }
  }

  let reassigned: number | null = null;
  let openTasks: number | null = null;
  let fixedSalary: number | null = null;
  if (!isActive) {
    // The departing moderator's conversations must find an owner immediately (they would
    // otherwise be hidden from everyone — measured on production, Sept 2026).
    try {
      const { reassignOrphanedConversations } = await import('@/lib/whatsapp/reassign-orphaned');
      const r = await reassignOrphanedConversations({ dryRun: false, onlyOwner: uid, db });
      reassigned = r.written;
    } catch (e) {
      console.error('[user-status] reassign failed (non-fatal)', e);
    }
    // Fixed salary is not zeroed by deactivation (partial months are a manual decision) and
    // open tasks need a human to redistribute — both are reported back to the admin.
    const fs = Number(before.fixedSalary) || 0;
    fixedSalary = fs > 0 && before.salaryType !== 'percentage' ? fs : null;
    try {
      const [asMod, asDes] = await Promise.all([
        db.collection('tasks').where('moderatorId', '==', uid).where('status', 'in', OPEN_TASK_STATUSES).count().get(),
        db.collection('tasks').where('designerId', '==', uid).where('status', 'in', OPEN_TASK_STATUSES).count().get(),
      ]);
      openTasks = asMod.data().count + asDes.data().count;
    } catch (e) {
      console.error('[user-status] open-task count failed (non-fatal)', e);
    }
  }

  return { authUpdated: true, reassigned, openTasks, fixedSalary };
}
