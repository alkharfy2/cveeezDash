/**
 * One complete funnel turn: gate → advance → send → persist → act.
 *
 * Lives here rather than inside the webhook handler on purpose. `ai-handler.ts`
 * is ~1500 lines of load-bearing production path that answers thousands of real
 * conversations; the funnel's insertion point there is a handful of lines that
 * call this and bail out. Everything that can go wrong with the funnel goes
 * wrong in this file, where it can be read in one sitting.
 *
 * The contract with the caller is deliberately blunt: `handled: true` means the
 * funnel has ALREADY replied to the client and the normal AI pipeline must not
 * run. Anything else means the funnel did nothing at all.
 */

import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { shouldFunnelHandle, funnelPreflight, FUNNEL_SENT_BY, type FunnelSkipReason } from './gate';
import { startFlow, advanceFlow, type EngineState, type OutboundMessage } from './engine';
import { checkCompleteness, collectedFactKeys, type CvDataInput } from './completeness';
import type { FunnelAction, FunnelFlow } from './schema';

export interface FunnelTurnInput {
  conversationId: string;
  /** Digits-only WhatsApp id used as the send target. */
  waId: string;
  clientName?: string;
  messageText: string;
  /** Row/button id when the client tapped rather than typed. */
  optionId?: string;
  hasMedia?: boolean;
  mediaUrl?: string;
  /**
   * The inbound message id. Used for idempotency: Meta re-delivers webhooks,
   * and without this a re-delivery replays the turn — the client gets the same
   * question twice AND the flow advances twice off one answer.
   */
  wamid?: string;
}

/**
 * How long to wait for a typing client to finish before answering free text.
 *
 * The existing AI pipeline debounces 18s. That is far too slow here: this flow
 * is menus and one-line answers, and a client who taps a button expects an
 * instant reply. So taps are answered immediately and only free text waits —
 * long enough to absorb a burst ("عايز" / "cv" / "لو سمحت" as three messages),
 * short enough to still feel like a conversation.
 */
const TEXT_DEBOUNCE_MS = 6000;

/**
 * The intro price quoted on the teaser (owner decision: 150 EGP).
 *
 * Mirrors the constant in the site's bridge route, which prints it on the image
 * itself. Kept OUT of pricing-config on purpose — that file drives quotes for
 * the human-sold services (ATS from 250), and a change there must not silently
 * rewrite what the automated funnel charges.
 */
const PREVIEW_UNLOCK_PRICE_EGP = 150;

export interface FunnelTurnResult {
  /** True ⇒ the funnel replied; the caller MUST skip the normal AI pipeline. */
  handled: boolean;
  reason?: FunnelSkipReason | 'error';
  escalated?: boolean;
  stepId?: string;
  completed?: boolean;
}

/**
 * Marks "we asked for missing data and are waiting for it".
 *
 * The completeness gate is a loop, not a node: keep asking until the data is
 * usable. That does not fit a fixed step graph, so it is handled here and
 * parked in a var rather than bent into a step. The `__` prefix keeps it out of
 * the way of real answers.
 */
const GAPS_PENDING = '__gapsPending';

function toEngineState(raw: unknown, flow: FunnelFlow): EngineState | null {
  const s = raw as {
    flowId?: string; flowVersion?: number; stepId?: string;
    vars?: Record<string, string>; repliesOnCurrentStep?: number;
    stepHistory?: string[]; completedAt?: unknown;
  } | null | undefined;
  if (!s?.stepId) return null;
  return {
    flowId: s.flowId || flow.id,
    flowVersion: typeof s.flowVersion === 'number' ? s.flowVersion : flow.version,
    stepId: s.stepId,
    vars: s.vars || {},
    repliesOnCurrentStep: s.repliesOnCurrentStep || 0,
    stepHistory: Array.isArray(s.stepHistory) ? s.stepHistory : [],
    completed: !!s.completedAt,
  };
}

/** Map the funnel's collected vars onto the shape the completeness gate reads. */
function varsToCvData(vars: Record<string, string>): CvDataInput {
  return {
    clientName: vars.clientName,
    clientJobTitle: vars.clientJobTitle,
    clientEmail: vars.clientEmail,
    clientPhone: vars.clientPhone,
    clientEducation: vars.clientEducation,
    clientExperience: vars.clientExperience,
    clientSkills: vars.clientSkills,
    clientLinkedIn: vars.clientLinkedIn,
    clientCountry: vars.clientCountry,
    englishLevel: vars.englishLevel,
    // The flow asks for every optional field in ONE message; whatever the client
    // wrote lands here and counts as an answer for all of them.
    achievements: vars.achievements || vars.extras,
  };
}

/**
 * The runtime's outside world, injectable.
 *
 * Every one of these is a real network or database call, and the interesting
 * behaviour here — the gap loop, the double-answer guarantee, what happens when
 * a send fails — is exactly the behaviour you cannot exercise against the real
 * ones. Defaults do the normal dynamic imports, so production callers pass
 * nothing and tests pass fakes without mocking the module loader.
 */
export interface FunnelDeps {
  sendMessage(to: string, msg: OutboundMessage): Promise<string>;
  saveOutbound(data: {
    to: string; type: 'text' | 'interactive'; content: Record<string, unknown>;
    waMessageId: string; sentBy: string; clientName?: string;
  }): Promise<void>;
  escalate(data: {
    conversationId: string; brand: string; reason: 'unknown_service' | 'complex_question';
    reasonDetails: string; aiSummary: string; clientPhone: string; clientName?: string;
  }): Promise<void>;
  pricingBlocks(): Promise<{ PRICING_BLOCK: string; PAYMENT_BLOCK: string }>;
  /**
   * Absorb a burst of quick messages. Resolves true if THIS turn should still
   * answer, false if a newer message arrived and will run its own turn.
   */
  debounceText(conversationId: string): Promise<boolean>;
  /**
   * Build the CV on cveeez.net and send the blurred teaser + the offer.
   *
   * Returns `sentPreview: false` (rather than throwing) when the bridge is not
   * configured or the render failed, so the caller can fall back to a human
   * handoff instead of leaving the client waiting for a file.
   */
  generatePreview(ctx: {
    conversationId: string;
    waId: string;
    clientName: string;
    vars: Record<string, string>;
  }): Promise<{ sentPreview: boolean; error?: string } | null>;
}

const defaultDeps: FunnelDeps = {
  async sendMessage(to, msg) {
    const api = await import('@/lib/whatsapp-api');
    if (msg.kind === 'list') {
      return api.sendInteractiveList(to, msg.header, msg.body, msg.footer, msg.buttonText, msg.sections);
    }
    if (msg.kind === 'buttons') {
      return api.sendInteractiveButtons(to, msg.text, msg.buttons, msg.header, msg.footer);
    }
    return api.sendTextMessage(to, msg.text);
  },
  async saveOutbound(data) {
    const { saveOutboundMessage } = await import('@/lib/whatsapp/messages');
    await saveOutboundMessage(data as Parameters<typeof saveOutboundMessage>[0]);
  },
  async escalate(data) {
    const { createEscalation } = await import('@/lib/escalation-service');
    await createEscalation(data);
  },
  async pricingBlocks() {
    const { PRICING_BLOCK, PAYMENT_BLOCK } = await import('@/lib/pricing-config');
    return { PRICING_BLOCK, PAYMENT_BLOCK };
  },
  async debounceText(conversationId) {
    // Reuses the pipeline's existing pending-reply stamp, so a funnel turn and
    // an AI turn cannot both decide they are the latest for one conversation.
    const { markPendingReply, isStillLatestPending, delay } = await import('@/lib/ai-debounce');
    const stamp = await markPendingReply(conversationId);
    await delay(TEXT_DEBOUNCE_MS);
    return isStillLatestPending(conversationId, stamp);
  },

  async generatePreview(ctx) {
    const { isBridgeConfigured, requestCvGenerate } = await import('@/lib/bridge/client');
    if (!isBridgeConfigured()) return { sentPreview: false, error: 'bridge_not_configured' };

    try {
      // Deterministic requestId: a retry of the SAME conversation at the SAME
      // funnel completion reuses the bridge's idempotency record instead of
      // minting a second CV the client would then be charged for twice.
      const requestId = `wa-${ctx.conversationId}-${ctx.vars.cvTemplate || 'ats'}-${ctx.vars.cvLanguage || 'ar'}`;

      const res = await requestCvGenerate({
        requestId,
        taskId: ctx.conversationId,
        phone: ctx.waId.replace(/\D/g, ''),
        clientName: ctx.clientName,
        language: (ctx.vars.cvLanguage as 'ar' | 'en' | 'both') || 'ar',
        template: (ctx.vars.cvTemplate as 'ats' | 'standard' | 'gulf' | 'europass') || 'ats',
        mode: 'preview',
        profile: varsToCvData(ctx.vars),
        // The anti-hallucination whitelist: the generator may only use facts
        // that appear here. Anything it cannot trace back is dropped.
        facts: collectedFactKeys(varsToCvData(ctx.vars)),
      });

      if (!res.previewImageBase64) {
        return { sentPreview: false, error: res.renderError || 'render_pending' };
      }

      const api = await import('@/lib/whatsapp-api');
      const { saveOutboundMessage } = await import('@/lib/whatsapp/messages');

      const mediaId = await api.uploadMedia(
        Buffer.from(res.previewImageBase64, 'base64'),
        'image/png',
        `cv-preview-${ctx.conversationId}.png`,
      );
      const caption =
        `${ctx.clientName}، دي سيرتك جاهزة ✨\n`
        + `الجزء الأول واضح، والباقي بيتفتح بعد الدفع.\n\n`
        + `💰 ${PREVIEW_UNLOCK_PRICE_EGP} جنيه بس (عرض مبدئي) وتستلم PDF + Word.\n`
        + `ابعتلي "تمام" وهبعتلك طرق الدفع.`;

      const waMessageId = await api.sendMediaByIdMessage(ctx.waId, 'image', mediaId, { caption });
      await saveOutboundMessage({
        to: ctx.waId,
        type: 'image',
        content: { text: caption, mediaId },
        waMessageId,
        sentBy: FUNNEL_SENT_BY,
        clientName: ctx.clientName,
      });

      // Record what was offered so a payment can be matched back to this CV.
      await getAdminDb().collection('whatsapp_conversations').doc(ctx.conversationId).set(
        {
          bridgeCvDocId: res.docId,
          bridgeMagicLink: res.magicLink,
          previewSentAt: Timestamp.now(),
          previewPriceEgp: PREVIEW_UNLOCK_PRICE_EGP,
        },
        { merge: true },
      );

      return { sentPreview: true };
    } catch (err) {
      console.error('[funnel/runtime] preview generation failed', err);
      return { sentPreview: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
};

/**
 * Send and log. `sentBy` is FUNNEL_SENT_BY, which MUST keep its `ai-` prefix:
 * saveOutboundMessage treats any other sender as a human reply, which would
 * make the gate mute the funnel right after its own message. See gate.ts.
 */
async function deliver(
  deps: FunnelDeps,
  to: string,
  clientName: string | undefined,
  messages: OutboundMessage[],
  /** Called after each successful send so the caller knows a partial delivery happened. */
  onSent: () => void = () => {},
): Promise<void> {
  for (const msg of messages) {
    const waMessageId = await deps.sendMessage(to, msg);
    onSent();
    const text = msg.kind === 'list' ? `${msg.header}\n${msg.body}` : msg.text;
    await deps.saveOutbound({
      to,
      type: msg.kind === 'text' ? 'text' : 'interactive',
      content: msg.kind === 'list' ? { text, sections: msg.sections } : { text },
      waMessageId,
      sentBy: FUNNEL_SENT_BY,
      clientName,
    });
  }
}

async function persistState(
  conversationId: string,
  state: EngineState,
  advanced: boolean,
  claimOwnership = false,
  /** Stamped so a Meta re-delivery of the same message is recognised and skipped. */
  lastInboundWamid?: string,
): Promise<void> {
  const now = Timestamp.now();
  const patch: Record<string, unknown> = {
    'funnelState.flowId': state.flowId,
    'funnelState.flowVersion': state.flowVersion,
    'funnelState.stepId': state.stepId,
    'funnelState.vars': state.vars,
    'funnelState.repliesOnCurrentStep': state.repliesOnCurrentStep,
    'funnelState.stepHistory': state.stepHistory,
    updatedAt: now,
  };
  // lastAdvancedAt moves ONLY on real progress — the escalation rule reads it to
  // tell a healthy 12-message data collection apart from a client stuck in a
  // loop. Bumping it on every reply would disable the stall detector entirely.
  if (advanced) patch['funnelState.lastAdvancedAt'] = now;
  if (state.completed) patch['funnelState.completedAt'] = now;
  if (lastInboundWamid) patch['funnelState.lastInboundWamid'] = lastInboundWamid;

  if (claimOwnership) {
    // Mark the thread AI-owned on the first turn. New CTWA leads get a
    // moderator auto-assigned on arrival, so without this a moderator gets a
    // push, opens the chat, and starts typing into a conversation the funnel is
    // already driving — two voices answering the same customer. Mirrors the
    // convention the ai_only experiment already uses.
    patch.assignedToAi = true;
    patch.assignedModerator = 'AI';
    patch.assignedModeratorName = 'AI (الفلو)';
  }

  await getAdminDb().collection('whatsapp_conversations').doc(conversationId).update(patch);
}

/** Dispatch the flow's server-side actions. Returns extra messages to send. */
async function runActions(
  deps: FunnelDeps,
  actions: FunnelAction[],
  ctx: { conversationId: string; waId: string; clientName?: string; vars: Record<string, string> },
): Promise<{ extra: OutboundMessage[]; blockedByGaps: boolean; escalated: boolean }> {
  const extra: OutboundMessage[] = [];
  let blockedByGaps = false;
  let escalated = false;

  for (const action of actions) {
    if (action === 'send_pricing') {
      extra.push({ kind: 'text', text: (await deps.pricingBlocks()).PRICING_BLOCK });
      continue;
    }

    if (action === 'send_payment_details') {
      extra.push({ kind: 'text', text: (await deps.pricingBlocks()).PAYMENT_BLOCK });
      continue;
    }

    if (action === 'mark_completeness_check') {
      const result = checkCompleteness(varsToCvData(ctx.vars));
      await getAdminDb().collection('whatsapp_conversations').doc(ctx.conversationId).set(
        { funnelCompleteness: { score: result.score, canGenerate: result.canGenerate, checkedAt: Timestamp.now() } },
        { merge: true },
      );
      if (!result.canGenerate && result.message) {
        // Stop here. Generating from incomplete data is how an LLM invents a
        // degree and three jobs for a real person, under our name.
        extra.push({ kind: 'text', text: result.message });
        blockedByGaps = true;
        break;
      }
      if (result.message) extra.push({ kind: 'text', text: result.message });
      continue;
    }

    if (action === 'request_cv_generate') {
      // The collected brief is persisted FIRST, unconditionally. Whatever
      // happens to the render, five days of chat has been distilled into a
      // structured record the team can work from — that value must not depend
      // on cveeez.net being reachable.
      await getAdminDb().collection('whatsapp_conversations').doc(ctx.conversationId).set(
        {
          funnelCollected: ctx.vars,
          funnelCollectedAt: Timestamp.now(),
          funnelReadyForProduction: true,
        },
        { merge: true },
      );

      const generated = await deps.generatePreview({
        conversationId: ctx.conversationId,
        waId: ctx.waId,
        clientName: ctx.clientName || ctx.vars.clientName || 'عميل',
        vars: ctx.vars,
      });

      if (generated?.sentPreview) {
        // The client has the teaser and the price. A human is not needed until
        // they pay or ask something the flow cannot answer.
        continue;
      }

      // No bridge, or the render failed — fall back to what Phase 2 did: hand
      // the complete brief to a human rather than leave the client waiting on a
      // file that is not coming.
      try {
        await deps.escalate({
          conversationId: ctx.conversationId,
          brand: 'cveeez',
          reason: 'complex_question',
          reasonDetails: generated?.error
            ? `الفلو جمع البيانات لكن التوليد فشل: ${generated.error}`
            : 'الفلو جمع البيانات كاملة — جاهزة لإنشاء التاسك',
          aiSummary: summariseVars(ctx.vars),
          clientPhone: ctx.waId,
          clientName: ctx.clientName,
        });
        escalated = true;
      } catch (err) {
        console.error('[funnel/runtime] handoff after collection failed', err);
      }
      continue;
    }
  }

  return { extra, blockedByGaps, escalated };
}

/** Compact brief for the moderator who picks the conversation up. */
function summariseVars(vars: Record<string, string>): string {
  const lines: string[] = [];
  const label: Record<string, string> = {
    clientName: 'الاسم', clientJobTitle: 'الوظيفة المستهدفة', clientEmail: 'الإيميل',
    clientEducation: 'المؤهل', clientExperience: 'الخبرات', cvTemplate: 'نوع السيرة',
    cvLanguage: 'اللغة', extras: 'إضافات', oldCvFile: 'سيرة قديمة',
  };
  for (const [k, v] of Object.entries(vars)) {
    if (k.startsWith('__') || !v) continue;
    lines.push(`${label[k] || k}: ${String(v).slice(0, 300)}`);
  }
  return lines.join('\n') || 'مفيش بيانات';
}

/**
 * Run the funnel for one inbound message.
 *
 * Never throws: a funnel fault must degrade to "the normal AI answers", not to
 * a customer receiving nothing.
 */
export async function runFunnelTurn(
  input: FunnelTurnInput,
  deps: FunnelDeps = defaultDeps,
): Promise<FunnelTurnResult> {
  // Anything sent before a later failure. Tracked so a partial delivery is
  // still reported as handled — under-replying beats the client receiving a
  // funnel message AND an AI reply to the same question.
  let anythingSent = false;

  try {
    // Cheap global checks FIRST — no conversation read while the funnel is off.
    const pre = await funnelPreflight();
    if (!pre.ok) return { handled: false, reason: pre.reason };

    const convRef = getAdminDb().collection('whatsapp_conversations').doc(input.conversationId);
    const snap = await convRef.get();
    if (!snap.exists) return { handled: false, reason: 'pre_existing_conversation' };
    const conv = snap.data() || {};

    const decision = await shouldFunnelHandle(conv);
    if (!decision.run) return { handled: false, reason: decision.reason };

    // ── Idempotency ────────────────────────────────────────────────────
    // Meta re-delivers webhooks. Replaying a turn sends the same question
    // twice and advances the flow twice off a single answer.
    const priorState = conv.funnelState as { lastInboundWamid?: string } | undefined;
    if (input.wamid && priorState?.lastInboundWamid === input.wamid) {
      return { handled: true, reason: undefined, stepId: (priorState as { stepId?: string }).stepId };
    }

    // ── Burst debounce (free text only) ────────────────────────────────
    // A client typing three quick messages would otherwise have each one
    // consumed by a different question. Taps skip this entirely — a button
    // press is discrete and deserves an instant answer.
    if (!input.optionId && !input.hasMedia && input.messageText.trim()) {
      if (!(await deps.debounceText(input.conversationId))) {
        // A newer message arrived and will run its own turn.
        return { handled: true, reason: undefined };
      }
    }

    const { flow, resume } = decision;
    const prior = resume ? toEngineState(conv.funnelState, flow) : null;

    // ── Gap loop ───────────────────────────────────────────────────────
    // We previously asked for missing fields. Treat this reply as the answer,
    // re-check, and only continue when the data is actually usable.
    if (prior && prior.vars[GAPS_PENDING] === '1') {
      const answer = (input.messageText || '').trim();
      if (answer) {
        const gapData = varsToCvData(prior.vars);
        const before = checkCompleteness(gapData);
        // With exactly one blocking gap the answer is unambiguous, so file it
        // properly. With several we cannot attribute it, so it accumulates in
        // `extras` — Phase 3's extraction pass splits those out.
        if (before.blocking.length === 1) {
          const field = before.blocking[0].field;
          prior.vars[field as string] = answer;
        } else {
          prior.vars.extras = [prior.vars.extras, answer].filter(Boolean).join('\n');
        }
      }

      const after = checkCompleteness(varsToCvData(prior.vars));
      if (!after.canGenerate) {
        const stillMissing = after.message || 'محتاج البيانات الناقصة عشان أكمّل.';
        await deliver(deps, input.waId, input.clientName, [{ kind: 'text', text: stillMissing }], () => { anythingSent = true; });
        await persistState(
          input.conversationId,
          { ...prior, repliesOnCurrentStep: prior.repliesOnCurrentStep + 1 },
          false, // no progress → the stall detector keeps counting
          false,
          input.wamid,
        );
        return { handled: true, stepId: prior.stepId };
      }

      delete prior.vars[GAPS_PENDING];
    }

    // ── Advance the graph ──────────────────────────────────────────────
    const result = prior
      ? advanceFlow(flow, prior, {
          text: input.messageText,
          optionId: input.optionId,
          hasMedia: input.hasMedia,
          mediaUrl: input.mediaUrl,
        })
      : startFlow(flow, toEngineState(conv.funnelState, flow)?.vars || {});

    const nextState = result.nextState;
    const messages: OutboundMessage[] = [...result.outbound];

    // ── Actions ────────────────────────────────────────────────────────
    let escalated = false;
    if (result.actions.length) {
      const actionResult = await runActions(deps, result.actions, {
        conversationId: input.conversationId,
        waId: input.waId,
        clientName: input.clientName,
        vars: nextState.vars,
      });
      messages.push(...actionResult.extra);
      escalated = actionResult.escalated;

      if (actionResult.blockedByGaps) {
        // Park before the terminal message — the client must not be told their
        // CV is on the way while we are still missing their job title.
        nextState.vars[GAPS_PENDING] = '1';
        nextState.completed = false;
        // Drop anything the graph queued after the gate (the "here you go" text).
        const gapMessage = actionResult.extra[actionResult.extra.length - 1];
        messages.length = 0;
        if (gapMessage) messages.push(gapMessage);
      }
    }

    if (messages.length) {
      await deliver(deps, input.waId, input.clientName, messages, () => { anythingSent = true; });
    }

    // A re-prompt is not progress; anything else is.
    const advanced = !result.reprompted && (!prior || prior.stepId !== nextState.stepId);
    await persistState(input.conversationId, nextState, advanced, /* claimOwnership */ !prior, input.wamid);

    // ── Handoff ────────────────────────────────────────────────────────
    if (result.handoff) {
      try {
        await deps.escalate({
          conversationId: input.conversationId,
          brand: 'cveeez',
          reason: 'unknown_service',
          reasonDetails: result.handoff.reason,
          aiSummary: summariseVars(nextState.vars),
          clientPhone: input.waId,
          clientName: input.clientName,
        });
        await convRef.set({ escalated: true, assignedToAi: false }, { merge: true });
        escalated = true;
      } catch (err) {
        console.error('[funnel/runtime] escalation failed', err);
      }
    }

    return {
      handled: true,
      escalated,
      stepId: nextState.stepId,
      completed: nextState.completed,
    };
  } catch (err) {
    console.error('[funnel/runtime] turn failed', err);
    // If ANYTHING already reached the client, claim the turn. Falling through
    // here would have the AI pipeline answer the same question the funnel just
    // asked — the client sees two different voices, which is worse than one
    // slightly incomplete exchange. Only a failure before the first send
    // degrades to the existing pipeline.
    if (anythingSent) {
      return { handled: true, reason: 'error' };
    }
    return { handled: false, reason: 'error' };
  }
}
