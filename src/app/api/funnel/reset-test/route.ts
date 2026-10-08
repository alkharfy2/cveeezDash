import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
/**
 * POST /api/funnel/reset-test — put a TEST conversation back to zero.
 *
 * Walking the funnel once leaves the thread in a terminal state: completed, or
 * escalated because the tester typed something the flow correctly handed to a
 * human. Both are right behaviours — and both mean the tester can never run it
 * again. Staging mode without a reset is a one-shot.
 *
 * Restricted to numbers registered in `funnel_runtime.testPhones`. This wipes
 * escalations and conversation state, which must never be pointable at a real
 * customer: it would erase a genuine handoff and hide a waiting client from the
 * moderator who was about to answer them.
 */

import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { safeNormalizePhone } from '@/lib/phone';
import { getFunnelRuntime, isTestPhone } from '@/lib/funnel/gate';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'الأدمن فقط' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const e164 = safeNormalizePhone(String((body as { phone?: unknown })?.phone || ''));
  if (!e164) return NextResponse.json({ error: 'رقم غير صالح' }, { status: 400 });
  const digits = e164.replace(/\D/g, '');

  // The safety line. Everything below destroys state.
  const runtimeState = await getFunnelRuntime();
  if (!isTestPhone(runtimeState, digits)) {
    return NextResponse.json(
      { error: 'الرقم ده مش في أرقام التجربة — الإعادة للأرقام التجريبية فقط' },
      { status: 403 },
    );
  }

  const db = getAdminDb();
  const convRef = db.collection('whatsapp_conversations').doc(digits);
  const snap = await convRef.get();
  if (!snap.exists) {
    return NextResponse.json({ error: 'مفيش محادثة بالرقم ده' }, { status: 404 });
  }

  // ── Second barrier: never wipe a conversation with real money in it ──
  // Membership in testPhones was the ONLY guard. Egyptian numbers get recycled
  // and the list is hand-edited, so one typo — or one number that now belongs
  // to a real customer — would erase a paid client's payment review, hide them
  // from the moderator queue, and restart the sales pitch at someone who has
  // already paid.
  const conv = snap.data() || {};
  const hasRealMoney =
    conv.awaitingPaymentReview === true ||
    conv.paymentConfirmed === true ||
    (Array.isArray(conv.tags) && conv.tags.includes('purchased'));
  if (hasRealMoney) {
    return NextResponse.json(
      {
        error: 'المحادثة دي فيها دفع أو مراجعة دفع — مش هيتعمل ريست عليها',
        hint: 'لو ده رقم تجربة فعلاً، شيل علامة الدفع من المحادثة الأول.',
      },
      { status: 409 },
    );
  }

  // Resolve the escalations this test created, so a testing session does not
  // silently pile onto the moderators' real queue.
  let resolvedEscalations = 0;
  try {
    // Single-field query + in-memory status filter, deliberately: adding
    // `.where('status','in',…)` needs a composite index that does not exist,
    // and a missing index throws — which this catch would swallow, leaving test
    // escalations quietly piling onto the moderators' real queue. Twenty docs
    // is nothing to filter here.
    // limit(100), not 20: the cap is applied BEFORE the in-memory status
    // filter, so with 20 already-closed escalations on a well-tested number the
    // genuinely open ones were never read — they survived the reset and piled
    // onto the moderators' real queue, the exact failure this cleanup exists to
    // prevent.
    const escSnap = await db
      .collection('escalations')
      .where('conversationId', '==', digits)
      .limit(100)
      .get();

    const open = escSnap.docs.filter((d) => {
      const status = d.data()?.status;
      return status === 'pending' || status === 'assigned';
    });

    if (open.length) {
      const batch = db.batch();
      open.forEach((d) => {
        batch.update(d.ref, {
          status: 'resolved',
          resolvedAt: FieldValue.serverTimestamp(),
          resolutionNote: 'أُغلق تلقائيًا — إعادة ضبط محادثة تجريبية',
        });
      });
      await batch.commit();
      resolvedEscalations = open.length;
    }
  } catch (err) {
    // Non-fatal: the conversation reset below is what actually unblocks testing.
    console.warn('[funnel/reset-test] escalation cleanup failed', err);
  }

  await convRef.update({
    // FieldValue.delete() rather than null: the gate reads `funnelState.stepId`,
    // and a null object would leave a half-shaped record the engine has to
    // defend against on every read.
    funnelState: FieldValue.delete(),
    escalated: false,
    escalationReason: FieldValue.delete(),
    escalationId: FieldValue.delete(),
    escalationNotifiedAt: FieldValue.delete(),
    awaitingPaymentReview: FieldValue.delete(),
    funnelCollected: FieldValue.delete(),
    funnelCollectedAt: FieldValue.delete(),
    funnelReadyForProduction: FieldValue.delete(),
    funnelCompleteness: FieldValue.delete(),
    bridgeCvDocId: FieldValue.delete(),
    bridgeMagicLink: FieldValue.delete(),
    previewSentAt: FieldValue.delete(),
    previewPriceEgp: FieldValue.delete(),
    // Hand the thread back to the AI and clear the human-silence guard, which
    // would otherwise mute the funnel for 12h on the tester's own replies.
    assignedToAi: true,
    ...assignmentLogFields('AI', 'test', op.uid),
    assignedModerator: 'AI',
    assignedModeratorName: 'AI (الفلو)',
    lastHumanReplyAt: FieldValue.delete(),
    needsCoverage: false,
    coverageSince: null,
    updatedAt: FieldValue.serverTimestamp(),
  });

  console.log(`[funnel/reset-test] ${digits} reset by ${op.name} (${resolvedEscalations} escalations closed)`);
  return NextResponse.json({ ok: true, conversationId: digits, resolvedEscalations });
}
