// Surfaces AI-pipeline failures instead of letting them die in a silent
// catch. The Gemini-key outage went unnoticed until a customer complained —
// this makes any future AI failure page the admins fast, while staying
// heavily throttled so an outage can't spam thousands of pushes.

import { getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

export type AiFailureSeverity = 'critical' | 'warning';

/** Auth/config errors = critical (won't self-heal). Quota/rate = warning. */
export function classifyAiFailure(error: unknown): AiFailureSeverity {
  const t = error instanceof Error ? `${error.name} ${error.message} ${error.stack || ''}` : String(error);
  if (/API_KEY_INVALID|API key not valid|PERMISSION_DENIED|unauthorized|unauthenticated|\b401\b|\b403\b|invalid.*key|billing|disabled|SERVICE_DISABLED/i.test(t)) {
    return 'critical';
  }
  return 'warning';
}

// In-memory throttle (per warm lambda). Critical: 10 min. Warning: 30 min.
const lastSentAt: Record<AiFailureSeverity, number> = { critical: 0, warning: 0 };
const THROTTLE_MS: Record<AiFailureSeverity, number> = { critical: 10 * 60_000, warning: 30 * 60_000 };

/**
 * Records + alerts an AI failure. Never throws and never blocks the caller —
 * always safe to `await` from inside a reply-generation catch block.
 */
export async function notifyAiFailure(
  error: unknown,
  context: { provider: 'gemini' | 'claude'; stage?: string; conversationId?: string } = { provider: 'gemini' },
): Promise<void> {
  const severity = classifyAiFailure(error);
  const message = error instanceof Error ? error.message : String(error);

  // Always log (structured) so logs capture it even if alerting is throttled/fails.
  console.error(
    `[ai-failure] severity=${severity} provider=${context.provider} stage=${context.stage || 'n/a'} ` +
    `conv=${context.conversationId || 'n/a'} msg=${message.slice(0, 300)}`,
  );

  const now = Date.now();
  if (now - lastSentAt[severity] < THROTTLE_MS[severity]) return;
  lastSentAt[severity] = now;

  if (getApps().length === 0) return;

  try {
    const db = getFirestore();

    // Cross-instance throttle: the in-memory guard above is per warm lambda,
    // so a multi-instance outage burst could still flood admins. A shared
    // alert_throttle doc dedups across all instances. Transactional
    // read-modify so concurrent webhooks can't all pass simultaneously.
    const throttleRef = db.collection('alert_throttle').doc(`ai_failure_${severity}`);
    const mayAlert = await db.runTransaction(async (tx) => {
      const snap = await tx.get(throttleRef);
      const last = (snap.exists ? snap.data()?.firedAt : 0) as number | { toMillis?: () => number } | undefined;
      const lastMs = typeof last === 'number' ? last : last?.toMillis?.() ?? 0;
      if (Date.now() - lastMs < THROTTLE_MS[severity]) return false;
      tx.set(throttleRef, { firedAt: Date.now(), severity });
      return true;
    }).catch(() => true); // on throttle-store failure, prefer alerting over silence
    if (!mayAlert) return;

    // Lightweight health-event log (powers the AI monitoring dashboard).
    await db.collection('ai_health_events').add({
      severity,
      provider: context.provider,
      stage: context.stage || null,
      conversationId: context.conversationId || null,
      message: message.slice(0, 500),
      createdAt: new Date(),
    }).catch(() => {});

    // Push the admins. Wrapped so a messaging failure can never bubble up.
    const { sendPushToUsers } = await import('./push-fcm');
    await sendPushToUsers({
      userIds: [],
      includeAdmins: true,
      title: severity === 'critical' ? '🔴 عطل في الذكاء الاصطناعي' : '⚠️ تنبيه: ضغط على الذكاء الاصطناعي',
      body: severity === 'critical'
        ? `الـ AI توقف عن الرد (${context.provider}). السبب: ${message.slice(0, 120)}`
        : `الـ AI واجه ضغط/حد استخدام (${context.provider}). يرجى المتابعة.`,
      link: '/dashboard/moderator-performance',
    }).catch(() => {});
  } catch {
    /* alerting must never break reply generation */
  }
}
