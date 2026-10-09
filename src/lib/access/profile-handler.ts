import { NextResponse } from 'next/server';
import type { Firestore } from 'firebase-admin/firestore';

import type { Operator } from '@/lib/api-auth';
import { profileRequestSchema, profileDiff } from './profile';
import { z } from 'zod';
interface Dependencies {
  authenticate: (request: Request) => Promise<Operator | NextResponse>;
  database: () => Firestore;
  timestamp: () => unknown;
  invalidate: (uid: string) => void;
  afterStatus?: (uid: string, active: boolean, actor: Operator, reason: string, before: Record<string, unknown>) => Promise<unknown>;
}
type Context = { params: Promise<{ id: string }> };
export function createProfileHandler(deps: Dependencies) {
  return async function PATCH(request: Request, context: Context) {
    const actor = await deps.authenticate(request);
    if (actor instanceof NextResponse) return actor;
    if (actor.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    try {
      const { id } = await context.params;
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new RangeError('Invalid user');
      const body = profileRequestSchema.parse(await request.json());
      if (body.changes.isActive === false && id === actor.uid) throw new RangeError('لا يمكنك تعطيل حسابك أنت');
      const db = deps.database();
      let statusBefore: Record<string, unknown> | undefined;
      const ref = db.collection('users').doc(id);
      await db.runTransaction(async tx => {
        statusBefore = undefined;
        const snapshot = await tx.get(ref);
        if (!snapshot.exists) throw new RangeError('User not found');
        const before = snapshot.data() || {};
        const patch: Record<string, unknown> = { ...body.changes };
        if (patch.attendanceProfile && typeof patch.attendanceProfile === 'object') patch.attendanceProfile = { ...before.attendanceProfile, ...patch.attendanceProfile };
        if ('payrollPolicyVersion' in patch) patch.payrollPolicyEffectiveFrom = patch.payrollPolicyVersion === 4 ? '2026-10' : null;
        // Preserve the current salary scheduling semantics for the existing controls.
        if (patch.salaryType && patch.salaryType !== (before.salaryType || 'percentage')) {
          const now = new Date();
          const month = now.toISOString().slice(0, 7);
          const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
          patch.salaryTypeEffectiveFrom = next.toISOString().slice(0, 7);
          patch.prevSalaryType = before.salaryTypeEffectiveFrom > month ? before.prevSalaryType || 'percentage' : before.salaryType || 'percentage';
          patch.prevFixedSalary = before.salaryTypeEffectiveFrom > month ? before.prevFixedSalary || 0 : before.fixedSalary || 0;
        }
        if (typeof patch.isActive === 'boolean' && patch.isActive !== (before.isActive !== false)) {
          statusBefore = before;
          Object.assign(patch, patch.isActive
            ? { reactivatedAt: deps.timestamp(), reactivatedBy: actor.uid, reactivatedByName: actor.name, ...(before.archivedAt ? { archivedAt: null, unarchivedAt: deps.timestamp(), unarchivedBy: actor.uid } : {}) }
            : { deactivatedAt: deps.timestamp(), deactivatedBy: actor.uid, deactivatedByName: actor.name, deactivationReason: body.reason || null });
        }
        const changes = profileDiff(before, patch, body.reason);
        if (!Object.keys(changes).length) return;
        const changedPatch = Object.fromEntries(Object.keys(changes).map(key => [key, patch[key]]));
        tx.update(ref, { ...changedPatch, updatedAt: deps.timestamp() });
        tx.create(db.collection('audit_log').doc(), {
          action: 'user.profile', targetCollection: 'users', targetId: id,
          actorId: actor.uid, actorUid: actor.uid, actorName: actor.name,
          timestamp: deps.timestamp(), at: deps.timestamp(), reason: body.reason || null, changes,
        });
      });
      deps.invalidate(id);
      const status = statusBefore && deps.afterStatus ? await deps.afterStatus(id, body.changes.isActive!, actor, body.reason || '', statusBefore) : undefined;
      return NextResponse.json({ ok: true, ...(status ? { status } : {}) });
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof RangeError || error instanceof SyntaxError) return NextResponse.json({ error: error.message }, { status: 400 });
      console.error('[user-profile]', error);
      return NextResponse.json({ error: 'تعذر حفظ الملف' }, { status: 500 });
    }
  }
}
