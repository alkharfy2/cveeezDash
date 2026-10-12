import { Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { pipelineStage, CLASSIFIED_SOURCES, type PipelineStage } from './pipeline-stage';

/**
 * «التصنيف» (owner decision Oct-11 2026): a moderator classifies a customer as في محادثة / بيفكر / خسران
 * («اشترى» is registered through «سجّل بيع» so it lands in `sales`, Meta and the ownership lock).
 *   - بيفكر = عميل مهم → Meta «Lead» once per conversation.
 *   - خسران → exclusion audience (later), with the reason.
 * One writer for every channel. Before this the panel always posted to the official-line route, so a stage picked on
 * a gateway thread (95% of traffic) was written into `whatsapp_conversations` and never reached the conversation.
 */
export const MODERATOR_STAGES = ['in_conversation', 'thinking', 'lost'] as const;
const ACCEPTED: readonly string[] = ['new', ...MODERATOR_STAGES];

export interface StageDeps {
  /** Sends Meta's «Lead» for a serious prospect; resolves true when Meta accepted it. */
  sendLead?: (conversation: DocumentData) => Promise<boolean>;
  /** 'ai' = decided by ai-stage-decide.ts after the brand's hours with no moderator call (owner decision Oct-12 2026). */
  source?: 'moderator' | 'ai';
  /** The AI never overrides a moderator: a thread someone already classified is left alone. */
  onlyIfUnclassified?: boolean;
  /** The AI's one-line reason, shown to whoever opens the thread. */
  reason?: string;
}


export async function setConversationStage(
  db: Firestore,
  collection: string,
  conversationId: string,
  input: { stage?: unknown; lostReason?: unknown },
  actor: { uid: string; name?: string },
  deps: StageDeps = {},
): Promise<{ stage: PipelineStage; before: PipelineStage; leadSent: boolean | null; skipped?: true }> {
  const stage = String(input.stage ?? '');
  if (stage === 'sold') throw new RangeError('البيع بيتسجّل من نافذة «سجّل بيع» مش من هنا');
  if (!ACCEPTED.includes(stage)) throw new RangeError('مرحلة غير معروفة');
  if (!conversationId || conversationId.includes('/')) throw new RangeError('محادثة غير صحيحة');
  const ref = db.collection(collection).doc(conversationId);
  const snap = await ref.get();
  // Never create a phantom document in another channel's collection.
  if (!snap.exists) throw new RangeError('المحادثة غير موجودة');
  const conversation = snap.data() ?? {};
  const before = pipelineStage(conversation as Parameters<typeof pipelineStage>[0]);
  // Any existing classification blocks the AI — including an old one written without a source.
  if (deps.onlyIfUnclassified && (conversation.stageSource || conversation.stageOverride)) return { stage: before, before, leadSent: null, skipped: true };
  const source = deps.source ?? 'moderator';
  const now = Timestamp.now();
  // «بيفكر» reminders (stage-follow-up.ts): entering the stage starts the sequence from step 1 (due 0 = the next run
  // plans it); any other stage takes the thread out of the reminder queue.
  // Picking «بيفكر» again also (re)queues a thread that never got a due time — classified before the reminders
  // existed, or carrying the old migration's sourceless `thinking`.
  // A moderator confirming the AI's «بيفكر» keeps the sequence where it is (no step is sent twice).
  const enteringThinking = stage === 'thinking' && (conversation.stageOverride !== 'thinking'
    || !CLASSIFIED_SOURCES.includes(String(conversation.stageSource)) || conversation.stageFollowUpDueAt === undefined);
  const followUp = enteringThinking ? { stageFollowUp: null, stageFollowUpDueAt: 0 }
    : stage === 'thinking' ? {} : { stageFollowUpDueAt: null };
  await ref.set({
    ...followUp,
    stageOverride: stage,
    stageOverrideAt: now,
    stageOverrideBy: actor.name || actor.uid,
    stageOverrideByUid: actor.uid,
    stageSource: source,
    aiStageReason: source === 'ai' ? (deps.reason ?? '').slice(0, 300) || null : null,
    // A moderator's call replaces the AI's «غير مهم» (ai-stage-decide.ts) — it must not stay in the exclusion audience.
    ...(source === 'moderator' && conversation.leadQualitySource === 'ai'
      ? { leadQuality: null, leadQualityAt: null, leadUnqualifiedAt: null, leadQualityReason: null, leadQualitySource: null } : {}),
    // A stale loss reason on a customer who came back misleads whoever opens the thread next.
    lostReason: stage === 'lost' ? (String(input.lostReason ?? '').trim().slice(0, 300) || 'غير محدد') : null,
    updatedAt: now,
  }, { merge: true });

  // بيفكر = عميل مهم → «Lead», once per conversation: `leadEventSentAt` is the only guard. (It used to also require the
  // derived stage to differ from «بيفكر» — but a thread that got a price quote derives «بيفكر» on its own, so a moderator
  // classifying exactly those serious customers never sent the Lead.)
  let leadSent: boolean | null = null;
  if (stage === 'thinking' && !conversation.leadEventSentAt && deps.sendLead) {
    leadSent = await deps.sendLead({ ...conversation, id: conversationId }).catch(() => false);
    if (leadSent) await ref.set({ leadEventSentAt: Timestamp.now() }, { merge: true });
  }
  return { stage: stage as PipelineStage, before, leadSent };
}
