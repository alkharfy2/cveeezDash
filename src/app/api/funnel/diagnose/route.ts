/**
 * GET /api/funnel/diagnose?phone=… — why did (or didn't) the funnel run?
 *
 * Built after a live debugging session that should have taken five seconds and
 * took far longer: the funnel silently did nothing for a tester, and there were
 * EIGHT possible reasons with no way to see which one fired. Shipping a gate
 * with that many independent stop conditions and no read-out was the mistake.
 *
 * This runs the REAL gate against the REAL conversation — not a re-implemented
 * approximation, which would drift and lie exactly when it matters — and dumps
 * every input that fed the decision.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { safeNormalizePhone } from '@/lib/phone';
import {
  shouldFunnelHandle, funnelPreflight, getFunnelRuntime, isTestPhone,
  SKIP_REASON_LABELS,
} from '@/lib/funnel/gate';
import { getCachedFlow, invalidateFlowCache } from '@/lib/funnel/store';
import { invalidateRuntimeCache } from '@/lib/funnel/gate';

export const runtime = 'nodejs';

function ms(v: unknown): number | null {
  if (typeof v === 'number') return v;
  const ts = v as { toMillis?: () => number } | null | undefined;
  return ts?.toMillis?.() ?? null;
}

export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'الأدمن فقط' }, { status: 403 });
  }

  const raw = request.nextUrl.searchParams.get('phone') || '';
  const e164 = safeNormalizePhone(raw);
  if (!e164) return NextResponse.json({ error: 'رقم غير صالح' }, { status: 400 });
  const digits = e164.replace(/\D/g, '');

  // Caches are the whole point of the gate being cheap, and the whole reason a
  // diagnostic can lie. Clear them so this reads live state.
  invalidateRuntimeCache();
  invalidateFlowCache();

  const [runtimeState, flow, convSnap, aiSnap] = await Promise.all([
    getFunnelRuntime(),
    getCachedFlow(),
    getAdminDb().collection('whatsapp_conversations').doc(digits).get(),
    getAdminDb().collection('whatsapp_settings').doc('ai').get(),
  ]);

  const conv = convSnap.exists ? convSnap.data() || {} : null;
  const tester = isTestPhone(runtimeState, digits);

  const pre = await funnelPreflight(digits);
  const decision = conv ? await shouldFunnelHandle(conv, digits) : null;

  const reason = !pre.ok ? pre.reason : decision && !decision.run ? decision.reason : null;

  return NextResponse.json({
    phone: { input: raw, normalized: e164, conversationId: digits },
    verdict: {
      willRun: !!decision?.run,
      reason,
      reasonLabel: reason ? SKIP_REASON_LABELS[reason] : null,
      // The single most useful line: whether this number is in staging mode.
      isTestNumber: tester,
    },
    switches: {
      envKillSwitch: process.env.FUNNEL_KILL_SWITCH === '1',
      runtimeKilled: runtimeState.killed,
      globalAiEnabled: aiSnap.exists ? aiSnap.data()?.aiEnabled === true : false,
      flowExists: !!flow,
      flowEnabled: !!flow?.enabled,
      flowVersion: flow?.version ?? null,
      flowSteps: flow?.steps.length ?? 0,
      enabledAt: runtimeState.enabledAt ?? null,
      testPhones: runtimeState.testPhones ?? [],
      bridgeConfigured: !!process.env.CVEEEZ_SITE_URL?.trim() && !!process.env.BRIDGE_SHARED_SECRET?.trim(),
    },
    conversation: conv
      ? {
          exists: true,
          createdAt: ms(conv.createdAt),
          // The three fields that most often explain a silent skip.
          lastHumanReplyAt: ms(conv.lastHumanReplyAt),
          hoursSinceHumanReply: ms(conv.lastHumanReplyAt)
            ? Math.round(((Date.now() - (ms(conv.lastHumanReplyAt) || 0)) / 3_600_000) * 10) / 10
            : null,
          escalated: conv.escalated === true,
          optedOut: conv.optedOut === true,
          aiPaused: conv.aiPaused === true,
          assignedToAi: conv.assignedToAi === true,
          assignedModeratorName: conv.assignedModeratorName ?? null,
          funnelState: conv.funnelState
            ? {
                stepId: (conv.funnelState as { stepId?: string }).stepId ?? null,
                completedAt: ms((conv.funnelState as { completedAt?: unknown }).completedAt),
                repliesOnCurrentStep:
                  (conv.funnelState as { repliesOnCurrentStep?: number }).repliesOnCurrentStep ?? 0,
                vars: Object.keys((conv.funnelState as { vars?: object }).vars || {}),
              }
            : null,
        }
      : { exists: false, note: 'مفيش محادثة بالرقم ده — الفلو بيشتغل على محادثة موجودة فقط' },
  });
}
