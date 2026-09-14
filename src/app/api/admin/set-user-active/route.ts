import { NextRequest, NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { requireOperator } from '@/lib/api-auth';

/**
 * Activate / deactivate a user — the single source of truth for the "تعطيل" toggle.
 *
 * Deactivating does TWO things atomically from the admin's perspective:
 *  1. Sets users/{uid}.isActive = false  → the app's live lockout (useUser
 *     onSnapshot) and the API guards (requireOperator/requireStaff) react.
 *  2. Disables the Firebase Auth account (disabled: true) + revokes refresh
 *     tokens → the user can no longer sign in AT ALL, and any still-live session
 *     loses the ability to refresh, so direct Firestore-SDK access dies too.
 *
 * Admin-only, verified from the caller's ID token (not a body field). A deactivated
 * admin is already rejected by requireOperator (account_disabled), and an admin
 * cannot deactivate themselves (avoids locking the last admin out of the app).
 */
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  let body: { uid?: unknown; isActive?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const uid = typeof body.uid === 'string' ? body.uid.trim() : '';
  const isActive = body.isActive === true;
  if (!uid) {
    return NextResponse.json({ error: 'uid_required' }, { status: 400 });
  }
  if (!isActive && uid === op.uid) {
    return NextResponse.json(
      { error: 'cannot_deactivate_self', message: 'لا يمكنك تعطيل حسابك أنت.' },
      { status: 400 }
    );
  }

  const adminAuth = getAdminAuth();
  const db = getAdminDb();

  // Firestore mirror first — the app's live lockout keys off this.
  await db.collection('users').doc(uid).update({ isActive });

  // Identity layer: block (or restore) login at the root.
  try {
    await adminAuth.updateUser(uid, { disabled: !isActive });
    if (!isActive) {
      // Kill any live session's ability to refresh its token.
      await adminAuth.revokeRefreshTokens(uid);
    }
  } catch (err: unknown) {
    // The Firestore flag already changed (app + API are locked either way); surface
    // that the Auth account couldn't be toggled so the admin knows to retry.
    const message = err instanceof Error ? err.message : 'auth_update_failed';
    return NextResponse.json(
      { success: true, authUpdated: false, warning: message },
      { status: 200 }
    );
  }

  // ── محادثات الموظف الخارج ───────────────────────────────────────────────
  // التعطيل بيقفل الحساب، بس محادثاته بتفضل مكتوبة باسمه — و`ownerOf` بترجع uid
  // مش بتاع حد شغال، فمفيش مودريتور بيطابقه والمحادثة تبقى **مخفية عن الجميع**.
  // ده اتقاس على الإنتاج: 380 من 800 محادثة في نافذة الإنبوكس صاحبها متعطّل،
  // و42 منهم عميل مستني رد — من ضمنهم عميلة دافعة بتشتكي من التأخير.
  //
  // بنعيد التوزيع هنا عشان الفجوة بين «اتعطّل» و«محادثاته لقت صاحب» تبقى صفر،
  // بدل ما نستنى الأدمن يفتكر يشغّل الروت بإيده.
  //
  // مش بنفشّل التعطيل لو ده وقع: قفل الحساب هو المطلوب الأساسي وقد اتنفّذ خلاص،
  // والتوزيع ينفع يتعاد من `/api/admin/reassign-orphaned` في أي وقت.
  let reassigned: number | null = null;
  if (!isActive) {
    try {
      const { reassignOrphanedConversations } = await import('@/lib/whatsapp/reassign-orphaned');
      const r = await reassignOrphanedConversations({ dryRun: false, onlyOwner: uid, db });
      reassigned = r.written;
      console.log(`[set-user-active] ${uid} اتعطّل — ${r.written} محادثة اتوزّعت`);
    } catch (e) {
      console.error('[set-user-active] reassign failed (non-fatal)', e);
    }
  }

  // ── مهام الموظف الخارج ─────────────────────────────────────────────────
  // المحادثات بتتوزّع فوق، لكن المهام لأ: مهمة مفتوحة موديريتورها أو مصممها اتعطّل
  // بتفضل واقفة من غير حد بيتابعها (لقينا حالتين فعليتين بعد تعطيل في سبتمبر 2026).
  // إعادة توزيع مهمة قرار بشري (عميل + سعر + مصمم)، فبنرجّع العدد بس عشان الأدمن
  // يشوفه في نفس اللحظة ويتصرّف — مش بننقلها لحد من وراه.
  // المرتب الثابت مش بيتصفّر بالتعطيل — المحاسبة ولوحة المودريتورز بيحسبوه كامل لحد ما
  // الأدمن يصفّره بإيده (قرار الشهور الجزئية يدوي). بنرجّع الرقم عشان يبان في نفس اللحظة.
  let fixedSalary: number | null = null;
  let openTasks: number | null = null;
  if (!isActive) {
    try {
      const u = (await db.collection('users').doc(uid).get()).data() || {};
      const fs = Number(u.fixedSalary) || 0;
      fixedSalary = fs > 0 && u.salaryType !== 'percentage' ? fs : null;
    } catch { /* non-fatal */ }
    try {
      const OPEN = ['new', 'in_progress', 'revision', 'submitted', 'to_review'];
      const [asMod, asDes] = await Promise.all([
        db.collection('tasks').where('moderatorId', '==', uid).where('status', 'in', OPEN).count().get(),
        db.collection('tasks').where('designerId', '==', uid).where('status', 'in', OPEN).count().get(),
      ]);
      openTasks = asMod.data().count + asDes.data().count;
    } catch (e) {
      console.error('[set-user-active] open-task count failed (non-fatal)', e);
    }
  }

  return NextResponse.json({ success: true, authUpdated: true, reassigned, openTasks, fixedSalary });
}
