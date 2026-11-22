import type { DocumentData, Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { normalizeBrandAds, DEFAULT_BRAND_ADS } from '../brands/ads-config';
import { setConversationStage } from './stage-write';
import { pipelineStage, type StageableConversation } from './pipeline-stage';
import { filterGatewayHistoryMessages } from '../sanad/gateway/privacy';

/**
 * The AI's call when nobody classified a customer (owner decision Oct-12 2026, «2-ب»): once the brand's hours pass
 * (`ads.aiDecidesAfterHours`, default 48) with no moderator classification —
 *   - hot / warm / urgent = «مهم» → «بيفكر» (source 'ai'): Meta Lead + the brand's «بيفكر» reminders if switched on;
 *   - cold = «غير مهم» → `leadQuality: 'unqualified'`: never sent to Meta, listed in the exclusion audience.
 * A moderator always wins: classified threads are skipped, and a later moderator call simply overwrites the AI's.
 * Reuses the inbox heat classifier (classify-client.ts) — no new prompt — and its result when it is still current.
 */
export type Heat = 'hot' | 'warm' | 'cold' | 'urgent';
export interface DecideDeps {
  db: Firestore;
  now: number;
  classify: (history: string, clientName: string | undefined, messageCount: number) => Promise<{ classification: Heat; confidence: number; reason: string }>;
  sendLead: (brandId: string, conversation: DocumentData) => Promise<boolean>;
}
export interface DecideSummary { scanned: number; important: number; unqualified: number; aiCalls: number; aiFailures: number; skipped: Record<string, number> }
export interface DecideOptions { /** Daily pass over the last 7 days: picks up threads an AI outage or the hourly budget left undecided. */ catchUp?: boolean }

const H = 3_600_000;
/** Hourly: threads crossing the mark in the last 6 hours (up to 6 tries each). The daily catch-up looks back 7 days. */
const WINDOW_MS = 6 * H;
const CATCH_UP_WINDOW_MS = 7 * 24 * H;
const MAX_AI_CALLS = 25;
const CATCH_UP_AI_CALLS = 100;
const COLLECTION = 'gateway_conversations';
export const AI_ACTOR = { uid: 'ai-stage-decide', name: 'الذكاء الاصطناعي' };
/** «مهم». Anything else that is not exactly 'cold' is never acted on. */
const IMPORTANT: readonly string[] = ['hot', 'warm', 'urgent'];
const HEATS: readonly string[] = [...IMPORTANT, 'cold'];

const ms = (v: unknown): number => typeof v === 'number' ? v
  : v && typeof (v as { toMillis?: unknown }).toMillis === 'function' ? (v as { toMillis(): number }).toMillis() : 0;

/** Why a thread is not the AI's to decide (null = it is). */
export function notForAi(c: DocumentData, now: number): string | null {
  if (c.sanad?.owner === 'sanad') return 'sanad';
  if (c.stageSource || c.stageOverride) return 'already_classified';
  if (c.aiStageDecidedAt || c.leadQuality) return 'already_decided';
  if (c.optedOut === true) return 'opted_out';
  const tags = Array.isArray(c.tags) ? c.tags : [];
  if (c.ownerLocked === true || tags.includes('purchased') || tags.includes('completed') || pipelineStage(c as StageableConversation, now) === 'sold') return 'sold';
  return null;
}

export async function runAiStageDecisions(deps: DecideDeps, options: DecideOptions = {}): Promise<DecideSummary> {
  const summary: DecideSummary = { scanned: 0, important: 0, unqualified: 0, aiCalls: 0, aiFailures: 0, skipped: {} };
  const skip = (r: string) => { summary.skipped[r] = (summary.skipped[r] ?? 0) + 1; };
  const window = options.catchUp ? CATCH_UP_WINDOW_MS : WINDOW_MS;
  const budget = options.catchUp ? CATCH_UP_AI_CALLS : MAX_AI_CALLS;
  const hoursByBrand = new Map((await deps.db.collection('gateway_brands').get()).docs.map(d => [d.id, normalizeBrandAds(d.data().ads).aiDecidesAfterHours]));
  const hoursOf = (brandId: unknown) => hoursByBrand.get(String(brandId)) ?? DEFAULT_BRAND_ADS.aiDecidesAfterHours;
  const allHours = new Set([DEFAULT_BRAND_ADS.aiDecidesAfterHours, ...hoursByBrand.values()]);
  let consecutiveFailures = 0;

  for (const hours of allHours) {
    const to = deps.now - hours * H;
    const snap = await deps.db.collection(COLLECTION)
      .where('firstMessageAt', '>=', Timestamp.fromMillis(to - window)).where('firstMessageAt', '<', Timestamp.fromMillis(to)).get();
    for (const doc of snap.docs) {
      const c = doc.data();
      if (hoursOf(c.brandId) !== hours) continue; // that brand uses another mark — its own pass handles it
      summary.scanned++;
      const why = notForAi(c, deps.now);
      if (why) { skip(why); continue; }

      const msgs = await deps.db.collection('gateway_messages').where('conversationId', '==', doc.id).orderBy('timestamp', 'desc').limit(10).get();
      const lines = filterGatewayHistoryMessages(msgs.docs.map(m => m.data())).reverse() as { direction?: string; timestamp?: unknown; content?: { text?: string; caption?: string } }[];
      const inbound = lines.filter(m => m.direction === 'inbound');
      if (!inbound.length) {
        await doc.ref.set({ aiStageDecidedAt: Timestamp.fromMillis(deps.now), aiStageDecision: 'no_customer_message' }, { merge: true });
        skip('no_customer_message'); continue;
      }
      // The inbox classifier's verdict is reused when it was made after the customer's last message (our replies
      // after it change nothing about the customer).
      const lastInboundAt = Math.max(...inbound.map(m => ms(m.timestamp)));
      let heat: { classification: string; confidence: number; reason: string } | null =
        HEATS.includes(String(c.clientClassification)) && ms(c.classifiedAt) >= lastInboundAt
          ? { classification: String(c.clientClassification), confidence: Number(c.classificationConfidence) || 0, reason: String(c.classificationReason || '') }
          : null;
      if (!heat) {
        if (summary.aiCalls >= budget || consecutiveFailures >= 3) { skip('ai_budget'); continue; }
        const history = lines.map(m => (m.direction === 'inbound' ? 'العميل' : 'الشركة') + ': ' + (m.content?.text || m.content?.caption || '[مرفق]')).join('\n');
        summary.aiCalls++;
        try {
          heat = await deps.classify(history, typeof c.clientName === 'string' ? c.clientName : undefined, Number(c.messageCount) || lines.length);
          consecutiveFailures = 0;
          await doc.ref.set({ clientClassification: heat.classification, classificationConfidence: heat.confidence, classificationReason: heat.reason, classifiedAt: Timestamp.fromMillis(deps.now) }, { merge: true });
        } catch (e) {
          summary.aiFailures++; consecutiveFailures++;
          console.warn('[ai-stage-decide] classify failed (retried next run)', doc.id, e instanceof Error ? e.message : e);
          continue;
        }
      }

      const decidedAt = Timestamp.fromMillis(deps.now);
      if (heat.classification === 'cold') {
        // Checked again inside a transaction: a moderator classifying while the AI was thinking wins.
        const written = await deps.db.runTransaction(async tx => {
          const fresh = (await tx.get(doc.ref)).data();
          if (!fresh || notForAi(fresh, deps.now)) return false;
          tx.set(doc.ref, { leadQuality: 'unqualified', leadQualityAt: decidedAt, leadUnqualifiedAt: decidedAt, leadQualityReason: heat!.reason.slice(0, 300), leadQualitySource: 'ai', aiStageDecidedAt: decidedAt, aiStageDecision: 'unqualified' }, { merge: true });
          return true;
        });
        if (written) summary.unqualified++; else skip('already_classified');
        continue;
      }
      if (!IMPORTANT.includes(heat.classification)) { skip('unknown_verdict'); continue; }
      const res = await setConversationStage(deps.db, COLLECTION, doc.id, { stage: 'thinking' }, AI_ACTOR, {
        source: 'ai', onlyIfUnclassified: true, reason: heat.reason,
        sendLead: conv => deps.sendLead(String(c.brandId || ''), conv),
      });
      if (res.skipped) { skip('already_classified'); continue; }
      await doc.ref.set({ aiStageDecidedAt: decidedAt, aiStageDecision: 'important', leadQuality: 'qualified', leadQualityAt: decidedAt, leadQualitySource: 'ai' }, { merge: true });
      summary.important++;
    }
  }
  return summary;
}
