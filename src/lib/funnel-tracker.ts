import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';

export type FunnelStage =
  | 'first_message'      // initial inbound
  | 'discovery'          // AI/mod asking about needs
  | 'pricing_inquiry'    // client asked about price
  | 'objection'          // client raised concern
  | 'commitment'         // client said they'd buy
  | 'purchased';         // tag added

interface FunnelEvent {
  conversationId: string;
  stage: FunnelStage;
  triggerText?: string;
  at: Timestamp;
}

/**
 * Tracks conversion funnel events. Idempotent: re-tracking the same stage is a no-op.
 */
export async function trackFunnelEvent(
  conversationId: string,
  stage: FunnelStage,
  triggerText?: string
): Promise<void> {
  if (!conversationId || getApps().length === 0) return;
  try {
    const db = getFirestore();
    // Composite ID prevents duplicate stage tracking for same conv
    const id = `${conversationId}_${stage}`;
    const ref = db.collection('conversion_events').doc(id);
    const existing = await ref.get();
    if (existing.exists) return; // already tracked

    const event: FunnelEvent = {
      conversationId,
      stage,
      triggerText: triggerText?.slice(0, 200),
      at: Timestamp.now(),
    };
    await ref.set(event);

    // Also persist on the conversation doc for quick lookups
    await db.collection('whatsapp_conversations').doc(conversationId).set(
      { funnelStages: { [stage]: Timestamp.now() } },
      { merge: true }
    );
  } catch { /* non-fatal */ }
}

/**
 * Detects funnel stage from a client message.
 */
export function inferStageFromMessage(text: string): FunnelStage | null {
  const lower = text.toLowerCase();
  if (/هبدأ|هدفع|عاوز اشترك|هحول|تمام عاوز/.test(lower)) return 'commitment';
  if (/سعر|تكلفة|كام|بكام/.test(lower)) return 'pricing_inquiry';
  if (/غالي|مكلف|هفكر|خصم|متأكد|مش رخيص/.test(lower)) return 'objection';
  if (/مجالي|شغال|متخرج|بدور على|محتاج/.test(lower)) return 'discovery';
  return null;
}

/**
 * Get aggregated funnel counts for the AI Performance Dashboard.
 */
export async function getFunnelStats(daysBack = 30): Promise<{
  stages: Record<FunnelStage, number>;
  drops: { from: FunnelStage; to: FunnelStage; dropPct: number }[];
}> {
  const empty = {
    stages: {
      first_message: 0,
      discovery: 0,
      pricing_inquiry: 0,
      objection: 0,
      commitment: 0,
      purchased: 0,
    } as Record<FunnelStage, number>,
    drops: [],
  };
  if (getApps().length === 0) return empty;

  try {
    const db = getFirestore();
    const since = Timestamp.fromMillis(Date.now() - daysBack * 24 * 60 * 60 * 1000);
    const snap = await db.collection('conversion_events')
      .where('at', '>=', since)
      .limit(5000)
      .get();

    const counts: Record<FunnelStage, number> = { ...empty.stages };
    snap.forEach((d) => {
      const stage = d.data().stage as FunnelStage;
      if (counts[stage] !== undefined) counts[stage]++;
    });

    const stageOrder: FunnelStage[] = ['first_message', 'discovery', 'pricing_inquiry', 'commitment', 'purchased'];
    const drops: { from: FunnelStage; to: FunnelStage; dropPct: number }[] = [];
    for (let i = 0; i < stageOrder.length - 1; i++) {
      const fromCount = counts[stageOrder[i]];
      const toCount = counts[stageOrder[i + 1]];
      const dropPct = fromCount > 0 ? Math.round(((fromCount - toCount) / fromCount) * 100) : 0;
      drops.push({ from: stageOrder[i], to: stageOrder[i + 1], dropPct });
    }

    return { stages: counts, drops };
  } catch {
    return empty;
  }
}
